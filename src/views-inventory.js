(() => {
  const { h, cardBrowser, cardEl, confirmDialog, formatPrice, getCard, resolveId, resolveName, saveInventory, toast, warnOcg } = window.App;
  const { buildInventoryFromImport, compareCards, parseTextList, parseYdk, SORT_MODES } = window.Core;

  async function readImportFile(file) {
    if (!file) throw new Error('No file selected.');
    if (file.size > 1024 * 1024) throw new Error('That file is too large to be a card list.');
    const text = await file.text();
    return /\.ydk$/i.test(file.name) || /^#created by|^#main/im.test(text) ? parseYdk(text) : parseTextList(text);
  }

  function filePicker(onFile) {
    const input = h('input', { type: 'file', accept: '.ydk,.txt,text/plain', class: 'hidden-input' });
    input.addEventListener('change', async () => {
      const [file] = input.files;
      input.value = '';
      try {
        await onFile(file);
      } catch (error) {
        toast(error.message, true);
      }
    });
    return input;
  }

  window.App.readImportFile = readImportFile;
  window.App.filePicker = filePicker;

  window.App.views.inventory = (root) => {
    const { App } = window;
    let ownedFilter = '';
    let sortMode = 'az';
    let selectedId = null;
    let shownId = null;

    const detail = h('aside', { class: 'detail panel' }, ...App.detailPanel(null));
    const grid = h('div', { class: 'card-grid inventory-grid' });
    const summary = h('div', { class: 'inventory-summary' });
    const area = h('section', { class: 'panel inventory-area' });
    const filterInput = h('input', { class: 'search-input', type: 'search', placeholder: 'Filter your inventory', maxLength: 120, 'aria-label': 'Filter inventory' });
    const sortSelect = h('select', { class: 'filter-select', 'aria-label': 'Sort inventory' },
      SORT_MODES.map((mode) => h('option', { value: mode.value, text: mode.label })));

    const select = (card) => {
      selectedId = card.id;
      showDetail(card);
      grid.querySelectorAll('.card').forEach((element) => element.classList.toggle('selected', Number(element.dataset.id) === selectedId));
    };
    const showDetail = (card) => {
      if (card.id === shownId) return;
      shownId = card.id;
      detail.replaceChildren(...App.detailPanel(card));
    };
    App.hoverCard = showDetail;

    const changeCount = (card, delta) => {
      const next = Math.max(0, (App.inventory[card.id] || 0) + delta);
      if (next) App.inventory[card.id] = next;
      else delete App.inventory[card.id];
      saveInventory();
      renderOwned();
      browser.refresh();
    };

    function renderOwned() {
      const all = Object.entries(App.inventory).map(([id, count]) => ({ card: getCard(Number(id)), count })).filter((entry) => entry.card);
      const compare = compareCards(sortMode);
      const entries = all
        .filter((entry) => entry.card.lname.includes(ownedFilter))
        .sort((left, right) => compare(left.card, right.card));
      const total = all.reduce((sum, entry) => sum + entry.count, 0);
      const value = all.reduce((sum, entry) => sum + (entry.card.price || 0) * entry.count, 0);
      summary.textContent = `${all.length.toLocaleString()} unique · ${total.toLocaleString()} total cards · est. value ${formatPrice(value)}`;

      grid.replaceChildren(...entries.map(({ card, count }) => {
        const element = cardEl(card, { count, className: card.id === selectedId ? 'selected' : '' });
        element.addEventListener('click', () => select(card));
        element.append(h('div', { class: 'stack-controls' },
          h('button', { type: 'button', title: 'Remove one', 'aria-label': `Remove one ${card.name}`, text: '−', onclick: (event) => { event.stopPropagation(); changeCount(card, -1); } }),
          h('button', { type: 'button', title: 'Add one', 'aria-label': `Add one ${card.name}`, text: '+', onclick: (event) => { event.stopPropagation(); changeCount(card, 1); } }),
          h('button', { type: 'button', title: 'Remove all copies', 'aria-label': `Remove all ${card.name}`, text: '🗑', onclick: (event) => { event.stopPropagation(); changeCount(card, -count); } })));
        return element;
      }));
      if (!entries.length) {
        grid.append(h('div', { class: 'empty-note', text: all.length ? 'No owned cards match that filter.' : 'Your inventory is empty. Search for a card on the right and double-click or drag it here to add the copies you own, or import a list.' }));
      }
    }

    const browser = cardBrowser({
      placeholder: 'Search by card name',
      decorate: (card) => ({ badge: App.inventory[card.id] ? `Own ${App.inventory[card.id]}` : undefined }),
      onSelect: select,
      onActivate: (card) => changeCount(card, 1),
      makeDraggable: (card, event) => {
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('application/x-deckline-card', String(card.id));
        event.dataTransfer.setData('text/plain', card.name);
      }
    });

    area.addEventListener('dragover', (event) => { event.preventDefault(); area.classList.add('drag-over'); });
    area.addEventListener('dragleave', (event) => { if (!area.contains(event.relatedTarget)) area.classList.remove('drag-over'); });
    area.addEventListener('drop', (event) => {
      event.preventDefault();
      area.classList.remove('drag-over');
      const id = Number(event.dataTransfer.getData('application/x-deckline-card'));
      const card = id ? getCard(id) : null;
      if (card) changeCount(card, 1);
    });

    filterInput.addEventListener('input', () => {
      ownedFilter = filterInput.value.trim().toLocaleLowerCase();
      renderOwned();
    });
    sortSelect.addEventListener('change', () => {
      sortMode = sortSelect.value;
      renderOwned();
    });

    const picker = filePicker(async (file) => {
      const parsed = await readImportFile(file);
      const { counts, problems, ocg } = buildInventoryFromImport(parsed, resolveName, resolveId);
      const added = Object.values(counts).reduce((sum, count) => sum + count, 0);
      for (const [id, count] of Object.entries(counts)) App.inventory[id] = (App.inventory[id] || 0) + count;
      saveInventory();
      renderOwned();
      browser.refresh();
      toast(`Added ${added} card${added === 1 ? '' : 's'} to your inventory${problems.length ? `; ${problems.length} not recognised` : ''}.`, problems.length > 0 && added === 0);
      warnOcg(ocg);
    });

    area.append(
      h('div', { class: 'inventory-tools' }, filterInput, sortSelect),
      summary,
      grid);

    root.append(
      h('div', { class: 'editor' },
        h('div', { class: 'editor-top' },
          h('h1', { class: 'page-title', text: 'Inventory' }),
          h('div', { class: 'editor-tools' },
            h('button', { class: 'button', type: 'button', text: 'Import YDK / text list', onclick: () => picker.click() }),
            h('button', {
              class: 'button danger-text', type: 'button', text: 'Clear inventory',
              onclick: async () => {
                if (Object.keys(App.inventory).length && await confirmDialog('Remove every card from your inventory?', 'Clear inventory', true)) {
                  App.inventory = {};
                  saveInventory();
                  renderOwned();
                  browser.refresh();
                }
              }
            })),
          picker),
        h('div', { class: 'editor-body' },
          detail,
          area,
          h('aside', { class: 'panel browser-panel' }, h('h3', { text: 'Card Search' }), browser.root))));
    renderOwned();
  };
})();
