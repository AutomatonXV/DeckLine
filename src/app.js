(() => {
  const { calculateMissing, calculateOwnedCoverage, calculateStats, hasTcgplayerMarketPrice, mergeDuplicateEntries, parseTextDeck, parseYdk } = window.Deck;
  const { calculateSellerPlans, normalizeMarketName } = window.Market;
  const panes = {
    desired: { fileType: '', entries: [] },
    current: { fileType: '', entries: [] }
  };
  const defaults = { budget: 100, cardPrice: 5, years: 3, rating: 95, sales: 10000, wiggleRoom: 2 };
  let settings = loadSettings();
  let nextId = 1;
  let locked = false;
  let toastTimer;
  let marketScanCancelled = false;
  let sellerPlans = [];
  let selectedSellerPlan = 0;
  let sellerPlanWarnings = [];
  let sellerPlanErrors = [];
  const inputVersions = new Map();
  const suggestionTimers = new Map();
  const suggestionVersions = new Map();
  const $ = (selector) => document.querySelector(selector);

  function loadSettings() {
    try {
      const stored = JSON.parse(localStorage.getItem('deckline-settings'));
      return { ...defaults, ...(stored || {}) };
    } catch (error) {
      showToast('Saved settings could not be read. Defaults are in use.', true);
      return { ...defaults };
    }
  }

  function categoryForEntry(entry) {
    const cardType = `${entry.card?.frameType || ''} ${entry.card?.type || ''}`.toLowerCase();
    if (entry.section === 'extra') {
      if (/fusion/.test(cardType)) return 'fusion';
      if (/xyz/.test(cardType)) return 'xyz';
      if (/synchro/.test(cardType)) return 'synchro';
      if (/link/.test(cardType)) return 'link';
      return 'extra';
    }
    if (/spell/.test(cardType)) return 'spell';
    if (/trap/.test(cardType)) return 'trap';
    return 'monster';
  }

  function isExtraDeckCard(card) {
    return /fusion|synchro|xyz|link/i.test(`${card?.frameType || ''} ${card?.type || ''}`);
  }

  function updateImportedPrice(row, entry) {
    const priceLabel = row.querySelector('.imported-price');
    const price = Number(entry.card?.card_prices?.[0]?.tcgplayer_price);
    const hasPrice = hasTcgplayerMarketPrice(entry.card);
    const cardCap = settings.cardPrice === 10 ? Infinity : Number(settings.cardPrice);
    priceLabel.textContent = hasPrice ? formatPrice(price) : '—';
    priceLabel.classList.toggle('over-limit', hasPrice && price > cardCap);
    priceLabel.title = hasPrice ? 'TCGplayer estimated market value per copy' : 'No TCGplayer listing or market price is available';
  }

  function createImportedRow(entry, paneName, coverage = { covered: 0, remaining: entry.quantity }) {
    const row = document.createElement('div');
    const category = categoryForEntry(entry);
    row.className = `imported-row${entry.status === 'invalid' ? ' is-invalid' : ''}${paneName === 'desired' ? ` card-${category}` : ''}`;
    const noTcgListing = paneName === 'desired' && entry.status === 'valid' && !hasTcgplayerMarketPrice(entry.card);
    if (noTcgListing) row.classList.add('no-tcg-listing');
    if (paneName === 'desired' && coverage.remaining === 0 && coverage.covered > 0) row.classList.add('is-owned');
    row.dataset.uid = String(entry.uid);
    const quantity = document.createElement('span');
    quantity.className = 'imported-quantity';
    if (paneName === 'desired' && coverage.covered > 0) {
      const original = document.createElement('del');
      original.textContent = `${entry.quantity}×`;
      quantity.append(original);
      if (coverage.remaining > 0) {
        const remaining = document.createElement('span');
        remaining.className = 'remaining-quantity';
        remaining.textContent = `${coverage.remaining}×`;
        quantity.append(remaining);
      }
    } else {
      quantity.textContent = `${entry.quantity}×`;
    }
    const name = document.createElement(paneName === 'desired' ? 'a' : 'span');
    name.className = `imported-name${paneName === 'desired' ? ' imported-name-link' : ''}`;
    name.textContent = entry.name;
    if (paneName === 'desired') {
      name.href = `https://www.tcgplayer.com/search/yugioh/product?q=${encodeURIComponent(entry.name)}`;
      name.dataset.searchCard = entry.name;
      name.title = `Search TCGplayer for ${entry.name}`;
    }
    const price = document.createElement('span');
    price.className = 'imported-price';
    const status = document.createElement('span');
    status.className = 'imported-status';
    status.textContent = noTcgListing ? 'NO TCG LISTING' : entry.status === 'valid' ? 'VERIFIED' : entry.status === 'invalid' ? 'NOT FOUND' : entry.status === 'error' ? 'CHECK FAILED' : 'CHECKING';
    if (noTcgListing) status.title = 'Skipped during TCGplayer search because no TCGplayer listing is available.';
    const remove = document.createElement('button');
    remove.className = 'imported-remove';
    remove.type = 'button';
    remove.dataset.removeImported = paneName;
    remove.dataset.uid = String(entry.uid);
    remove.setAttribute('aria-label', `Remove ${entry.name}`);
    remove.title = 'Remove card';
    remove.textContent = '×';
    row.append(quantity, name, price, status, remove);
    updateImportedPrice(row, entry);
    return row;
  }

  function setSettingsOutputs() {
    $('#budget-slider').value = settings.budget;
    $('#card-price-slider').value = settings.cardPrice;
    $('#years-slider').value = settings.years;
    $('#rating-slider').value = settings.rating;
    $('#sales-slider').value = settings.sales;
    $('#wiggle-slider').value = settings.wiggleRoom;
    $('#budget-value').textContent = settings.budget === 300 ? 'No limit' : `$${settings.budget}`;
    $('#card-price-value').textContent = settings.cardPrice === 10 ? 'No limit' : `$${Number(settings.cardPrice).toFixed(2)}`;
    $('#years-value').textContent = settings.years === 0 ? 'Any' : `${settings.years}+ years`;
    $('#rating-value').textContent = `${settings.rating}%`;
    $('#sales-value').textContent = settings.sales === 50000 ? '50,000+' : Number(settings.sales).toLocaleString();
    $('#wiggle-value').textContent = `$${Number(settings.wiggleRoom).toFixed(2)}`;
  }

  function showToast(message, isError = false) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 4000);
  }

  function hideSuggestions(form) {
    clearTimeout(suggestionTimers.get(form));
    suggestionVersions.set(form, (suggestionVersions.get(form) || 0) + 1);
    const input = form.querySelector('.quick-name');
    const list = form.parentElement.querySelector('.quick-suggestions');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-busy', 'false');
    list.classList.add('hidden');
    list.replaceChildren();
  }

  function scheduleSuggestions(form) {
    clearTimeout(suggestionTimers.get(form));
    const input = form.querySelector('.quick-name');
    const list = form.parentElement.querySelector('.quick-suggestions');
    const query = input.value.trim();
    const version = (suggestionVersions.get(form) || 0) + 1;
    suggestionVersions.set(form, version);
    if (query.length <= 3) {
      input.setAttribute('aria-expanded', 'false');
      input.setAttribute('aria-busy', 'false');
      list.classList.add('hidden');
      list.replaceChildren();
      return;
    }

    input.setAttribute('aria-busy', 'true');
    suggestionTimers.set(form, setTimeout(async () => {
      try {
        const suggestions = await window.deckline.suggestCardNames(query);
        if (suggestionVersions.get(form) !== version) return;
        list.replaceChildren(...suggestions.map((suggestion) => {
          const option = document.createElement('button');
          option.type = 'button';
          option.className = 'quick-suggestion';
          option.setAttribute('role', 'option');
          option.dataset.suggestionName = suggestion.name;
          const name = document.createElement('span');
          name.textContent = suggestion.name;
          option.append(name);
          if (suggestion.type) {
            const type = document.createElement('small');
            type.textContent = suggestion.type;
            option.append(type);
          }
          return option;
        }));
        list.classList.toggle('hidden', suggestions.length === 0);
        input.setAttribute('aria-expanded', String(suggestions.length > 0));
      } catch (error) {
        if (suggestionVersions.get(form) !== version) return;
        list.classList.add('hidden');
        list.replaceChildren();
        input.setAttribute('aria-expanded', 'false');
      } finally {
        if (suggestionVersions.get(form) === version) input.setAttribute('aria-busy', 'false');
      }
    }, 300));
  }

  function addEntry(paneName, values = {}) {
    const entry = {
      uid: nextId++,
      name: values.name || '',
      quantity: values.quantity || 1,
      section: values.section || 'main',
      status: values.name ? 'pending' : 'empty',
      card: null,
      id: values.id || null
    };
    panes[paneName].entries.push(entry);
    return entry;
  }

  function renderPane(paneName) {
    const pane = panes[paneName];
    const importBox = $(`#${paneName}-import`);
    const importedList = $(`#${paneName}-imported`);
    const categoryOrder = { monster: 0, spell: 1, trap: 2, fusion: 3, synchro: 4, xyz: 5, link: 6, extra: 7 };
    const importedEntries = pane.entries
      .filter((entry) => entry.name.trim())
      .sort((left, right) => categoryOrder[categoryForEntry(left)] - categoryOrder[categoryForEntry(right)]);
    const coverage = paneName === 'desired'
      ? calculateOwnedCoverage(importedEntries, panes.current.entries)
      : [];
    importBox.classList.toggle('hidden', importedEntries.length > 0);
    importedList.classList.toggle('hidden', importedEntries.length === 0);
    $(`#${paneName}-editor`).classList.toggle('has-imported', importedEntries.length > 0);
    const input = importBox.querySelector('[data-file]');
    input.accept = '.ydk,.txt,text/plain';
    if (importedEntries.length) {
      const heading = document.createElement('div');
      heading.className = 'imported-list-head';
      const title = document.createElement('span');
      title.textContent = pane.fileType === 'ydk' ? 'IMPORTED YDK DECK' : pane.fileType === 'txt' ? 'IMPORTED TEXT LIST' : 'CARD LIST';
      const count = document.createElement('span');
      count.textContent = `${importedEntries.reduce((sum, entry) => sum + entry.quantity, 0)} CARDS`;
      const reset = document.createElement('button');
      reset.className = 'import-reset';
      reset.type = 'button';
      reset.dataset.resetImport = paneName;
      reset.textContent = 'Reset';
      heading.append(title, count, reset);
      importedList.replaceChildren(heading, ...importedEntries.map((entry, index) => createImportedRow(entry, paneName, coverage[index])));
    } else {
      importedList.replaceChildren();
    }
    updateCounts();
    renderStats();
    if (paneName === 'current') renderPane('desired');
    if (locked) applyLockedState();
  }

  function updateCounts() {
    for (const paneName of Object.keys(panes)) {
      const entries = panes[paneName].entries;
      const total = entries.reduce((sum, entry) => sum + (entry.name.trim() ? entry.quantity : 0), 0);
      $(`#${paneName}-count`).textContent = `${total} ${total === 1 ? 'card' : 'cards'}`;
    }
  }

  function formatPrice(value) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
  }

  function renderStats() {
    const remainingEntries = calculateMissing(panes.desired.entries, panes.current.entries)
      .map((item) => ({ ...item, status: 'valid' }));
    const stats = calculateStats(remainingEntries);
    $('#deck-estimate').textContent = formatPrice(stats.marketValue);
    $('#estimate-caption').textContent = stats.unpriced ? `${stats.unpriced} needed card${stats.unpriced === 1 ? '' : 's'} without a market price` : 'Estimated market value of remaining copies';
    $('#desired-imported').querySelectorAll('.imported-row').forEach((row) => {
      const entry = panes.desired.entries.find((item) => item.uid === Number(row.dataset.uid));
      if (entry) updateImportedPrice(row, entry);
    });

    const cardCap = settings.cardPrice === 10 ? Infinity : Number(settings.cardPrice);
    const overPrice = panes.desired.entries.filter((entry) => {
      const price = Number(entry.card?.card_prices?.[0]?.tcgplayer_price);
      return entry.status === 'valid' && Number.isFinite(price) && price > cardCap;
    });
    const budget = settings.budget === 300 ? Infinity : Number(settings.budget);
    const notice = $('#budget-notice');
    const warnings = [];
    if (budget !== Infinity && stats.marketValue > budget) warnings.push(`Desired deck estimate is ${formatPrice(stats.marketValue - budget)} over your ${formatPrice(budget)} budget.`);
    if (overPrice.length) warnings.push(`${overPrice.length} card${overPrice.length === 1 ? '' : 's'} exceed your ${formatPrice(cardCap)} per-card limit.`);
    notice.textContent = warnings.join(' ');
    notice.classList.toggle('hidden', warnings.length === 0);
  }

  function applyLockedState() {
    document.body.classList.toggle('locked', locked);
    for (const name of Object.keys(panes)) {
      const editor = $(`#${name}-editor`);
      editor.querySelectorAll('input').forEach((input) => { input.disabled = locked; });
      editor.querySelectorAll('button').forEach((button) => { button.disabled = locked; });
      editor.querySelectorAll('.file-button').forEach((label) => { label.hidden = locked; });
    }
    $('#edit-lists').classList.toggle('hidden', !locked);
    $('#search-market').disabled = locked;
  }

  async function validateEntry(paneName, entry) {
    const name = entry.name.trim();
    if (!name) {
      entry.status = 'empty';
      entry.card = null;
      updateRowStatus(paneName, entry);
      renderStats();
      return true;
    }
    const key = `${paneName}:${entry.uid}`;
    const version = (inputVersions.get(key) || 0) + 1;
    inputVersions.set(key, version);
    entry.status = 'checking';
    entry.card = null;
    updateRowStatus(paneName, entry);
    try {
      const result = await window.deckline.findCardByName(name);
      if (inputVersions.get(key) !== version) return false;
      entry.status = result.found ? 'valid' : 'invalid';
      entry.card = result.card || null;
      if (entry.card) {
        entry.name = entry.card.name;
        if (isExtraDeckCard(entry.card)) entry.section = 'extra';
      }
      updateRowStatus(paneName, entry);
      updateCounts();
      renderStats();
      return result.found;
    } catch (error) {
      if (inputVersions.get(key) !== version) return false;
      entry.status = 'error';
      entry.card = null;
      updateRowStatus(paneName, entry);
      renderStats();
      showToast(`Could not check “${name}”: ${error.message}`, true);
      return false;
    }
  }

  function updateRowStatus(paneName, entry) {
    const importedRow = $(`#${paneName}-imported [data-uid="${entry.uid}"]`);
    if (importedRow) {
      const noTcgListing = paneName === 'desired' && entry.status === 'valid' && !hasTcgplayerMarketPrice(entry.card);
      importedRow.classList.toggle('no-tcg-listing', noTcgListing);
      importedRow.classList.toggle('is-invalid', entry.status === 'invalid');
      importedRow.querySelector('.imported-status').textContent =
        noTcgListing ? 'NO TCG LISTING' : entry.status === 'valid' ? 'VERIFIED' : entry.status === 'invalid' ? 'NOT FOUND' : entry.status === 'error' ? 'CHECK FAILED' : 'CHECKING';
      if (entry.status === 'valid') importedRow.querySelector('.imported-name').textContent = entry.name;
    }
  }

  async function loadTextFile(file) {
    const paneName = file.dataset.file;
    const target = panes[paneName];
    const input = file;
    const selectedFile = input.files?.[0];
    input.value = '';
    if (!selectedFile) return;
    try {
      const text = await selectedFile.text();
      const extension = selectedFile.name.toLowerCase().split('.').pop();
      if (!['ydk', 'txt'].includes(extension)) throw new Error('Choose a .ydk or .txt deck file.');
      const isYdk = extension === 'ydk';
      target.fileType = extension;
      if (isYdk) {
        const parsed = mergeDuplicateEntries(parseYdk(text));
        const resolved = await window.deckline.findCardsByIds(parsed.map((entry) => entry.id));
        const byId = new Map(resolved.map((entry) => [entry.id, entry.card]));
        const missing = new Set();
        const entries = parsed.map((item) => {
          const card = byId.get(item.id);
          if (!card) missing.add(item.id);
          return { id: item.id, name: card?.name || `Unknown card ID ${item.id}`, quantity: item.quantity, section: item.section, status: card ? 'valid' : 'invalid', card: card || null, uid: nextId++ };
        });
        target.entries = entries;
        if (missing.size) showToast(`${missing.size} card ID${missing.size === 1 ? '' : 's'} could not be found in the card database.`, true);
      } else {
        const parsed = mergeDuplicateEntries(parseTextDeck(text));
        target.entries = parsed.map((item) => ({ ...item, status: 'pending', card: null, uid: nextId++ }));
        for (const entry of target.entries) await validateEntry(paneName, entry);
      }
      renderPane(paneName);
      showToast(`${selectedFile.name} loaded.`);
    } catch (error) {
      showToast(error.message || 'Could not read this deck file.', true);
    }
  }

  function flashInvalid() {
    const button = $('#search-market');
    button.classList.remove('invalid');
    void button.offsetWidth;
    button.classList.add('invalid');
    button.querySelector('.button-label').textContent = 'Invalid card!';
    for (const paneName of Object.keys(panes)) {
      for (const entry of panes[paneName].entries) {
        if (entry.status === 'invalid') {
          const row = $(`#${paneName}-rows [data-uid="${entry.uid}"]`);
          row?.classList.add('is-invalid');
          $(`#${paneName}-imported [data-uid="${entry.uid}"]`)?.classList.add('is-invalid');
        }
      }
    }
    setTimeout(() => {
      button.classList.remove('invalid');
      button.querySelector('.button-label').textContent = 'Search market';
      for (const paneName of Object.keys(panes)) {
        for (const entry of panes[paneName].entries) {
          if (entry.status !== 'invalid') $(`#${paneName}-rows [data-uid="${entry.uid}"]`)?.classList.remove('is-invalid');
          if (entry.status !== 'invalid') $(`#${paneName}-imported [data-uid="${entry.uid}"]`)?.classList.remove('is-invalid');
        }
      }
    }, 3000);
  }

  function setMarketProgress(value, label, complete = false) {
    const root = $('#market-progress');
    root.classList.remove('hidden');
    root.classList.toggle('is-complete', complete);
    $('#market-progress-bar').value = Math.max(0, Math.min(100, value));
    $('#market-progress-label').textContent = label;
    $('#market-cancel').classList.toggle('hidden', complete);
  }

  async function searchMarket() {
    if (!panes.desired.entries.some((entry) => entry.name.trim())) {
      showToast('Add at least one card to your desired deck first.', true);
      return;
    }
    const button = $('#search-market');
    button.disabled = true;
    button.querySelector('.button-label').textContent = 'Checking names…';
    $('#search-status').textContent = '';
    const allEntries = [...panes.desired.entries, ...panes.current.entries].filter((entry) => entry.name.trim());
    let failedCheck = false;
    for (const entry of allEntries) {
      if (entry.status !== 'valid' || !entry.card) {
        const paneName = panes.desired.entries.includes(entry) ? 'desired' : 'current';
        const valid = await validateEntry(paneName, entry);
        if (!valid) failedCheck = true;
      }
    }
    if (failedCheck) {
      const hasApiError = allEntries.some((entry) => entry.status === 'error');
      button.disabled = false;
      if (hasApiError) {
        button.querySelector('.button-label').textContent = 'Search market';
        $('#search-status').textContent = 'Could not verify every card. Check your connection and try again.';
        $('#search-status').classList.add('error');
        return;
      }
      $('#search-status').classList.remove('error');
      $('#search-status').textContent = 'Correct the highlighted names, then search again.';
      flashInvalid();
      return;
    }

    const missing = calculateMissing(panes.desired.entries, panes.current.entries);
    const searchableMissing = missing.filter((item) => hasTcgplayerMarketPrice(item.card));
    const unavailableCount = missing.length - searchableMissing.length;
    locked = true;
    applyLockedState();
    button.querySelector('.button-label').textContent = 'Deck locked';
    $('#market-dialog').showModal();
    $('#search-status').classList.remove('error');
    $('#seller-plan').classList.add('hidden');
    sellerPlans = [];
    selectedSellerPlan = 0;
    sellerPlanWarnings = [];
    sellerPlanErrors = [];

    if (!missing.length) {
      renderMissing(missing, null);
      setMarketProgress(100, 'Search complete — your collection covers the desired deck.', true);
      $('#search-status').textContent = 'Your collection covers the entire desired deck — nothing to buy.';
      notifyMarketCompletion({ sellerCount: 0, planCount: 1, cardCount: 0, skippedCount: 0, allOwned: true });
      return;
    }

    const warnings = [];
    if (unavailableCount) {
      warnings.push(`Skipped ${unavailableCount} card${unavailableCount === 1 ? '' : 's'} without a TCGplayer listing; those cards were not searched.`);
    }
    if (!searchableMissing.length) {
      sellerPlans = calculateSellerPlans([], [], settings);
      sellerPlanWarnings = warnings;
      sellerPlanErrors = [];
      renderMissing([], sellerPlans[0]);
      renderSellerPlan(sellerPlans, 0, warnings, []);
      setMarketProgress(100, 'Search complete — unavailable cards were skipped.', true);
      $('#search-status').textContent = `${unavailableCount} missing card${unavailableCount === 1 ? '' : 's'} skipped because no TCGplayer listing is available.`;
      notifyMarketCompletion({ sellerCount: 0, planCount: sellerPlans.length, cardCount: 0, skippedCount: unavailableCount, hadIssues: true });
      return;
    }

    $('#search-status').textContent = '';
    setMarketProgress(0, 'Preparing seller plan…');
    marketScanCancelled = false;
    const offers = [];
    const scanErrors = [];
    let activeSearchIndex = 0;
    const removeProgressListener = window.deckline.onMarketProgress((progress) => {
      const candidateProgress = Number.isFinite(progress.candidateIndex) && Number.isFinite(progress.candidateCount) && progress.candidateCount > 0
        ? progress.candidateIndex / progress.candidateCount
        : 0;
      setMarketProgress(((activeSearchIndex + candidateProgress) / searchableMissing.length) * 100, progress.message);
    });

    try {
      for (const [index, item] of searchableMissing.entries()) {
        activeSearchIndex = index;
        setMarketProgress((index / searchableMissing.length) * 100, `Searching TCGplayer for ${item.card.name} (${index + 1} of ${searchableMissing.length})…`);
        $('#market-progress-label').textContent = `Searching TCGplayer for ${item.card.name} (${index + 1} of ${searchableMissing.length})…`;
        try {
          const result = await window.deckline.findTcgplayerOffers(item.card.name);
          offers.push(...result.offers);
          warnings.push(...result.warnings);
          if (!result.offers.length && result.candidates) {
            warnings.push(`No eligible seller listings were found for ${item.card.name}.`);
          }
          setMarketProgress(((index + 1) / searchableMissing.length) * 100, `Finished ${item.card.name} (${index + 1} of ${searchableMissing.length}).`);
        } catch (error) {
          if (marketScanCancelled) warnings.push('Search cancelled. The seller plan only includes results collected so far.');
          else scanErrors.push(`${item.card.name}: ${error.message}`);
          for (const remaining of searchableMissing.slice(index + 1)) {
            warnings.push(`${remaining.card.name} was not searched.`);
          }
          break;
        }
      }
    } finally {
      removeProgressListener();
    }

    sellerPlans = calculateSellerPlans(
      searchableMissing.map((item) => ({ name: item.card.name, quantity: item.quantity })),
      offers,
      settings
    );
    selectedSellerPlan = 0;
    sellerPlanWarnings = warnings;
    sellerPlanErrors = scanErrors;
    const plan = sellerPlans[0];
    renderMissing(searchableMissing, plan);
    renderSellerPlan(sellerPlans, selectedSellerPlan, warnings, scanErrors);
    setMarketProgress(100, scanErrors.length ? 'Search complete with issues.' : 'Search complete.', true);
    if (scanErrors.length) {
      $('#search-status').textContent = 'Some public listings could not be read. The buy list shows the results collected so far.';
      $('#search-status').classList.add('error');
    } else {
      $('#search-status').textContent = `Checked public TCGplayer listings for ${searchableMissing.length} card${searchableMissing.length === 1 ? '' : 's'}${unavailableCount ? `; skipped ${unavailableCount} without TCGplayer listings` : ''}.`;
    }
    notifyMarketCompletion({
      sellerCount: plan.sellers.length,
      planCount: sellerPlans.length,
      cardCount: plan.filledQuantity,
      skippedCount: unavailableCount,
      hadIssues: Boolean(scanErrors.length || plan.unfilled.length || unavailableCount)
    });
  }

  function renderMissing(missing, plan) {
    if (plan) {
      $('#missing-estimate').textContent = formatPrice(plan.total);
    } else {
      const estimate = missing.reduce((total, item) => {
        const price = Number(item.card.card_prices?.[0]?.tcgplayer_price);
        return total + (Number.isFinite(price) && price > 0 ? price * item.quantity : 0);
      }, 0);
      $('#missing-estimate').textContent = formatPrice(estimate);
    }
  }

  function notifyMarketCompletion(summary) {
    window.deckline.notifyMarketComplete(summary).catch((error) => console.warn('Could not show the search-complete notification:', error));
  }

  function renderSellerPlan(plans, planIndex, warnings, scanErrors) {
    const plan = plans[planIndex];
    const root = $('#seller-plan');
    root.replaceChildren();
    const head = document.createElement('div');
    head.className = 'seller-plan-head';
    const title = document.createElement('span');
    title.className = 'seller-plan-title';
    title.textContent = `${plan.label || `PLAN ${planIndex + 1}`} · ${plan.sellers.length} ${plan.sellers.length === 1 ? 'SELLER' : 'SELLERS'}`;
    const total = document.createElement('span');
    total.className = 'seller-plan-total';
    total.textContent = `${formatPrice(plan.total)}${plan.shippingUnknownCount ? ' + ? shipping' : ''} estimated delivered`;
    head.append(title);
    if (plans.length > 1) {
      const navigation = document.createElement('div');
      navigation.className = 'seller-plan-navigation';
      const previous = document.createElement('button');
      previous.type = 'button';
      previous.className = 'seller-plan-arrow';
      previous.dataset.planStep = '-1';
      previous.disabled = planIndex === 0;
      previous.setAttribute('aria-label', 'Previous seller plan');
      previous.textContent = '‹';
      const position = document.createElement('span');
      position.textContent = `${planIndex + 1} / ${plans.length}`;
      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'seller-plan-arrow';
      next.dataset.planStep = '1';
      next.disabled = planIndex === plans.length - 1;
      next.setAttribute('aria-label', 'Next seller plan');
      next.textContent = '›';
      navigation.append(previous, position, next);
      head.append(navigation);
    }
    head.append(total);
    root.append(head);

    if (plan.sellers.length) {
      const strategy = document.createElement('p');
      strategy.className = 'market-disclaimer';
      strategy.textContent = `Prioritizes seller coverage and consolidation; sellers within $${Number(settings.wiggleRoom).toFixed(2)} per copy of the lowest eligible price may be preferred to keep more cards together. Shipping and seller inventory can change at checkout.`;
      root.append(strategy);
    } else {
      const empty = document.createElement('p');
      empty.className = 'seller-plan-unfilled';
      empty.textContent = 'No sellers matched the current price, rating, sales, and tenure preferences. Open a card search to review listings manually.';
      root.append(empty);
    }

    for (const seller of plan.sellers) {
      const packageBox = document.createElement('section');
      packageBox.className = 'seller-package';
      const packageHead = document.createElement('div');
      packageHead.className = 'seller-package-head';
      const identity = document.createElement('div');
      const sellerName = document.createElement(seller.sellerUrl ? 'a' : 'span');
      sellerName.className = 'seller-package-name';
      sellerName.textContent = seller.seller;
      if (seller.sellerUrl) {
        sellerName.href = seller.sellerUrl;
        sellerName.dataset.openMarketUrl = seller.sellerUrl;
      }
      const sellerMeta = document.createElement('div');
      sellerMeta.className = 'seller-package-meta';
      const rating = Number.isFinite(seller.rating) ? `${seller.rating}% positive` : 'rating unavailable';
      const sales = Number.isFinite(seller.sales)
        ? `${seller.sales.toLocaleString()}${seller.sales === 50000 ? '+' : ''} sales`
        : 'sales unavailable';
      const shipping = seller.shippingKnown ? `${formatPrice(seller.shipping)} est. shipping` : 'shipping unavailable';
      sellerMeta.textContent = `${new Set(seller.items.map((item) => normalizeMarketName(item.name))).size} card names · ${rating} · ${sales} · ${shipping}`;
      identity.append(sellerName, sellerMeta);
      const sellerTotal = document.createElement('span');
      sellerTotal.className = 'seller-package-total';
      sellerTotal.textContent = `${formatPrice(seller.total)}${seller.shippingKnown ? '' : ' + ?'}`;
      packageHead.append(identity, sellerTotal);
      packageBox.append(packageHead);

      for (const item of seller.items) {
        const detail = document.createElement('div');
        detail.className = 'seller-package-item';
        const cardLabel = document.createElement('span');
        cardLabel.textContent = `${item.quantity}× ${item.name}`;
        if (item.directFulfilled) {
          const badge = document.createElement('span');
          badge.className = 'direct-fulfillment';
          badge.textContent = 'DIRECT FULFILLED';
          cardLabel.append(badge);
        }
        const quote = document.createElement('span');
        quote.textContent = `${formatPrice(item.unitPrice)} ea.`;
        detail.append(cardLabel, quote);
        packageBox.append(detail);
      }

      root.append(packageBox);
    }

    if (plan.unfilled.length) {
      const incomplete = document.createElement('div');
      incomplete.className = 'seller-plan-unfilled';
      incomplete.textContent = `Could not find enough eligible stock for: ${plan.unfilled.map((item) => `${item.quantity}× ${item.name}`).join(', ')}.`;
      root.append(incomplete);
    }
    const warningsToShow = [...new Set([...warnings, ...scanErrors])];
    if (plan.shippingUnknownCount) {
      warningsToShow.push(`Shipping was not shown for ${plan.shippingUnknownCount} selected seller${plan.shippingUnknownCount === 1 ? '' : 's'}; those package totals are incomplete.`);
    }
    if (plan.excluded.tenure && settings.years > 0) {
      warningsToShow.push(`Excluded ${plan.excluded.tenure} listings because TCGplayer’s public pages do not expose enough seller-tenure data to verify your ${settings.years}+ year minimum.`);
    }
    const excluded = plan.excluded.direct + plan.excluded.price + plan.excluded.rating + plan.excluded.sales;
    if (excluded) {
      warningsToShow.push(`Filtered out ${excluded} listings that did not meet Direct-seller, per-card price, positive-rating, or completed-sales preferences.`);
    }
    if (settings.budget !== 300 && plan.total > Number(settings.budget)) {
      warningsToShow.push(`Estimated buy-list total is ${formatPrice(plan.total - Number(settings.budget))} over your ${formatPrice(Number(settings.budget))} budget.`);
    }
    if (warningsToShow.length) {
      const warning = document.createElement('div');
      warning.className = 'seller-plan-warning';
      warning.textContent = [...new Set(warningsToShow)].join(' ');
      root.append(warning);
    }
    root.classList.toggle('hidden', !plan.sellers.length && !warningsToShow.length && !plan.unfilled.length);
    root.classList.remove('hidden');
  }

  $('#seller-plan').addEventListener('click', (event) => {
    const control = event.target.closest('[data-plan-step]');
    if (!control) return;
    const nextIndex = selectedSellerPlan + Number(control.dataset.planStep);
    if (nextIndex < 0 || nextIndex >= sellerPlans.length) return;
    selectedSellerPlan = nextIndex;
    renderSellerPlan(sellerPlans, selectedSellerPlan, sellerPlanWarnings, sellerPlanErrors);
  });

  document.querySelectorAll('.quick-entry').forEach((form) => {
    const input = form.querySelector('.quick-name');
    const list = form.parentElement.querySelector('.quick-suggestions');
    form.addEventListener('input', (event) => {
      if (event.target === input) scheduleSuggestions(form);
    });
    form.parentElement.addEventListener('keydown', (event) => {
      const options = Array.from(list.querySelectorAll('.quick-suggestion'));
      if (event.key === 'Escape' && !list.classList.contains('hidden')) {
        event.preventDefault();
        hideSuggestions(form);
        input.focus();
      } else if (event.key === 'ArrowDown' && event.target === input && options.length) {
        event.preventDefault();
        options[0].focus();
      } else if (event.key === 'ArrowDown' && options.includes(event.target)) {
        event.preventDefault();
        options[Math.min(options.length - 1, options.indexOf(event.target) + 1)].focus();
      } else if (event.key === 'ArrowUp' && options.includes(event.target)) {
        event.preventDefault();
        const index = options.indexOf(event.target);
        if (index === 0) input.focus();
        else options[index - 1].focus();
      }
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (locked) return;
      hideSuggestions(form);
      const paneName = form.dataset.quickEntry;
      const quantity = Number(form.querySelector('.quick-quantity').value);
      const nameInput = form.querySelector('.quick-name');
      const name = nameInput.value.trim();
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 60 || !name) {
        showToast('Enter a card name and a quantity from 1 to 60.', true);
        return;
      }
      const entry = addEntry(paneName, { name, quantity });
      nameInput.value = '';
      renderPane(paneName);
      await validateEntry(paneName, entry);
      panes[paneName].entries = mergeDuplicateEntries(panes[paneName].entries);
      renderPane(paneName);
      nameInput.focus();
    });
  });

  $('.workspace').addEventListener('change', (event) => {
    if (event.target.matches('[data-file]')) loadTextFile(event.target);
  });
  function handleMarketLink(event) {
    const openMarketUrl = event.target.closest('[data-open-market-url]');
    if (!openMarketUrl) return;
    event.preventDefault();
    window.deckline.openMarketUrl(openMarketUrl.dataset.openMarketUrl).catch((error) => showToast(error.message, true));
  }

  $('.workspace').addEventListener('click', (event) => {
    const cardSearch = event.target.closest('[data-search-card]');
    if (cardSearch) {
      event.preventDefault();
      window.deckline.openTcgplayerSearch(cardSearch.dataset.searchCard).catch((error) => showToast(error.message, true));
      return;
    }
    const suggestion = event.target.closest('[data-suggestion-name]');
    if (suggestion) {
      const form = suggestion.closest('.quick-entry-wrap').querySelector('.quick-entry');
      const input = form.querySelector('.quick-name');
      input.value = suggestion.dataset.suggestionName;
      hideSuggestions(form);
      input.focus();
      return;
    }
    const reset = event.target.closest('[data-reset-import]');
    if (reset && !locked) {
      const paneName = reset.dataset.resetImport;
      panes[paneName].entries = [];
      panes[paneName].fileType = '';
      renderPane(paneName);
      return;
    }
    const removeImported = event.target.closest('[data-remove-imported]');
    if (removeImported && !locked) {
      const paneName = removeImported.dataset.removeImported;
      panes[paneName].entries = panes[paneName].entries.filter((entry) => entry.uid !== Number(removeImported.dataset.uid));
      if (!panes[paneName].entries.length) panes[paneName].fileType = '';
      renderPane(paneName);
      return;
    }
  });
  $('#market-dialog').addEventListener('click', handleMarketLink);
  $('#market-close').addEventListener('click', () => $('#market-dialog').close());
  $('#search-market').addEventListener('click', searchMarket);
  $('#market-cancel').addEventListener('click', () => {
    marketScanCancelled = true;
    $('#market-progress-label').textContent = 'Stopping the public listing search…';
    window.deckline.cancelMarketSearch().catch((error) => showToast(error.message, true));
  });
  $('#edit-lists').addEventListener('click', () => {
    locked = false;
    $('#market-dialog').close();
    $('#search-market').classList.remove('hidden');
    $('#search-market').querySelector('.button-label').textContent = 'Search market';
    $('#search-status').textContent = '';
    applyLockedState();
  });

  const settingsDialog = $('#settings-dialog');
  const settingInputs = {
    'budget-slider': ['budget', (value) => value === 300 ? 'No limit' : `$${value}`],
    'card-price-slider': ['cardPrice', (value) => value === 10 ? 'No limit' : `$${Number(value).toFixed(2)}`],
    'years-slider': ['years', (value) => value === 0 ? 'Any' : `${value}+ years`],
    'rating-slider': ['rating', (value) => `${value}%`],
    'sales-slider': ['sales', (value) => value === 50000 ? '50,000+' : Number(value).toLocaleString()],
    'wiggle-slider': ['wiggleRoom', (value) => `$${Number(value).toFixed(2)}`]
  };
  for (const [id, [key, formatter]] of Object.entries(settingInputs)) {
    $(`#${id}`).addEventListener('input', (event) => {
      settings[key] = Number(event.target.value);
      $(`#${id.replace('-slider', '-value')}`).textContent = formatter(settings[key]);
    });
  }
  $('#settings-open').addEventListener('click', () => {
    setSettingsOutputs();
    settingsDialog.returnValue = '';
    settingsDialog.showModal();
  });
  $('#settings-reset').addEventListener('click', () => {
    settings = { ...defaults };
    setSettingsOutputs();
  });
  settingsDialog.addEventListener('close', () => {
    if (settingsDialog.returnValue !== 'save') {
      settings = { ...settings, ...loadSettings() };
      setSettingsOutputs();
      return;
    }
    try {
      localStorage.setItem('deckline-settings', JSON.stringify(settings));
      renderStats();
      showToast('Preferences saved on this device.');
    } catch (error) {
      showToast(`Preferences could not be saved: ${error.message}`, true);
    }
  });

  window.addEventListener('dragover', (event) => event.preventDefault());
  document.querySelectorAll('.import-box').forEach((box) => {
    box.addEventListener('dragover', (event) => { event.preventDefault(); box.classList.add('drag-over'); });
    box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
    box.addEventListener('drop', async (event) => {
      event.preventDefault();
      box.classList.remove('drag-over');
      const file = event.dataTransfer.files[0];
      if (!file) return;
      const paneName = box.id.startsWith('desired') ? 'desired' : 'current';
      const picker = $(`[data-file="${paneName}"]`);
      const transfer = new DataTransfer();
      transfer.items.add(file);
      picker.files = transfer.files;
      await loadTextFile(picker);
    });
  });

  for (const paneName of Object.keys(panes)) {
    addEntry(paneName);
    renderPane(paneName);
  }
  setSettingsOutputs();
})();
