(() => {
  const { h, cardBackEl, cardBrowser, cardEl, confirmDialog, formatPrice, getCard, getPrice, navigate, openModal, resolveId, resolveName, saveDecks, saveDecksNow, saveSettings, toast, warnOcg } = window.App;
  const Core = window.Core;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const HAND_CARD_WIDTH = 110;
  const HAND_GAP = 10;
  const ZONE_TITLES = { main: 'Main Deck', extra: 'Extra Deck', side: 'Side Deck' };

  function detailPanel(card) {
    if (!card) return [h('div', { class: 'empty-note', text: 'Select a card to see its details.' })];
    const stats = [];
    const num = (value) => typeof value === 'number' && Number.isFinite(value);
    const stat = (value) => (value < 0 ? '?' : value);
    if (num(card.level)) stats.push(String(card.frameType).startsWith('xyz') ? `Rank ${card.level}` : `Level ${card.level}`);
    if (num(card.linkval)) stats.push(`Link ${card.linkval}`);
    if (num(card.scale)) stats.push(`Scale ${card.scale}`);
    if (num(card.atk)) stats.push(`ATK ${stat(card.atk)}`);
    if (num(card.def)) stats.push(`DEF ${stat(card.def)}`);
    return [
      h('div', { class: 'detail-art' }, h('img', { src: window.App.imageUrl(card.id, 'l'), alt: card.name, onerror: (event) => event.target.remove() })),
      h('h3', { class: 'detail-name', text: card.name }),
      h('div', { class: 'detail-type', text: [card.type, card.race, card.attribute].filter(Boolean).join(' · ') }),
      stats.length ? h('div', { class: 'detail-stats', text: stats.join(' · ') }) : null,
      h('div', { class: 'detail-price', text: card.ocgOnly ? 'OCG only — no TCGplayer price' : card.price ? `TCGplayer market ${formatPrice(card.price)}` : 'No TCGplayer price' }),
      card.ban !== null ? h('div', { class: `detail-ban ban-text-${card.ban}`, text: `TCG: ${window.App.BAN_TEXT[card.ban]}` }) : null,
      h('p', { class: 'detail-desc', text: card.desc && card.desc !== 'null' ? card.desc : '' })
    ];
  }

  window.App.detailPanel = detailPanel;

  function lineChart(series) {
    const width = 640;
    const height = 220;
    const pad = { left: 56, right: 16, top: 16, bottom: 28 };
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('class', 'chart');
    const make = (name, attributes) => {
      const node = document.createElementNS(SVG_NS, name);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      return node;
    };
    const values = series.map((point) => point.total);
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (max === min) { min = Math.max(0, min - 1); max += 1; }
    const t0 = series[0].time;
    const t1 = series[series.length - 1].time;
    const x = (time) => pad.left + (t1 === t0 ? 0.5 : (time - t0) / (t1 - t0)) * (width - pad.left - pad.right);
    const y = (value) => pad.top + (1 - (value - min) / (max - min)) * (height - pad.top - pad.bottom);
    for (const fraction of [0, 0.5, 1]) {
      const value = min + (max - min) * fraction;
      svg.append(make('line', { x1: pad.left, x2: width - pad.right, y1: y(value), y2: y(value), class: 'chart-grid' }));
      const label = make('text', { x: pad.left - 8, y: y(value) + 4, class: 'chart-label', 'text-anchor': 'end' });
      label.textContent = formatPrice(value);
      svg.append(label);
    }
    svg.append(make('polyline', { class: 'chart-line', points: series.map((point) => `${x(point.time)},${y(point.total)}`).join(' ') }));
    for (const point of series) {
      const dot = make('circle', { cx: x(point.time), cy: y(point.total), r: 3.5, class: 'chart-dot' });
      const tip = make('title', {});
      tip.textContent = `${new Date(point.time).toLocaleString()} — ${formatPrice(point.total)}`;
      dot.append(tip);
      svg.append(dot);
    }
    for (const [time, anchor] of [[t0, 'start'], [t1, 'end']]) {
      const label = make('text', { x: x(time), y: height - 8, class: 'chart-label', 'text-anchor': anchor });
      label.textContent = new Date(time).toLocaleDateString();
      svg.append(label);
    }
    return svg;
  }

  window.App.views.editor = (root, { deckId }) => {
    const { App } = window;
    const deck = App.decks.find((item) => item.id === deckId);
    if (!deck) { navigate('decks'); return null; }
    let selectedKey = null;
    const highlightedCards = new Set();
    let shownId = null;
    let drag = null;
    let considerInventory = App.settings.considerInventory !== false;

    const detail = h('aside', { class: 'detail panel' });
    const zonesEl = h('section', { class: 'zones' });
    const costBar = h('footer', { class: 'cost-bar' });

    function touch() {
      deck.updatedAt = Date.now();
      highlightedCards.clear();
      saveDecks();
      render();
    }

    function showDetail(id) {
      if (id === shownId) return;
      shownId = id;
      detail.replaceChildren(...detailPanel(getCard(id)));
    }

    // Selection is tracked by zone position so only the clicked copy is highlighted.
    function select(id, key = null) {
      selectedKey = key;
      showDetail(id);
      zonesEl.querySelectorAll('.zone-card').forEach((element) => element.classList.toggle('selected', key !== null && `${element.dataset.zone}:${element.dataset.index}` === key));
    }

    function addCard(card, zone, index) {
      const blocker = Core.addCardBlocker(deck, card, zone);
      if (blocker) { toast(blocker, true); return false; }
      if (index === undefined || index > deck[zone].length) deck[zone].push(card.id);
      else deck[zone].splice(index, 0, card.id);
      return true;
    }

    function removeCard(zone, index) {
      deck[zone].splice(index, 1);
      touch();
    }

    function moveCard(from, fromIndex, to, toIndex) {
      const [id] = deck[from].splice(fromIndex, 1);
      const card = getCard(id);
      let target = toIndex;
      if (from === to && toIndex !== undefined && toIndex > fromIndex) target -= 1;
      if (!addCard(card, to, target)) {
        deck[from].splice(fromIndex, 0, id);
        return;
      }
      touch();
    }

    function dropOnZone(zone, event) {
      event.preventDefault();
      zonesEl.querySelectorAll('.drag-over').forEach((element) => element.classList.remove('drag-over'));
      if (event.dataTransfer.files?.length && !drag) { importFile(event.dataTransfer.files[0]); return; }
      if (!drag) return;
      const targetCard = event.target.closest('.zone-card');
      const index = targetCard && targetCard.dataset.zone === zone ? Number(targetCard.dataset.index) : undefined;
      const state = drag;
      drag = null;
      if (state.from === 'search') {
        if (addCard(getCard(state.id), zone, index)) touch();
      } else {
        moveCard(state.from, state.index, zone, index);
      }
    }

    async function importFile(file) {
      try {
        const parsed = await App.readImportFile(file);
        const { deck: imported, problems, ocg } = Core.buildDeckFromImport(parsed, resolveName, resolveId);
        const total = imported.main.length + imported.extra.length + imported.side.length;
        if (!total) { warnOcg(ocg); throw new Error('None of the cards in that file could be added.'); }
        deck.main = imported.main;
        deck.extra = imported.extra;
        deck.side = imported.side;
        touch();
        toast(`Imported ${total} card${total === 1 ? '' : 's'}${problems.length ? `; ${problems.length} skipped` : ''}.`, false);
        warnOcg(ocg);
        if (problems.length) {
          openModal({ title: 'Some cards were skipped', content: h('ul', { class: 'problem-list' }, problems.slice(0, 50).map((problem) => h('li', { text: problem }))) });
        }
      } catch (error) {
        toast(error.message, true);
      }
    }

    function importPanel() {
      const picker = App.filePicker(importFile);
      const panel = h('div', { class: 'import-panel' },
        h('div', { class: 'import-icon', text: '↥' }),
        h('strong', { text: 'This deck is empty' }),
        h('p', { text: 'Import a .ydk or text deck list (like “3x Card Name”), drop a file here, or search for cards on the right and drag them in.' }),
        h('button', { class: 'button primary', type: 'button', text: 'Choose YDK / text file', onclick: () => picker.click() }),
        picker);
      return panel;
    }

    function costSummary() {
      return Core.deckCost(deck, App.inventory, getPrice, considerInventory);
    }

    function render() {
      const ownership = Core.allocateOwnership(deck, App.inventory);
      const cost = costSummary();
      const costlyId = cost.mostCostly?.id;
      const isEmpty = Core.ZONES.every((zone) => !deck[zone].length);

      zonesEl.replaceChildren();
      if (isEmpty) zonesEl.append(importPanel());
      for (const zone of Core.ZONES) {
        const grid = h('div', { class: 'zone-grid' });
        deck[zone].forEach((id, index) => {
          const card = getCard(id);
          if (!card) return;
          const key = `${zone}:${index}`;
          const element = cardEl(card, {
            owned: ownership[zone][index],
            costly: id === costlyId,
            className: `zone-card${selectedKey === key ? ' selected' : ''}${highlightedCards.has(key) ? ' seller-highlighted' : ''}`
          });
          element.dataset.zone = zone;
          element.dataset.index = String(index);
          element.draggable = true;
          element.addEventListener('dragstart', (event) => {
            drag = { id, from: zone, index };
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', card.name);
          });
          // A drag that ends without any drop target consuming it means the card was dragged out of the deck.
          element.addEventListener('dragend', () => {
            const dragged = drag;
            drag = null;
            if (dragged && dragged.from === zone && dragged.index === index) removeCard(zone, index);
          });
          element.addEventListener('click', () => select(id, `${zone}:${index}`));
          element.addEventListener('dblclick', () => removeCard(zone, index));
          element.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            if (highlightedCards.has(key)) highlightedCards.delete(key);
            else highlightedCards.add(key);
            element.classList.toggle('seller-highlighted', highlightedCards.has(key));
            renderCost(costSummary());
          });
          const del = h('button', {
            class: 'card-delete', type: 'button', text: '✕', title: 'Remove from deck', 'aria-label': `Remove ${card.name} from deck`,
            draggable: false,
            onclick: (event) => { event.stopPropagation(); removeCard(zone, index); }
          });
          del.addEventListener('dblclick', (event) => event.stopPropagation());
          element.append(del);
          grid.append(element);
        });
        const section = h('div', { class: `zone zone-${zone}`, dataset: { zone } },
          h('div', { class: 'zone-head' },
            h('span', { class: 'zone-title', text: ZONE_TITLES[zone] }),
            h('span', { class: `zone-count${deck[zone].length > Core.ZONE_LIMITS[zone] || (zone === 'main' && deck.main.length && deck.main.length < 40) ? ' warn' : ''}`, text: `${deck[zone].length}${zone === 'main' ? ' (40–60)' : ` / ${Core.ZONE_LIMITS[zone]}`}` })),
          grid);
        section.addEventListener('dragover', (event) => { event.preventDefault(); section.classList.add('drag-over'); });
        section.addEventListener('dragleave', (event) => { if (!section.contains(event.relatedTarget)) section.classList.remove('drag-over'); });
        section.addEventListener('drop', (event) => dropOnZone(zone, event));
        zonesEl.append(section);
      }
      renderCost(cost);
    }

    function renderCost(cost) {
      const toBuy = cost.lines.reduce((sum, line) => sum + line.toBuy, 0);
      const owned = cost.lines.reduce((sum, line) => sum + line.owned, 0);
      const highlightedCount = highlightedCards.size;
      const highlightedBuyCount = highlightedCount ? Array.from(highlightedCards).filter((key) => {
        const [zone, index] = key.split(':');
        return deck[zone]?.[Number(index)] !== undefined
          && (!considerInventory || !Core.allocateOwnership(deck, App.inventory)[zone][Number(index)]);
      }).length : 0;
      const hasCards = cost.lines.length > 0;
      const toggle = h('input', { type: 'checkbox', checked: considerInventory, id: 'consider-inventory' });
      toggle.addEventListener('change', async () => {
        considerInventory = toggle.checked;
        try { await saveSettings({ considerInventory }); } catch (error) { toast(error.message, true); }
        render();
      });
      const costly = cost.mostCostly;
      costBar.replaceChildren(
        h('div', { class: 'cost-main' },
          h('span', { class: 'cost-label', text: 'ESTIMATED COST' }),
          h('strong', { class: 'cost-total', text: formatPrice(cost.total) })),
        h('div', { class: 'cost-detail' },
          h('span', { text: highlightedCount
            ? `${highlightedCount} highlighted · ${highlightedBuyCount} to buy${considerInventory ? '' : ' (inventory ignored)'}`
            : hasCards ? `${toBuy} to buy · ${owned} owned${considerInventory ? '' : ' (ignored)'}` : 'No cards yet' }),
          cost.unpriced ? h('span', { class: 'cost-warn', text: `${cost.unpriced} card${cost.unpriced === 1 ? '' : 's'} without a TCGplayer price not counted` }) : null,
          costly ? h('button', { class: 'link-button', type: 'button', onclick: () => select(costly.id), text: `Most costly: ${getCard(costly.id).name} (${formatPrice(costly.subtotal)})` }) : null),
        h('label', { class: 'toggle', for: 'consider-inventory' }, toggle, h('span', { text: 'Consider Inventory' })),
        h('div', { class: 'cost-actions' },
          h('button', { class: 'button', type: 'button', text: 'Price history', disabled: !hasCards, onclick: showHistory }),
          highlightedCount ? h('button', {
            class: 'button', type: 'button', text: 'Clear highlights', onclick: () => { highlightedCards.clear(); render(); }
          }) : null,
          h('button', {
            class: 'button primary', type: 'button', text: highlightedCount ? `Find sellers (${highlightedCount} highlighted)` : 'Find sellers',
            disabled: highlightedCount ? !highlightedBuyCount : !toBuy,
            onclick: findSellers
          })));
    }

    function findSellers() {
      const cost = costSummary();
      const ownership = Core.allocateOwnership(deck, App.inventory);
      const selectedQuantities = new Map();
      for (const key of highlightedCards) {
        const [zone, rawIndex] = key.split(':');
        const index = Number(rawIndex);
        const id = deck[zone]?.[index];
        if (id === undefined || (considerInventory && ownership[zone][index])) continue;
        selectedQuantities.set(id, (selectedQuantities.get(id) || 0) + 1);
      }
      const selected = highlightedCards.size > 0;
      const buyList = cost.lines.filter((line) => (selected ? selectedQuantities.get(line.id) || 0 : line.toBuy) > 0 && line.unit !== null)
        .map((line) => ({ card: getCard(line.id), quantity: selected ? selectedQuantities.get(line.id) : line.toBuy }));
      const skipped = cost.lines.filter((line) => (selected ? selectedQuantities.get(line.id) || 0 : line.toBuy) > 0 && line.unit === null)
        .map((line) => getCard(line.id).name);
      App.openSellerSearch(buyList, skipped);
    }

    async function showHistory() {
      const body = h('div', { class: 'history' }, h('p', { class: 'modal-text', text: 'Loading price history…' }));
      openModal({ title: `Price history — ${deck.name}`, wide: true, content: body });
      try {
        const history = await window.deckline.getPriceHistory();
        const series = Core.deckValueSeries(deck, history);
        body.replaceChildren();
        if (series.length < 2) {
          body.append(h('p', { class: 'modal-text', text: 'Deckline records card prices when it starts and every 3 hours while it is open. The chart appears once at least two different moments have been recorded for this deck.' }));
          if (series.length) body.append(h('p', { class: 'modal-text', text: `Recorded so far: ${formatPrice(series[0].total)} on ${new Date(series[0].time).toLocaleString()}.` }));
          return;
        }
        const first = series[0];
        const last = series[series.length - 1];
        const change = last.total - first.total;
        const quantities = new Map();
        for (const zone of Core.ZONES) for (const id of deck[zone]) quantities.set(id, (quantities.get(id) || 0) + 1);
        let top = null;
        for (const [id, quantity] of quantities) {
          const line = (getPrice(id) || 0) * quantity;
          if (!top || line > top.line) top = { id, line };
        }
        body.append(
          h('div', { class: 'history-summary' },
            h('span', { text: `Now ${formatPrice(last.total)}` }),
            h('span', { class: change >= 0 ? 'up' : 'down', text: `${change >= 0 ? '+' : '−'}${formatPrice(Math.abs(change))} since ${new Date(first.time).toLocaleDateString()}` }),
            top ? h('span', { text: `Most costly: ${getCard(top.id).name} (${formatPrice(top.line)})` }) : null),
          lineChart(series),
          h('p', { class: 'modal-text small', text: 'Total market value of every card in this deck (ignoring inventory), from prices Deckline recorded on this device.' }));
      } catch (error) {
        body.replaceChildren(h('p', { class: 'modal-text', text: error.message }));
      }
    }

    function openInventory() {
      const entries = Object.entries(App.inventory).map(([id, count]) => ({ card: getCard(Number(id)), count })).filter((entry) => entry.card)
        .sort((left, right) => left.card.name.localeCompare(right.card.name));
      const grid = h('div', { class: 'card-grid inventory-grid readonly' });
      const filter = h('input', { class: 'search-input', type: 'search', placeholder: 'Filter your inventory', 'aria-label': 'Filter inventory' });
      const draw = () => {
        const query = filter.value.trim().toLocaleLowerCase();
        const shown = entries.filter((entry) => entry.card.lname.includes(query));
        grid.replaceChildren(...shown.map(({ card, count }) => cardEl(card, { count })));
        if (!shown.length) grid.append(h('div', { class: 'empty-note', text: entries.length ? 'No owned cards match.' : 'Your inventory is empty. Add cards from the Inventory page.' }));
      };
      filter.addEventListener('input', draw);
      draw();
      openModal({ title: `Your inventory (${entries.reduce((sum, entry) => sum + entry.count, 0)} cards)`, wide: true, content: [filter, grid] });
    }

    function openTestHand() {
      if (!deck.main.length) return;
      let library = [];
      let hand = [];
      const rowWidth = 6 * HAND_CARD_WIDTH + 5 * HAND_GAP;
      const row = h('div', { class: 'hand-row', style: `width:${rowWidth}px;height:${Math.round(HAND_CARD_WIDTH * 1.46)}px` });
      const remaining = h('span', { class: 'pile-count' });
      const pile = h('button', { class: 'pile', type: 'button', title: 'Click to draw a card', 'aria-label': 'Draw a card' }, cardBackEl('pile-card'), remaining);

      function layout() {
        const step = Core.handStep(hand.length, rowWidth, HAND_CARD_WIDTH, HAND_GAP);
        row.replaceChildren(...hand.map((id, index) => {
          const element = cardEl(getCard(id), { className: 'hand-card' });
          element.style.left = `${index * step}px`;
          element.style.zIndex = String(index + 1);
          return element;
        }));
        remaining.textContent = `${library.length} left`;
        pile.disabled = !library.length;
        if (!hand.length) row.replaceChildren(h('div', { class: 'empty-note', text: 'Click the deck to draw.' }));
      }

      function reset() {
        library = Core.shuffled(deck.main);
        hand = [];
        layout();
      }

      function draw(count = 1) {
        for (let index = 0; index < count && library.length; index += 1) hand.push(library.shift());
        layout();
      }

      pile.addEventListener('click', () => draw(1));
      reset();
      openModal({
        title: 'Test Hand',
        wide: true,
        content: [
          h('div', { class: 'hand-layout' }, pile, h('div', { class: 'hand-scroll' }, row)),
          h('div', { class: 'modal-actions' },
            h('button', { class: 'button', type: 'button', text: 'Draw 5', onclick: () => draw(5) }),
            h('button', { class: 'button', type: 'button', text: 'Draw 6', onclick: () => draw(6) }),
            h('button', { class: 'button primary', type: 'button', text: 'Reshuffle', onclick: reset }))
        ]
      });
    }

    const nameInput = h('input', { class: 'deck-title', value: deck.name, maxLength: 80, 'aria-label': 'Deck name' });
    nameInput.addEventListener('input', () => {
      deck.name = nameInput.value.trim() || 'Untitled Deck';
      deck.updatedAt = Date.now();
      saveDecks();
    });

    const browser = cardBrowser({
      placeholder: 'Search by card name',
      decorate: (card) => ({ badge: App.inventory[card.id] ? `Own ${App.inventory[card.id]}` : undefined }),
      onSelect: (card) => select(card.id),
      onActivate: (card) => { if (addCard(card, Core.defaultZone(card))) touch(); },
      makeDraggable: (card, event) => {
        drag = { id: card.id, from: 'search' };
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', card.name);
      }
    });
    const browserPanel = h('aside', { class: 'panel browser-panel' }, h('h3', { text: 'Card Search' }), browser.root);
    // Dropping a deck card back onto the card list removes it from the deck.
    browserPanel.addEventListener('dragover', (event) => { if (drag && drag.from !== 'search') event.preventDefault(); });
    browserPanel.addEventListener('drop', (event) => {
      if (!drag || drag.from === 'search') return;
      event.preventDefault();
      const state = drag;
      drag = null;
      removeCard(state.from, state.index);
    });

    const sortDeck = (mode) => {
      const compare = Core.compareCards(mode);
      for (const zone of Core.ZONES) {
        deck[zone].sort((left, right) => compare(getCard(left), getCard(right)));
      }
      touch();
    };

    const sortSelect = h('select', { class: 'filter-select', 'aria-label': 'Sort deck' },
      h('option', { value: '', text: 'Sort by…' }),
      Core.SORT_MODES.map((mode) => h('option', { value: mode.value, text: mode.label })));
    sortSelect.addEventListener('change', () => {
      if (sortSelect.value) sortDeck(sortSelect.value);
      sortSelect.value = '';
    });

    const saveNow = async () => {
      try {
        deck.updatedAt = Date.now();
        await saveDecksNow();
        toast('Deck saved.');
      } catch (error) {
        toast(`Could not save: ${error.message}`, true);
      }
    };

    const resetDeck = async () => {
      if (!Core.ZONES.some((zone) => deck[zone].length)) return;
      if (await confirmDialog(`Remove every card from “${deck.name}”?`, 'Reset deck', true)) {
        for (const zone of Core.ZONES) deck[zone] = [];
        deck.thumbIds = null;
        selectedKey = null;
        shownId = null;
        detail.replaceChildren(...detailPanel(null));
        touch();
      }
    };

    root.append(
      h('div', { class: 'editor' },
        h('div', { class: 'editor-top' },
          h('button', { class: 'icon-button', type: 'button', title: 'Back to decks', 'aria-label': 'Back to decks', text: '←', onclick: () => { window.App.resumeDeckId = null; navigate('decks'); } }),
          nameInput,
          h('button', { class: 'icon-button', type: 'button', title: 'Save deck', 'aria-label': 'Save deck', text: '💾', onclick: saveNow }),
          h('div', { class: 'editor-tools' },
            sortSelect,
            h('button', { class: 'button', type: 'button', text: 'Test Hand', onclick: openTestHand }),
            h('button', { class: 'button', type: 'button', text: 'My Inventory', onclick: openInventory }),
            h('button', { class: 'button danger-text', type: 'button', text: 'Reset deck', onclick: resetDeck }))),
        h('div', { class: 'editor-body' }, detail, zonesEl, browserPanel),
        costBar));
    detail.append(...detailPanel(null));
    App.hoverCard = (card) => showDetail(card.id);
    render();
    const clearHighlightsOnContextMenu = (event) => {
      if (!highlightedCards.size || (event.target.closest('.zone-card') && zonesEl.contains(event.target))) return;
      highlightedCards.clear();
      zonesEl.querySelectorAll('.seller-highlighted').forEach((element) => element.classList.remove('seller-highlighted'));
      renderCost(costSummary());
    };
    document.addEventListener('contextmenu', clearHighlightsOnContextMenu);
    return { destroy: () => document.removeEventListener('contextmenu', clearHighlightsOnContextMenu) };
  };
})();
