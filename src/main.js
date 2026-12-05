const { app, BrowserWindow, dialog, ipcMain, net, Notification, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { normalizeMarketName } = require('./market');
const { fetchCardDatabase, fetchDatabaseVersion } = require('./carddb');
const { ImageCache } = require('./images');
const { JsonStore } = require('./storage');
const { recordSnapshot } = require('./history');

const SNAPSHOT_INTERVAL_MS = 3 * 60 * 60 * 1000;
const AVERAGE_SMALL_IMAGE_BYTES = 20 * 1024;
let marketWindow;
let mainWindow;
let stores;
let imageCache;
let cardDb = { version: '', cards: [], savedAt: 0 };
let cardsById = new Map();
let bulkStopRequested = false;
let bulkRunning = false;

protocol.registerSchemesAsPrivileged([
  { scheme: 'card-image', privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);

const DEFAULT_SETTINGS = {
  imagePromptDone: false,
  bulkImages: 'lazy',
  bulkImagesDone: false,
  budget: 100,
  cardPrice: 5,
  years: 0,
  rating: 95,
  sales: 10000,
  wiggleRoom: 2,
  considerInventory: true,
  favoriteSellers: [],
  blacklistedSellers: [],
  onlyFavoriteSellers: false
};

function cleanSellerList(value) {
  if (!Array.isArray(value)) return [];
  const names = value.filter((name) => typeof name === 'string').map((name) => name.trim().slice(0, 100)).filter(Boolean);
  const seen = new Set();
  return names.filter((name) => !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase())).slice(0, 500);
}

function resolveCardId(id) {
  return cardsById.get(id) || null;
}

function indexCards(cards) {
  cardsById = new Map();
  for (const card of cards) {
    cardsById.set(card.id, card);
  }
  for (const card of cards) {
    for (const alt of card.alts || []) if (!cardsById.has(alt)) cardsById.set(alt, card);
  }
}

// Loads the cached database immediately; refreshes it in the background when the upstream version changed.
async function loadCardDatabase() {
  const cached = stores.cards.read();
  if (Array.isArray(cached.cards) && cached.cards.length) {
    cardDb = cached;
    indexCards(cardDb.cards);
  }
  const needsDownload = !cardDb.cards.length;
  let version = '';
  try {
    version = await fetchDatabaseVersion();
  } catch (error) {
    if (needsDownload) throw error;
  }
  if (needsDownload || (version && version !== cardDb.version)) {
    const cards = await fetchCardDatabase();
    cardDb = { version, cards, savedAt: Date.now() };
    stores.cards.write(cardDb);
    indexCards(cards);
    return true;
  }
  return false;
}

function trackedCardIds() {
  const ids = new Set(Object.keys(stores.inventory.read()).map(Number));
  for (const deck of stores.decks.read()) {
    for (const zone of ['main', 'extra', 'side']) for (const id of deck[zone] || []) ids.add(id);
  }
  return ids;
}

function takePriceSnapshot() {
  if (!cardDb.cards.length) return;
  const history = stores.history.read();
  const changed = recordSnapshot(history, trackedCardIds(), (id) => resolveCardId(id)?.price);
  if (changed) stores.history.write(history);
}

async function refreshAndSnapshot() {
  try {
    const updated = await loadCardDatabase();
    if (updated && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cards:updated');
  } catch (error) {
    console.warn('Card database refresh failed:', error.message);
  }
  try {
    takePriceSnapshot();
  } catch (error) {
    console.error('Price snapshot failed:', error);
  }
}

function validIdList(values) {
  return Array.isArray(values) && values.every((id) => Number.isSafeInteger(id) && id > 0);
}

function sanitizeDecks(decks) {
  if (!Array.isArray(decks) || decks.length > 500) throw new Error('Invalid deck list.');
  return decks.map((deck) => {
    if (!deck || typeof deck.id !== 'string' || typeof deck.name !== 'string') throw new Error('Invalid deck.');
    for (const zone of ['main', 'extra', 'side']) {
      if (!validIdList(deck[zone]) || deck[zone].length > 100) throw new Error('Invalid deck cards.');
    }
    const thumbIds = validIdList(deck.thumbIds) ? deck.thumbIds.slice(0, 3) : null;
    return {
      id: deck.id.slice(0, 64),
      name: deck.name.slice(0, 80),
      main: deck.main,
      extra: deck.extra,
      side: deck.side,
      thumbIds,
      createdAt: Number(deck.createdAt) || Date.now(),
      updatedAt: Number(deck.updatedAt) || Date.now()
    };
  });
}

function sanitizeInventory(inventory) {
  if (!inventory || typeof inventory !== 'object') throw new Error('Invalid inventory.');
  const clean = {};
  for (const [key, value] of Object.entries(inventory)) {
    const id = Number(key);
    const count = Number(value);
    if (Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(count) && count > 0) clean[id] = Math.min(count, 9999);
  }
  return clean;
}

function sendBulkProgress(progress) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('images:progress', progress);
}

ipcMain.handle('app:init', async () => {
  const settings = { ...DEFAULT_SETTINGS, ...stores.settings.read() };
  let loadError = null;
  try {
    await loadCardDatabase();
    takePriceSnapshot();
  } catch (error) {
    loadError = error.message;
  }
  return {
    settings,
    decks: stores.decks.read(),
    inventory: stores.inventory.read(),
    cards: cardDb.cards,
    loadError
  };
});

ipcMain.handle('app:retry-database', async () => {
  await loadCardDatabase();
  return cardDb.cards;
});

ipcMain.handle('cards:list', () => cardDb.cards);

ipcMain.handle('store:save-decks', (_event, decks) => {
  stores.decks.write(sanitizeDecks(decks));
  takePriceSnapshot();
  return true;
});

ipcMain.handle('store:save-inventory', (_event, inventory) => {
  stores.inventory.write(sanitizeInventory(inventory));
  takePriceSnapshot();
  return true;
});

ipcMain.handle('store:save-settings', (_event, settings) => {
  if (!settings || typeof settings !== 'object') throw new Error('Invalid settings.');
  const merged = { ...DEFAULT_SETTINGS, ...stores.settings.read() };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Array.isArray(DEFAULT_SETTINGS[key])) {
      if (Array.isArray(settings[key])) merged[key] = cleanSellerList(settings[key]);
    } else if (typeof settings[key] === typeof DEFAULT_SETTINGS[key]) merged[key] = settings[key];
  }
  // A seller cannot be both a favorite and blacklisted; the blacklist wins.
  const blocked = new Set(merged.blacklistedSellers.map((name) => name.toLowerCase()));
  merged.favoriteSellers = merged.favoriteSellers.filter((name) => !blocked.has(name.toLowerCase()));
  stores.settings.write(merged);
  return merged;
});

ipcMain.handle('history:get', () => stores.history.read().cards || {});

ipcMain.handle('images:start-bulk', async () => {
  if (bulkRunning) return { started: false };
  if (!cardDb.cards.length) throw new Error('The card database is not loaded yet.');
  const ids = cardDb.cards.map((card) => card.id);
  const missing = ids.filter((id) => !imageCache.has('s', id)).length;
  try {
    const stats = await fs.promises.statfs(imageCache.directory);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (free < missing * AVERAGE_SMALL_IMAGE_BYTES * 1.25) {
      throw new Error(`Not enough free disk space for the remaining ${missing.toLocaleString()} images.`);
    }
  } catch (error) {
    if (/Not enough/.test(error.message)) throw error;
  }

  bulkRunning = true;
  bulkStopRequested = false;
  try {
    const result = await imageCache.downloadAll(ids, { onProgress: sendBulkProgress, shouldStop: () => bulkStopRequested });
    if (!result.stopped) {
      stores.settings.write({ ...DEFAULT_SETTINGS, ...stores.settings.read(), bulkImagesDone: true });
    }
    return result;
  } finally {
    bulkRunning = false;
  }
});

ipcMain.handle('images:stop-bulk', () => {
  bulkStopRequested = true;
  return true;
});

ipcMain.handle('images:cached-count', () => cardDb.cards.filter((card) => imageCache.has('s', card.id)).length);

ipcMain.handle('market:open-search', async (_event, value) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120) {
    throw new Error('A valid card name is required to open a TCGplayer search.');
  }
  const url = new URL('https://www.tcgplayer.com/search/yugioh/product');
  url.searchParams.set('q', value.trim());
  await shell.openExternal(url.toString());
});

ipcMain.handle('market:open-url', async (_event, value) => {
  if (typeof value !== 'string') throw new Error('A valid TCGplayer link is required.');
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new Error('The TCGplayer link is invalid.');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'www.tcgplayer.com'
    || !(/^\/sellers\//.test(url.pathname) || /^\/product\//.test(url.pathname) || /^\/search\/yugioh\/product$/.test(url.pathname))) {
    throw new Error('Only public TCGplayer seller, product, and Yu-Gi-Oh! search links can be opened.');
  }
  await shell.openExternal(url.toString());
});

ipcMain.handle('market:cancel', () => {
  if (marketWindow && !marketWindow.isDestroyed()) marketWindow.close();
  return true;
});

ipcMain.handle('market:notify-complete', (_event, summary = {}) => {
  if (!Notification.isSupported()) return false;
  const sellers = Number.isSafeInteger(summary.sellerCount) ? summary.sellerCount : 0;
  const plans = Number.isSafeInteger(summary.planCount) ? summary.planCount : 0;
  const skipped = Number.isSafeInteger(summary.skippedCount) ? summary.skippedCount : 0;
  const body = summary.allOwned
    ? 'Your collection already covers the desired deck.'
    : `Best plan: ${sellers} seller${sellers === 1 ? '' : 's'}${plans > 1 ? ` · ${plans} plans available` : ''}${skipped ? ` · ${skipped} card${skipped === 1 ? '' : 's'} skipped` : ''}${summary.hadIssues ? ' · review results' : ''}.`;
  new Notification({ title: 'Deckline market search complete', body }).show();
  return true;
});

function getMarketWindow() {
  if (marketWindow && !marketWindow.isDestroyed()) return marketWindow;
  marketWindow = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  marketWindow.on('closed', () => { marketWindow = null; });
  return marketWindow;
}

function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForMarketContent(window, selector, timeout = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      throw new Error('The TCGplayer results window was closed before the search finished.');
    }
    const state = await window.webContents.executeJavaScript(`(() => {
      if (document.querySelector(${JSON.stringify(selector)})) return 'ready';
      const body = (document.body?.innerText || '').toLowerCase();
      if (/verify you are human|captcha|access denied|temporarily unavailable|too many requests/.test(body)) return 'blocked';
      return 'waiting';
    })()`);
    if (state === 'ready') return;
    if (state === 'blocked') {
      throw new Error('TCGplayer is limiting or blocking this public search. Open the card search on TCGplayer and try again later.');
    }
    await pause(400);
  }
  throw new Error('TCGplayer did not load its public card listings in time. Try opening the search manually.');
}

async function loadMarketPage(window, rawUrl) {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || url.hostname !== 'www.tcgplayer.com') {
    throw new Error('Refusing to load a market page outside tcgplayer.com.');
  }
  let timeout;
  try {
    await Promise.race([
      window.loadURL(url.toString()),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('TCGplayer took too long to load the public page.')), 30000);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function findMarketOffers(event, name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
    throw new Error('A valid card name is required to search TCGplayer.');
  }

  const window = getMarketWindow();
  const query = new URL('https://www.tcgplayer.com/search/yugioh/product');
  query.searchParams.set('q', name.trim());
  query.searchParams.set('view', 'grid');
  query.searchParams.set('productLineName', 'yugioh');
  query.searchParams.set('setName', 'product');
  event.sender.send('market:progress', { name, stage: 'search', message: `Searching TCGplayer for ${name}…` });
  await loadMarketPage(window, query.toString());
  await waitForMarketContent(window, '.search-result__product');

  const sort = await window.webContents.executeJavaScript(`(() => {
    const trigger = Array.from(document.querySelectorAll('.tcg-input-select__trigger'))
      .find((element) => /^(Best Match|Price: Low to High)$/.test(element.innerText.trim()));
    return trigger ? trigger.innerText.trim() : '';
  })()`);
  if (!sort) throw new Error('TCGplayer’s public results did not expose the expected sort control.');
  if (sort !== 'Price: Low to High') {
    await window.webContents.executeJavaScript(`(() => {
      const trigger = Array.from(document.querySelectorAll('.tcg-input-select__trigger'))
        .find((element) => element.innerText.trim() === ${JSON.stringify(sort)});
      if (!trigger) throw new Error('Could not open TCGplayer’s public sort control.');
      trigger.click();
    })()`);
    const sortOptionStarted = Date.now();
    let clicked = false;
    while (!clicked && Date.now() - sortOptionStarted < 5000) {
      clicked = await window.webContents.executeJavaScript(`(() => {
        const option = Array.from(document.querySelectorAll('[role="option"]'))
          .find((element) => element.innerText.trim() === 'Price: Low to High');
        if (!option) return false;
        option.click();
        return true;
      })()`);
      if (!clicked) await pause(150);
    }
    if (!clicked) throw new Error('TCGplayer’s price sort option could not be selected.');
    const sortedStarted = Date.now();
    while (Date.now() - sortedStarted < 15000) {
      const sorted = await window.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.tcg-input-select__trigger'))
        .some((element) => element.innerText.trim() === 'Price: Low to High')`);
      if (sorted) break;
      await pause(300);
    }
    await pause(600);
  }

  const candidates = await window.webContents.executeJavaScript(`(() => {
    const target = ${JSON.stringify(normalizeMarketName(name))};
    return Array.from(document.querySelectorAll('.search-result__product'))
      .filter((product) => (product.querySelector('.product-card__title')?.innerText || '').trim().replace(/\\s+/g, ' ').toLocaleLowerCase() === target)
      .map((product) => {
        const anchor = product.querySelector('a[href*="/product/"]');
        return anchor ? { name: product.querySelector('.product-card__title').innerText.trim(), url: anchor.href } : null;
      })
      .filter((product) => product && new URL(product.url).hostname === 'www.tcgplayer.com')
      .slice(0, 12);
  })()`);

  const offers = [];
  const productWarnings = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    event.sender.send('market:progress', {
      name,
      stage: 'listings',
      candidateIndex: index + 1,
      candidateCount: candidates.length,
      message: `Checking ${name} printing ${index + 1} of ${candidates.length}…`
    });
    await pause(750);
    await loadMarketPage(window, candidate.url);
    await waitForMarketContent(window, '.listing-item');
    const expandedPage = await window.webContents.executeJavaScript(`(() => {
      const next = document.querySelector('[data-testid="details-pagination"] [aria-label="Next page"]');
      if (!next || next.getAttribute('aria-disabled') === 'true') return false;
      const field = Array.from(document.querySelectorAll('.tcg-input-field'))
        .find((element) => element.querySelector('label')?.innerText.trim() === 'Listings / Page');
      const trigger = field?.querySelector('[role="combobox"]');
      const option = field?.querySelector('[role="option"][aria-label="50"]');
      if (!trigger || !option || trigger.innerText.trim() !== '10') return false;
      trigger.click();
      option.click();
      return true;
    })()`);
    if (expandedPage) {
      const expandedStarted = Date.now();
      let expanded = false;
      while (!expanded && Date.now() - expandedStarted < 15000) {
        expanded = await window.webContents.executeJavaScript(`document.querySelectorAll('.listing-item').length > 10`);
        if (!expanded) await pause(300);
      }
      if (!expanded) {
        productWarnings.push(`Could not load expanded listings for a ${name} printing; sellers may be missing.`);
        continue;
      }
    }
    for (let page = 1; page <= 100; page += 1) {
      event.sender.send('market:progress', {
        name, stage: 'listings', candidateIndex: index + 1, candidateCount: candidates.length,
        message: `Checking ${name} printing ${index + 1} of ${candidates.length}, listings page ${page}…`
      });
      const listingOffers = await window.webContents.executeJavaScript(`(() => {
      const productUrl = ${JSON.stringify(candidate.url)};
      return Array.from(document.querySelectorAll('.listing-item')).map((row) => {
        const priceText = row.querySelector('.listing-item__listing-data__info__price')?.innerText || '';
        const price = Number(priceText.replace(/[^0-9.]/g, ''));
        const seller = (row.querySelector('.seller-info__name')?.innerText || '').trim();
        const sellerStats = row.querySelector('.seller-info__rating')?.innerText || '';
        const shippingMatch = row.innerText.match(/\\+\\s*\\$([\\d,.]+)\\s+Shipping/i);
        const thresholdMatch = row.innerText.match(/Free Shipping on Orders Over \\$([\\d,.]+)/i);
        const freeShippingMatch = /Free Shipping/i.test(row.innerText);
        const stockText = row.querySelector('.add-to-cart__available')?.innerText || '';
        const stockMatch = stockText.match(/of\\s+(\\d+)/i);
        const quantities = Array.from(row.querySelectorAll('select option')).map((option) => Number(option.value)).filter(Number.isSafeInteger);
        const quantity = Math.max(1, ...quantities, Number(stockMatch?.[1] || 1));
        const ratingMatch = sellerStats.match(/(\\d{1,3}(?:\\.\\d+)?)\\s*%/);
        const rating = ratingMatch ? Number(ratingMatch[1]) : null;
        const salesMatch = sellerStats.match(/\\(([\\d,]+)\\+?\\s+Sales\\)/i);
        const sales = salesMatch ? Number(salesMatch[1].replace(/,/g, '')) : null;
        return {
          name: ${JSON.stringify(name)},
          seller,
          sellerUrl: row.querySelector('.seller-info__name')?.href || '',
          price,
          quantity,
          rating: Number.isFinite(rating) ? rating : null,
          sales: Number.isFinite(sales) ? sales : null,
          shipping: shippingMatch ? Number(shippingMatch[1].replace(/,/g, '')) : freeShippingMatch && !thresholdMatch ? 0 : null,
          shippingKnown: Boolean(shippingMatch || (freeShippingMatch && !thresholdMatch)),
          freeShippingThreshold: thresholdMatch ? Number(thresholdMatch[1].replace(/,/g, '')) : null,
          directFulfilled: /fulfilled by TCGplayer Direct/i.test(row.innerText),
          productUrl
        };
      }).filter((offer) => offer.seller && Number.isFinite(offer.price) && offer.price >= 0);
    })()`);
      offers.push(...listingOffers);
      const next = await window.webContents.executeJavaScript(`(() => {
        const next = document.querySelector('[data-testid="details-pagination"] [aria-label="Next page"]');
        if (!next || next.getAttribute('aria-disabled') === 'true') return null;
        return JSON.stringify(Array.from(document.querySelectorAll('.listing-item')).map((row) => row.innerText));
      })()`);
      if (next === null) break;
      if (page === 100) {
        productWarnings.push(`Stopped after 100 listing pages for a ${name} printing; additional sellers may be missing.`);
        break;
      }
      await pause(750);
      await window.webContents.executeJavaScript(`document.querySelector('[data-testid="details-pagination"] [aria-label="Next page"]').click()`);
      const pageStarted = Date.now();
      let changed = false;
      while (!changed && Date.now() - pageStarted < 15000) {
        changed = await window.webContents.executeJavaScript(`(() => {
          const rows = Array.from(document.querySelectorAll('.listing-item'));
          return rows.length > 0 && JSON.stringify(rows.map((row) => row.innerText)) !== ${JSON.stringify(next)};
        })()`);
        if (!changed) await pause(300);
      }
      if (!changed) {
        productWarnings.push(`Could not load another listing page for a ${name} printing; additional sellers may be missing.`);
        break;
      }
    }
  }

  if (!candidates.length) {
    productWarnings.push(`No exact-name card product appeared in TCGplayer’s first page of price-sorted results for ${name}.`);
  }
  return { name, offers, candidates: candidates.length, warnings: productWarnings };
}

ipcMain.handle('market:find-offers', findMarketOffers);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 900,
    minHeight: 700,
    backgroundColor: '#0b1014',
    title: 'Deckline',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'Icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.removeMenu();
  mainWindow.on('closed', () => {
    mainWindow = null;
    bulkStopRequested = true;
    if (marketWindow && !marketWindow.isDestroyed()) marketWindow.close();
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

function registerImageProtocol() {
  // card-image://s/<id> (small) or card-image://l/<id> (full size); anything else is rejected.
  protocol.handle('card-image', async (request) => {
    const url = new URL(request.url);
    const size = url.hostname;
    const id = Number(url.pathname.slice(1));
    const file = await imageCache.request(size, id);
    if (!file) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

app.whenReady().then(() => {
  const data = app.getPath('userData');
  stores = {
    cards: new JsonStore(path.join(data, 'card-database.json'), { version: '', cards: [], savedAt: 0 }),
    decks: new JsonStore(path.join(data, 'decks.json'), []),
    inventory: new JsonStore(path.join(data, 'inventory.json'), {}),
    settings: new JsonStore(path.join(data, 'settings.json'), {}),
    history: new JsonStore(path.join(data, 'price-history.json'), { cards: {} })
  };
  imageCache = new ImageCache(path.join(data, 'images'));
  registerImageProtocol();

  createWindow();
  setInterval(refreshAndSnapshot, SNAPSHOT_INTERVAL_MS).unref();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error) => {
  console.error('The app could not start:', error);
  dialog.showErrorBox('Deckline could not start', error.message);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
