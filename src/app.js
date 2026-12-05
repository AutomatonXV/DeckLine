(() => {
  const { App } = window;
  const { h, navigate, openModal, saveSettings, setCards, toast } = App;
  const $ = (selector) => document.querySelector(selector);

  const SLIDERS = [
    { key: 'budget', label: 'Maximum budget', min: 0, max: 300, step: 5, format: (v) => (v === 300 ? 'No limit' : `$${v}`), ends: ['$0', '$300 · No limit'] },
    { key: 'cardPrice', label: 'Maximum price per card', min: 0, max: 10, step: 0.25, format: (v) => (v === 10 ? 'No limit' : `$${Number(v).toFixed(2)}`), ends: ['$0', '$10 · No limit'] },
    { key: 'rating', label: 'Minimum positive rating', min: 90, max: 100, step: 1, format: (v) => `${v}%`, ends: ['90%', '100%'] },
    { key: 'sales', label: 'Minimum completed sales', min: 1000, max: 50000, step: 1000, format: (v) => (v === 50000 ? '50,000+' : Number(v).toLocaleString()), ends: ['1,000', '50,000+'] },
    { key: 'wiggleRoom', label: 'Seller consolidation wiggle room', min: 1, max: 10, step: 0.25, format: (v) => `$${Number(v).toFixed(2)}`, ends: ['$1.00', '$10.00'] }
  ];
  const SELLER_DEFAULTS = { budget: 100, cardPrice: 5, rating: 95, sales: 10000, wiggleRoom: 2, onlyFavoriteSellers: false };

  function formatEta(seconds) {
    if (!Number.isFinite(seconds)) return 'estimating time…';
    if (seconds < 60) return `${seconds}s left`;
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s left`;
  }

  // Blocks the whole app until every card image is cached, or the user chooses lazy loading.
  async function runBulkDownload() {
    await saveSettings({ bulkImages: 'all', bulkImagesDone: false });
    const bar = h('progress', { class: 'progress-bar big', max: 100, value: 0, 'aria-label': 'Image download progress' });
    const status = h('div', { class: 'blocker-status', text: 'Starting…' });
    const message = h('p', { class: 'modal-text', text: 'Downloading card images so Deckline works smoothly and offline. Please keep the app open.' });
    const actions = h('div', { class: 'modal-actions' });
    const stop = h('button', {
      class: 'link-button', type: 'button', text: 'Stop and use lazy loading',
      onclick: async () => {
        await window.deckline.stopBulkImages();
        await saveSettings({ bulkImages: 'lazy' });
      }
    });
    actions.append(stop);
    const blocker = h('div', { class: 'blocker', role: 'alertdialog', 'aria-label': 'Downloading card images' },
      h('div', { class: 'blocker-box' }, h('h2', { text: 'Downloading card images' }), message, bar, status, actions));
    document.body.append(blocker);

    const off = window.deckline.onBulkProgress(({ done, total, etaSeconds }) => {
      bar.value = total ? (done / total) * 100 : 0;
      status.textContent = `${done.toLocaleString()} / ${total.toLocaleString()} · ${Math.floor(total ? (done / total) * 100 : 0)}% · ${formatEta(etaSeconds)}`;
    });

    try {
      for (;;) {
        try {
          const result = await window.deckline.startBulkImages();
          if (result.stopped) toast('Image download stopped. Images will load as needed.');
          else if (result.started !== false) toast('All card images are downloaded.');
          break;
        } catch (error) {
          const choice = await new Promise((resolve) => {
            message.textContent = `The download hit a problem: ${error.message}`;
            actions.replaceChildren(
              h('button', { class: 'button primary', type: 'button', text: 'Retry', onclick: () => resolve('retry') }),
              h('button', { class: 'button', type: 'button', text: 'Use lazy loading instead', onclick: () => resolve('lazy') }));
          });
          if (choice === 'lazy') {
            await saveSettings({ bulkImages: 'lazy' });
            break;
          }
          message.textContent = 'Downloading card images so Deckline works smoothly and offline. Please keep the app open.';
          actions.replaceChildren(stop);
        }
      }
    } finally {
      off();
      blocker.remove();
    }
  }

  function promptBulkDownload() {
    return new Promise((resolve) => {
      let choice = 'lazy';
      const modal = openModal({
        title: 'Download all card images?',
        dismissible: false,
        content: [
          h('p', { class: 'modal-text', text: `Deckline can download every card image now (about ${Math.round(App.cards.length * 20 / 1024)} MB, roughly ${Math.ceil(App.cards.length / 9 / 60)} minutes at the polite rate limit YGOPRODeck requires). You will have to wait until it finishes.` }),
          h('p', { class: 'modal-text', text: 'If you skip this, images download only when a card first appears on screen. You can change your mind later in Settings.' }),
          h('div', { class: 'modal-actions' },
            h('button', { class: 'button', type: 'button', text: 'Not now — load as needed', onclick: () => modal.close() }),
            h('button', { class: 'button primary', type: 'button', text: 'Download everything', onclick: () => { choice = 'all'; modal.close(); } }))
        ],
        onClose: () => resolve(choice)
      });
    });
  }

  async function firstRun() {
    if (!App.settings.imagePromptDone) {
      const choice = await promptBulkDownload();
      await saveSettings({ imagePromptDone: true, bulkImages: choice });
      if (choice === 'all') await runBulkDownload();
    } else if (App.settings.bulkImages === 'all' && !App.settings.bulkImagesDone) {
      await runBulkDownload();
    }
  }

  function openSettings() {
    const draft = { ...App.settings };
    const rows = SLIDERS.map((slider) => {
      const output = h('output', { text: slider.format(draft[slider.key]) });
      const input = h('input', { type: 'range', min: slider.min, max: slider.max, step: slider.step, value: draft[slider.key], 'aria-label': slider.label });
      input.addEventListener('input', () => {
        draft[slider.key] = Number(input.value);
        output.textContent = slider.format(draft[slider.key]);
      });
      return {
        slider,
        input,
        output,
        row: h('div', { class: 'setting-block' },
          h('div', { class: 'setting-label' }, h('label', { text: slider.label }), output),
          input,
          h('div', { class: 'range-ends' }, h('span', { text: slider.ends[0] }), h('span', { text: slider.ends[1] })))
      };
    });

    const sellerLists = [
      { key: 'favoriteSellers', title: 'Favorite sellers', empty: 'No favorite sellers. Star a seller in a seller plan.' },
      { key: 'blacklistedSellers', title: 'Blocked sellers', empty: 'No blocked sellers. Block a seller in a seller plan.' }
    ].map((list) => {
      draft[list.key] = [...(draft[list.key] || [])];
      const box = h('div', { class: 'setting-block' });
      const redraw = () => {
        box.replaceChildren(h('div', { class: 'setting-label' }, h('label', { text: list.title })));
        if (!draft[list.key].length) box.append(h('div', { class: 'modal-text small', text: list.empty }));
        for (const name of draft[list.key]) {
          box.append(h('div', { class: 'seller-item' },
            h('span', { text: name }),
            h('button', {
              class: 'button small', type: 'button', text: 'Remove', 'aria-label': `Remove ${name}`,
              onclick: () => { draft[list.key] = draft[list.key].filter((entry) => entry !== name); redraw(); }
            })));
        }
      };
      redraw();
      return box;
    });
    const onlyFavoriteSellers = h('label', { class: 'toggle' },
      h('input', {
        type: 'checkbox',
        checked: Boolean(draft.onlyFavoriteSellers),
        onchange: (event) => { draft.onlyFavoriteSellers = event.target.checked; }
      }),
      'Only use favorite sellers');

    const cached = h('span', { class: 'modal-text small', text: 'Counting cached images…' });
    window.deckline.cachedImageCount()
      .then((count) => { cached.textContent = `${count.toLocaleString()} of ${App.cards.length.toLocaleString()} card images are saved on this computer.`; })
      .catch(() => {});
    const download = h('button', {
      class: 'button', type: 'button', text: 'Download all card images',
      onclick: async () => { modal.close(); await runBulkDownload(); }
    });

    const modal = openModal({
      title: 'Settings',
      content: [
        h('div', { class: 'settings-divider', text: 'CARD IMAGES' }),
        cached,
        download,
        h('div', { class: 'settings-divider', text: 'SELLER PREFERENCES' }),
        rows.map((entry) => entry.row),
        onlyFavoriteSellers,
        sellerLists,
        h('div', { class: 'settings-caveat', text: 'Star sellers in a seller plan to add them to your favorites. When enabled, plans only use those sellers. Positive-rating and completed-sales filters apply to public listing data; TCGplayer Direct is always excluded.' }),
        h('div', { class: 'modal-actions' },
          h('button', {
            class: 'button', type: 'button', text: 'Reset seller defaults',
            onclick: () => {
              Object.assign(draft, SELLER_DEFAULTS);
              for (const entry of rows) {
                entry.input.value = draft[entry.slider.key];
                entry.output.textContent = entry.slider.format(draft[entry.slider.key]);
              }
              onlyFavoriteSellers.checked = false;
            }
          }),
          h('button', {
            class: 'button primary', type: 'button', text: 'Save preferences',
            onclick: async () => {
              try {
                const patch = {};
                for (const slider of SLIDERS) patch[slider.key] = draft[slider.key];
                patch.favoriteSellers = draft.favoriteSellers;
                patch.blacklistedSellers = draft.blacklistedSellers;
                patch.onlyFavoriteSellers = draft.onlyFavoriteSellers;
                await saveSettings(patch);
                toast('Preferences saved on this device.');
                modal.close();
              } catch (error) {
                toast(error.message, true);
              }
            }
          }))
      ]
    });
  }

  function showFatal(message, retry) {
    const box = h('div', { class: 'blocker' },
      h('div', { class: 'blocker-box' },
        h('h2', { text: 'Card database unavailable' }),
        h('p', { class: 'modal-text', text: `${message} Deckline needs to download the card database once. Check your internet connection and try again.` }),
        h('div', { class: 'modal-actions' }, h('button', { class: 'button primary', type: 'button', text: 'Retry', onclick: retry }))));
    document.body.append(box);
    return box;
  }

  async function boot() {
    const state = await window.deckline.init();
    let cards = state.cards;
    if (!cards.length) {
      cards = await new Promise((resolve) => {
        let box;
        const attempt = async () => {
          box?.remove();
          try {
            resolve(await window.deckline.retryDatabase());
          } catch (error) {
            box = showFatal(error.message, attempt);
          }
        };
        box = showFatal(state.loadError || 'The card database could not be loaded.', attempt);
      });
    }
    App.settings = state.settings;
    App.decks = state.decks;
    App.inventory = state.inventory;
    setCards(cards);
    $('#boot').remove();

    window.deckline.onCardsUpdated(async () => {
      setCards(await window.deckline.listCards());
      toast('Card database and prices were updated.');
    });
    document.querySelectorAll('[data-nav]').forEach((button) => button.addEventListener('click', () => {
      const target = button.dataset.nav;
      // Returning from Inventory to Decks resumes the deck that was being edited.
      if (target === 'decks' && App.currentName === 'inventory' && App.decks.some((deck) => deck.id === App.resumeDeckId)) {
        navigate('editor', { deckId: App.resumeDeckId });
        return;
      }
      if (target === 'decks') App.resumeDeckId = null;
      navigate(target);
    }));
    $('#settings-open').addEventListener('click', openSettings);
    window.addEventListener('dragover', (event) => event.preventDefault());
    window.addEventListener('drop', (event) => event.preventDefault());

    navigate('decks');
    await firstRun();
  }

  boot().catch((error) => {
    console.error(error);
    $('#boot').textContent = `Deckline could not start: ${error.message}`;
  });
})();
