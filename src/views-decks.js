(() => {
  const { h, cardBackEl, cardEl, confirmDialog, navigate, openModal, saveDecks, getCard } = window.App;
  const { thumbnailIds, emptyDeck } = window.Core;
  const MAX_DECKS = 100;

  const newId = () => `deck-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  function createDeck(base = {}) {
    const now = Date.now();
    return { ...emptyDeck(), thumbIds: null, ...base, id: newId(), createdAt: now, updatedAt: now };
  }

  function thumbnail(deck) {
    const ids = thumbnailIds(deck, getCard);
    if (!ids.length) return h('div', { class: 'thumb-stack empty' }, cardBackEl('thumb-card thumb-0'));
    return h('div', { class: 'thumb-stack' }, ids.map((id, index) => {
      const card = getCard(id);
      const element = cardEl(card, { className: `thumb-card thumb-${index}` });
      // Cards sit side by side with a fixed overlap, centred as a group.
      element.style.left = `${(150 - (90 + 28 * (ids.length - 1))) / 2 + index * 28}px`;
      return element;
    }));
  }

  function pickThumbnails(deck, rerender) {
    const unique = [...new Set([...deck.extra, ...deck.main, ...deck.side])].map(getCard).filter(Boolean);
    if (!unique.length) {
      window.App.toast('Add cards to this deck before choosing thumbnail cards.', true);
      return;
    }
    let selected = thumbnailIds(deck, getCard).slice(0, 3);
    const grid = h('div', { class: 'card-grid picker-grid' });
    const counter = h('span', { class: 'picker-count' });
    const draw = () => {
      grid.replaceChildren(...unique.map((card) => {
        const element = cardEl(card, { className: selected.includes(card.id) ? 'selected' : '' });
        element.addEventListener('click', () => {
          if (selected.includes(card.id)) selected = selected.filter((id) => id !== card.id);
          else if (selected.length < 3) selected = [...selected, card.id];
          draw();
        });
        return element;
      }));
      counter.textContent = `${selected.length} / 3 selected`;
    };
    draw();
    const modal = openModal({
      title: `Thumbnail cards — ${deck.name}`,
      wide: true,
      content: [
        h('p', { class: 'modal-text', text: 'Pick up to 3 cards to show on this deck’s tile.' }),
        grid,
        h('div', { class: 'modal-actions' },
          counter,
          h('button', { class: 'button', type: 'button', text: 'Use automatic (Extra Deck)', onclick: () => { deck.thumbIds = null; saveDecks(); modal.close(); rerender(); } }),
          h('button', { class: 'button primary', type: 'button', text: 'Save', onclick: () => { deck.thumbIds = selected; saveDecks(); modal.close(); rerender(); } }))
      ]
    });
  }

  function icon(label, symbol, handler) {
    return h('button', {
      class: 'tile-action', type: 'button', title: label, 'aria-label': label, text: symbol,
      onclick: (event) => { event.stopPropagation(); handler(); }
    });
  }

  window.App.views.decks = (root) => {
    const { App } = window;
    const render = () => {
      root.replaceChildren();
      const grid = h('div', { class: 'deck-grid' });
      const canCreate = App.decks.length < MAX_DECKS;
      grid.append(h('button', {
        class: 'deck-tile new-deck', type: 'button', 'aria-label': 'Create a new deck', disabled: !canCreate,
        onclick: () => {
          const deck = createDeck({ name: 'New Deck' });
          App.decks.push(deck);
          saveDecks();
          navigate('editor', { deckId: deck.id });
        }
      }, h('span', { class: 'plus-ring', text: '+' })));

      for (const deck of App.decks) {
        const tile = h('div', {
          class: 'deck-tile', role: 'button', tabIndex: 0, 'aria-label': `Open ${deck.name}`,
          onclick: () => navigate('editor', { deckId: deck.id }),
          onkeydown: (event) => { if (event.key === 'Enter') navigate('editor', { deckId: deck.id }); }
        });
        tile.append(
          h('div', { class: 'tile-actions' },
            icon('Choose thumbnail cards', '▣', () => pickThumbnails(deck, render)),
            icon('Clone deck', '⧉', () => {
              if (App.decks.length >= MAX_DECKS) { App.toast(`You can store up to ${MAX_DECKS} decks.`, true); return; }
              const copy = createDeck({
                name: `${deck.name} (copy)`.slice(0, 80),
                main: [...deck.main], extra: [...deck.extra], side: [...deck.side],
                thumbIds: deck.thumbIds ? [...deck.thumbIds] : null
              });
              App.decks.splice(App.decks.indexOf(deck) + 1, 0, copy);
              saveDecks();
              render();
            }),
            icon('Delete deck', '🗑', async () => {
              if (await confirmDialog(`Delete “${deck.name}”? This cannot be undone.`, 'Delete', true)) {
                App.decks = App.decks.filter((item) => item !== deck);
                saveDecks();
                render();
              }
            })),
          thumbnail(deck),
          h('div', { class: 'deck-name', text: deck.name }),
          h('div', { class: 'deck-meta', text: `${deck.main.length} main · ${deck.extra.length} extra · ${deck.side.length} side` }));
        grid.append(tile);
      }

      root.append(
        h('div', { class: 'page-head' },
          h('h1', { text: 'My Decks' }),
          h('span', { class: 'page-meta', text: `Number of Decks ${App.decks.length}/${MAX_DECKS}` })),
        grid);
    };
    render();
  };
})();
