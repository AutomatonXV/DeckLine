(() => {
  const App = window.App = {
    cards: [],
    byId: new Map(),
    byName: new Map(),
    decks: [],
    inventory: {},
    settings: {},
    views: {},
    current: null
  };
  const { normalizeName } = window.Core;

  function h(tag, props, ...children) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') element.className = value;
      else if (key === 'text') element.textContent = value;
      else if (key === 'style') element.style.cssText = value;
      else if (key === 'dataset') Object.assign(element.dataset, value);
      else if (key.startsWith('on')) element.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key.startsWith('aria-') || key === 'role') element.setAttribute(key, value);
      else if (key in element) element[key] = value;
      else element.setAttribute(key, value === true ? '' : value);
    }
    element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
    return element;
  }

  function formatPrice(value) {
    return `$${Number(value || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  let toastTimer;
  function toast(message, isError = false) {
    const element = document.querySelector('#toast');
    element.textContent = message;
    element.classList.toggle('error', isError);
    element.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('visible'), isError ? 6000 : 3000);
  }

  function setCards(allCards) {
    // Skill cards and the "???" placeholder never appear; OCG-only cards stay known for import warnings only.
    const cards = allCards.filter((card) => card.type !== 'Skill Card' && card.name !== '???');
    App.cards = cards;
    App.byId = new Map();
    App.byName = new Map();
    for (const card of cards) {
      card.lname = normalizeName(card.name);
      App.byId.set(card.id, card);
      App.byName.set(card.lname, card);
    }
    for (const card of cards) {
      for (const alt of card.alts || []) if (!App.byId.has(alt)) App.byId.set(alt, card);
    }
  }

  // Deck and inventory records always hold canonical card IDs; alternate-art IDs resolve here.
  const resolveId = (id) => App.byId.get(id) || null;
  const resolveName = (name) => App.byName.get(normalizeName(name)) || null;
  const getCard = (id) => App.byId.get(id) || null;
  const getPrice = (id) => getCard(id)?.price ?? null;
  const imageUrl = (id, size = 's') => `card-image://${size}/${id}`;

  const BAN_TEXT = ['Forbidden', 'Limited (1 copy)', 'Semi-Limited (2 copies)'];

  function cardEl(card, options = {}) {
    const element = h('div', {
      class: `card${options.className ? ` ${options.className}` : ''}`,
      dataset: { id: String(card.id) },
      title: `${card.name}${card.ban !== null ? ` — ${BAN_TEXT[card.ban]}` : ''}${card.ocgOnly ? ' — OCG only, no TCGplayer price' : ''}`
    });
    element.append(
      h('span', { class: 'card-fallback-name', text: card.name }),
      h('img', {
        src: imageUrl(card.id),
        alt: card.name,
        loading: 'lazy',
        draggable: false,
        onerror: () => element.classList.add('no-image')
      })
    );
    if (card.ban !== null) {
      element.append(h('span', { class: `ban-badge ban-${card.ban}`, text: card.ban === 0 ? '' : String(card.ban) }));
    }
    element.addEventListener('mouseenter', () => App.hoverCard?.(card));
    if (card.ocgOnly) element.append(h('span', { class: 'ocg-label', text: 'OCG' }));
    if (options.owned === true) element.append(h('span', { class: 'owned-tick', title: 'Owned in your inventory', text: '✓' }));
    if (options.costly) element.append(h('span', { class: 'costly-flag', title: 'Most costly card in this deck', text: '$' }));
    if (options.count !== undefined) element.append(h('span', { class: 'count-badge', text: `×${options.count}` }));
    if (options.badge) element.append(h('span', { class: 'own-badge', text: options.badge }));
    return element;
  }

  function cardBackEl(className = '') {
    return h('div', { class: `card card-back ${className}` });
  }

  function openModal({ title, content, wide = false, onClose, dismissible = true }) {
    const dialog = h('dialog', { class: `modal${wide ? ' wide' : ''}` });
    const close = () => { if (dialog.open) dialog.close(); };
    dialog.append(
      h('div', { class: 'modal-head' },
        h('h2', { text: title }),
        dismissible ? h('button', { class: 'close-button', type: 'button', 'aria-label': 'Close', onclick: close, text: '×' }) : null),
      h('div', { class: 'modal-body' }, content)
    );
    dialog.addEventListener('close', () => {
      onClose?.();
      dialog.remove();
    });
    if (!dismissible) dialog.addEventListener('cancel', (event) => event.preventDefault());
    document.body.append(dialog);
    dialog.showModal();
    return { dialog, close };
  }

  function confirmDialog(message, okLabel = 'Confirm', danger = false) {
    return new Promise((resolve) => {
      let answer = false;
      const modal = openModal({
        title: 'Please confirm',
        content: [
          h('p', { class: 'modal-text', text: message }),
          h('div', { class: 'modal-actions' },
            h('button', { class: 'button', type: 'button', onclick: () => modal.close(), text: 'Cancel' }),
            h('button', { class: `button ${danger ? 'danger' : 'primary'}`, type: 'button', onclick: () => { answer = true; modal.close(); }, text: okLabel }))
        ],
        onClose: () => resolve(answer)
      });
    });
  }

  function searchCards(query, filter = 'all', pool = App.cards) {
    const tokens = normalizeName(query).split(' ').filter(Boolean);
    const matchesFilter = (card) => {
      if (filter === 'all') return true;
      if (filter === 'extra') return window.Core.isExtraDeckCard(card);
      return String(card.type || '').toLowerCase().includes(filter);
    };
    const results = [];
    for (const card of pool) {
      if (card.ocgOnly) continue;
      if (!matchesFilter(card)) continue;
      if (tokens.every((token) => card.lname.includes(token))) results.push(card);
    }
    const first = tokens[0] || '';
    return results.sort((left, right) => {
      const leftStarts = left.lname.startsWith(first) ? 0 : 1;
      const rightStarts = right.lname.startsWith(first) ? 0 : 1;
      return leftStarts - rightStarts || left.lname.length - right.lname.length || left.lname.localeCompare(right.lname);
    });
  }

  // Searchable, incrementally rendered card list used by the inventory and the deck editor.
  function cardBrowser({ decorate, onActivate, onSelect, makeDraggable, placeholder = 'Search by card name', pool }) {
    let pageSize = 30;
    let results = [];
    let page = 0;
    const input = h('input', { class: 'search-input', type: 'search', placeholder, 'aria-label': 'Search cards', maxLength: 120 });
    const filter = h('select', { class: 'filter-select', 'aria-label': 'Card type filter' },
      ['all', 'monster', 'spell', 'trap', 'extra'].map((value) => h('option', { value, text: value === 'all' ? 'All types' : value === 'extra' ? 'Extra Deck' : `${value[0].toUpperCase()}${value.slice(1)}s` })));
    const list = h('div', { class: 'card-grid browser-grid' });
    const status = h('div', { class: 'browser-status' });
    const prev = h('button', { class: 'button small', type: 'button', text: '‹ Prev', onclick: () => { page -= 1; render(); } });
    const next = h('button', { class: 'button small', type: 'button', text: 'Next ›', onclick: () => { page += 1; render(); } });
    const pageLabel = h('span', { class: 'page-label' });
    const pager = h('div', { class: 'pager' }, prev, pageLabel, next);
    const root = h('div', { class: 'browser' }, h('div', { class: 'browser-controls' }, input, filter), status, list, pager);

    // Fit as many whole rows as the grid's height allows so overflow goes to the next page instead of scrolling.
    function measurePageSize() {
      const style = getComputedStyle(list);
      const gap = parseFloat(style.rowGap) || 10;
      const columns = style.gridTemplateColumns.split(' ').length || 3;
      const width = list.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      const height = list.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
      if (width <= 0 || height <= 0) return pageSize;
      const cardHeight = ((width - gap * (columns - 1)) / columns) * 86 / 59;
      return columns * Math.max(1, Math.floor((height + gap) / (cardHeight + gap)));
    }

    function render() {
      const firstIndex = page * pageSize;
      pageSize = measurePageSize();
      page = Math.floor(firstIndex / pageSize);
      const pages = Math.max(1, Math.ceil(results.length / pageSize));
      page = Math.min(Math.max(0, page), pages - 1);
      list.replaceChildren();
      for (const card of results.slice(page * pageSize, (page + 1) * pageSize)) {
        const options = decorate ? decorate(card) : {};
        const element = cardEl(card, options);
        element.classList.add('browser-card');
        if (makeDraggable) {
          element.draggable = true;
          element.addEventListener('dragstart', (event) => makeDraggable(card, event));
        }
        element.addEventListener('click', () => onSelect?.(card));
        if (onActivate) {
          element.addEventListener('dblclick', () => onActivate(card));
          element.append(h('button', { class: 'add-button', type: 'button', title: 'Add', 'aria-label': `Add ${card.name}`, onclick: (event) => { event.stopPropagation(); onActivate(card); }, text: '+' }));
        }
        list.append(element);
      }
      pager.hidden = results.length <= pageSize;
      prev.disabled = page === 0;
      next.disabled = page >= pages - 1;
      pageLabel.textContent = `Page ${page + 1} of ${pages}`;
      status.textContent = results.length ? `${results.length.toLocaleString()} card${results.length === 1 ? '' : 's'}` : 'No cards found.';
    }

    // Re-runs the search. The page only resets to the first when the search itself changed.
    function refresh(resetPage = false) {
      const hasQuery = normalizeName(input.value) !== '';
      results = hasQuery ? searchCards(input.value, filter.value, pool ? pool() : App.cards) : [];
      if (resetPage === true) page = 0;
      if (!hasQuery) {
        list.replaceChildren();
        pager.hidden = true;
        status.textContent = 'Type a card name to search.';
        return;
      }
      render();
    }

    let timer;
    input.addEventListener('input', () => { clearTimeout(timer); page = 0; timer = setTimeout(() => refresh(true), 150); });
    filter.addEventListener('change', () => refresh(true));
    refresh(true);
    let lastSize = '';
    new ResizeObserver(() => {
      const size = `${list.clientWidth}x${list.clientHeight}`;
      if (size === lastSize || !results.length || !list.clientHeight) return;
      lastSize = size;
      if (measurePageSize() !== pageSize) render();
    }).observe(list);
    return { root, refresh: () => refresh(false), input };
  }

  const saveTimers = {};
  function debounceSave(key, action) {
    clearTimeout(saveTimers[key]);
    saveTimers[key] = setTimeout(async () => {
      try {
        await action();
      } catch (error) {
        toast(`Could not save: ${error.message}`, true);
      }
    }, 250);
  }

  const saveDecks = () => debounceSave('decks', () => window.deckline.saveDecks(App.decks));
  const saveInventory = () => debounceSave('inventory', () => window.deckline.saveInventory(App.inventory));
  async function saveDecksNow() {
    clearTimeout(saveTimers.decks);
    await window.deckline.saveDecks(App.decks);
  }

  function warnOcg(names) {
    if (!names.length) return;
    openModal({
      title: 'Warning',
      content: [
        h('p', { class: 'modal-text', text: `Removed OCG cards: ${names.join(', ')}` }),
        h('p', { class: 'modal-text small', text: 'These cards have no TCG release and no TCGplayer price, so they were treated as missing.' })
      ]
    });
  }
  async function saveSettings(patch) {
    App.settings = await window.deckline.saveSettings({ ...App.settings, ...patch });
    return App.settings;
  }

  function navigate(name, params = {}) {
    App.current?.destroy?.();
    App.hoverCard = null;
    App.currentName = name;
    if (name === 'editor') App.resumeDeckId = params.deckId;
    const root = document.querySelector('#view');
    root.replaceChildren();
    App.current = App.views[name](root, params) || null;
    document.querySelectorAll('[data-nav]').forEach((button) => {
      button.classList.toggle('active', button.dataset.nav === name || (name === 'editor' && button.dataset.nav === 'decks'));
    });
  }

  Object.assign(App, {
    BAN_TEXT, cardBackEl, cardBrowser, cardEl, confirmDialog, formatPrice, getCard, getPrice, h, imageUrl,
    navigate, openModal, resolveId, resolveName, saveDecks, saveDecksNow, saveInventory, saveSettings, searchCards, setCards, toast, warnOcg
  });
})();
