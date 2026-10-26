const { app, BrowserWindow, dialog, ipcMain, Notification, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeMarketName } = require('./market');

const API_URL = 'https://db.ygoprodeck.com/api/v7/cardinfo.php';
const CACHE_TTL = 12 * 60 * 60 * 1000;
const cardCache = new Map();
let cacheFile;
let marketWindow;

function cacheKey(value) {
  return String(value).trim().toLocaleLowerCase();
}

function persistCache() {
  const contents = JSON.stringify(Array.from(cardCache.entries()));
  const temporaryFile = `${cacheFile}.tmp`;
  fs.writeFileSync(temporaryFile, contents, 'utf8');
  fs.renameSync(temporaryFile, cacheFile);
}

function cacheCard(card) {
  const entry = { card, savedAt: Date.now() };
  cardCache.set(`name:${cacheKey(card.name)}`, entry);
  cardCache.set(`id:${card.id}`, entry);
  persistCache();
}

function readCachedCard(key) {
  const entry = cardCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > CACHE_TTL) {
    cardCache.delete(key);
    return null;
  }
  return entry.card;
}

async function fetchCards(parameters) {
  const url = new URL(API_URL);
  for (const [key, value] of Object.entries(parameters)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error(`The card database returned an unreadable response (${response.status}).`);
  }

  if (!response.ok) {
    if (response.status === 400 && typeof payload?.error === 'string' && /no card matching/i.test(payload.error)) {
      return [];
    }
    throw new Error(`The card database request failed (${response.status}).`);
  }
  if (!payload || !Array.isArray(payload.data)) {
    throw new Error('The card database returned an unexpected response.');
  }
  return payload.data;
}

function editDistance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const substitutionCost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      current[rightIndex] = Math.min(
        current[rightIndex - 1] + 1,
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + substitutionCost
      );
    }
    previous = current;
  }
  return previous[right.length];
}

function suggestionScore(cardName, query) {
  const normalizedName = normalizeMarketName(cardName);
  if (normalizedName === query) return -1;
  if (normalizedName.startsWith(query)) return 0;
  if (normalizedName.includes(query)) return 0.25;
  return editDistance(query, normalizedName) / Math.max(query.length, normalizedName.length, 1);
}

ipcMain.handle('cards:by-name', async (_event, value) => {
  if (typeof value !== 'string' || value.trim().length < 2 || value.trim().length > 120) {
    throw new Error('Enter a card name between 2 and 120 characters.');
  }

  const name = value.trim();
  const key = `name:${cacheKey(name)}`;
  const cached = readCachedCard(key);
  if (cached) return { found: true, card: cached };

  const cards = await fetchCards({ name });
  const normalizedName = cacheKey(name);
  const card = cards.find((item) => cacheKey(item.name) === normalizedName);
  if (!card) return { found: false };
  cacheCard(card);
  return { found: true, card };
});

ipcMain.handle('cards:suggest-names', async (_event, value) => {
  if (typeof value !== 'string' || value.trim().length < 4 || value.trim().length > 120) return [];
  const query = normalizeMarketName(value);
  const cards = await fetchCards({ fname: value.trim() });
  return cards
    .map((card) => ({ name: card.name, type: card.type || '', score: suggestionScore(card.name, query) }))
    .sort((left, right) => left.score - right.score || left.name.localeCompare(right.name))
    .slice(0, 8)
    .map(({ name, type }) => ({ name, type }));
});

ipcMain.handle('cards:by-ids', async (_event, values) => {
  if (!Array.isArray(values) || values.length > 100 || values.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('The YDK file contains an invalid card ID or too many cards.');
  }

  const ids = Array.from(new Set(values));
  const cardsById = new Map();
  const uncachedIds = [];
  for (const id of ids) {
    const cached = readCachedCard(`id:${id}`);
    if (cached) cardsById.set(id, cached);
    else uncachedIds.push(id);
  }

  if (uncachedIds.length) {
    const fetched = await fetchCards({ id: uncachedIds.join(',') });
    for (const card of fetched) {
      cardsById.set(card.id, card);
      cacheCard(card);
    }
  }

  return ids.map((id) => ({ id, card: cardsById.get(id) || null }));
});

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
  }

  if (!candidates.length) {
    productWarnings.push(`No exact-name card product appeared in TCGplayer’s first page of price-sorted results for ${name}.`);
  }
  return { name, offers, candidates: candidates.length, warnings: productWarnings };
}

ipcMain.handle('market:find-offers', findMarketOffers);

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 900,
    minHeight: 700,
    backgroundColor: '#0b1014',
    title: 'Deckline',
    icon: path.join(__dirname, '..', 'Icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.on('closed', () => {
    if (marketWindow && !marketWindow.isDestroyed()) marketWindow.close();
  });
  window.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  cacheFile = path.join(app.getPath('userData'), 'card-cache.json');
  try {
    const stored = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (Array.isArray(stored)) {
      for (const [key, entry] of stored) {
        if (typeof key === 'string' && entry && entry.card && Number.isFinite(entry.savedAt)) {
          cardCache.set(key, entry);
        }
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Could not load the saved card cache:', error);
      dialog.showErrorBox('Card cache could not be loaded', 'The local card cache could not be read. The app will start with an empty cache.');
    }
  }

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((error) => {
  console.error('The app could not start:', error);
  dialog.showErrorBox('Deckline could not start', error.message);
  app.quit();
});

app.on('before-quit', () => {
  if (!cacheFile) return;
  try {
    persistCache();
  } catch (error) {
    console.error('Could not save the local card cache:', error);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
