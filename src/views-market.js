(() => {
  const { h, formatPrice, openModal, toast } = window.App;
  const { calculateSellerPlans, normalizeMarketName, normalizeSellerName } = window.Market;

  function openLink(url) {
    window.deckline.openMarketUrl(url).catch((error) => toast(error.message, true));
  }

  function renderPlan(root, plans, index, warnings, errors, settings, onStep, onSeller) {
    const plan = plans[index];
    const favoriteKeys = new Set((settings.favoriteSellers || []).map(normalizeSellerName));
    root.replaceChildren();

    const head = h('div', { class: 'plan-head' },
      h('span', { class: 'plan-title', text: `${plan.label || `PLAN ${index + 1}`} · ${plan.sellers.length} ${plan.sellers.length === 1 ? 'SELLER' : 'SELLERS'}` }));
    if (plans.length > 1) {
      head.append(h('div', { class: 'plan-nav' },
        h('button', { class: 'button small', type: 'button', text: '‹', disabled: index === 0, 'aria-label': 'Previous plan', onclick: () => onStep(-1) }),
        h('span', { text: `${index + 1} / ${plans.length}` }),
        h('button', { class: 'button small', type: 'button', text: '›', disabled: index === plans.length - 1, 'aria-label': 'Next plan', onclick: () => onStep(1) })));
    }
    head.append(h('span', { class: 'plan-total', text: `${formatPrice(plan.total)}${plan.shippingUnknownCount ? ' + ? shipping' : ''} estimated delivered` }));
    root.append(head);

    if (plan.sellers.length) {
      const wiggle = Number(settings.wiggleRoom).toFixed(2);
      const note = plan.label === 'CHEAPEST PLAN'
        ? 'Lowest estimated delivered price that fills as much of the list as possible.'
        : plan.label === 'MOST CARDS PER SELLER'
          ? `Fewest sellers regardless of price; sellers within $${wiggle} per copy of the lowest eligible price may be preferred to keep cards together.`
          : 'An alternative way to split the order across sellers.';
      const favoriteNote = plan.label !== 'CHEAPEST PLAN' && favoriteKeys.size ? ' Favorite sellers are used first where they carry your cards.' : '';
      root.append(h('p', { class: 'modal-text small', text: `${note}${favoriteNote} Shipping and stock can change at checkout.` }));
    } else {
      root.append(h('div', { class: 'plan-warning', text: 'No sellers matched your price, rating, and sales preferences. Open a card search on TCGplayer to review listings manually.' }));
    }

    for (const seller of plan.sellers) {
      const rating = Number.isFinite(seller.rating) ? `${seller.rating}% positive` : 'rating unavailable';
      const sales = Number.isFinite(seller.sales) ? `${seller.sales.toLocaleString()}${seller.sales === 50000 ? '+' : ''} sales` : 'sales unavailable';
      const shipping = seller.shippingKnown ? `${formatPrice(seller.shipping)} est. shipping` : 'shipping unavailable';
      const cardNames = new Set(seller.items.map((item) => normalizeMarketName(item.name))).size;
      const isFavorite = favoriteKeys.has(normalizeSellerName(seller.seller));
      root.append(h('section', { class: 'seller-package' },
        h('div', { class: 'seller-head' },
          h('div', {},
            seller.sellerUrl
              ? h('a', { class: 'seller-name', href: '#', text: seller.seller, onclick: (event) => { event.preventDefault(); openLink(seller.sellerUrl); } })
              : h('span', { class: 'seller-name', text: seller.seller }),
            isFavorite ? h('span', { class: 'direct-badge', text: '★ FAVORITE' }) : null,
            h('div', { class: 'seller-meta', text: `${cardNames} card names · ${rating} · ${sales} · ${shipping}` }),
            onSeller ? h('div', { class: 'seller-actions' },
              h('button', { class: 'button small', type: 'button', text: isFavorite ? '★ Unfavorite' : '☆ Favorite', onclick: () => onSeller(seller.seller, 'favorite') }),
              h('button', { class: 'button small', type: 'button', text: '⊘ Block seller', onclick: () => onSeller(seller.seller, 'block') })) : null),
          h('span', { class: 'seller-total', text: `${formatPrice(seller.total)}${seller.shippingKnown ? '' : ' + ?'}` })),
        seller.items.map((item) => h('div', { class: 'seller-item' },
          h('span', {},
            `${item.quantity}× `,
            item.productUrl ? h('a', { href: '#', text: item.name, onclick: (event) => { event.preventDefault(); openLink(item.productUrl); } }) : item.name,
            item.directFulfilled ? h('span', { class: 'direct-badge', text: 'DIRECT FULFILLED' }) : null),
          h('span', { text: `${formatPrice(item.unitPrice)} ea.` })))));
    }

    if (plan.unfilled.length) {
      root.append(h('div', { class: 'plan-warning', text: `Could not find enough eligible stock for: ${plan.unfilled.map((item) => `${item.quantity}× ${item.name}`).join(', ')}.` }));
    }
    const notes = [...new Set([...warnings, ...errors])];
    if (plan.shippingUnknownCount) notes.push(`Shipping was not shown for ${plan.shippingUnknownCount} selected seller${plan.shippingUnknownCount === 1 ? '' : 's'}; those totals are incomplete.`);
    if (plan.excluded.tenure && settings.years > 0) notes.push(`Excluded ${plan.excluded.tenure} listings because seller tenure cannot be verified for your ${settings.years}+ year minimum.`);
    const excluded = plan.excluded.direct + plan.excluded.price + plan.excluded.rating + plan.excluded.sales + plan.excluded.blacklisted + plan.excluded.favorite;
    if (excluded) notes.push(`Filtered out ${excluded} listings that did not meet your Direct-seller, blocked-seller, per-card price, rating, or sales preferences${settings.onlyFavoriteSellers ? ', or were not from a favorite seller' : ''}.`);
    if (settings.budget !== 300 && plan.total > Number(settings.budget)) {
      notes.push(`Estimated total is ${formatPrice(plan.total - Number(settings.budget))} over your ${formatPrice(Number(settings.budget))} budget.`);
    }
    if (notes.length) root.append(h('div', { class: 'plan-warning', text: [...new Set(notes)].join(' ') }));
  }

  window.App.openSellerSearch = async (buyList, skipped = []) => {
    const settings = window.App.settings;
    let cancelled = false;
    let finished = false;
    let removeListener = () => {};
    const label = h('span', { text: 'Preparing public listings…' });
    const bar = h('progress', { max: 100, value: 0, class: 'progress-bar', 'aria-label': 'Market search progress' });
    const cancel = h('button', {
      class: 'button small', type: 'button', text: 'Cancel',
      onclick: () => { cancelled = true; label.textContent = 'Stopping the public listing search…'; window.deckline.cancelMarketSearch(); }
    });
    const progress = h('div', { class: 'market-progress' }, h('div', { class: 'progress-copy' }, label, cancel), bar);
    const planRoot = h('div', { class: 'plan' });
    const total = buyList.reduce((sum, item) => sum + item.quantity, 0);
    const modal = openModal({
      title: 'Seller plan',
      wide: true,
      content: [
        h('p', { class: 'modal-text small', text: `Searching public TCGplayer listings for ${total} card${total === 1 ? '' : 's'} you still need. TCGplayer Direct is excluded as the seller; prices come from TCGplayer’s public pages and may change.` }),
        progress,
        planRoot
      ],
      onClose: () => {
        cancelled = true;
        removeListener();
        if (!finished) window.deckline.cancelMarketSearch();
      }
    });

    const warnings = [];
    if (skipped.length) warnings.push(`Skipped ${skipped.length} card${skipped.length === 1 ? '' : 's'} without a TCGplayer price (OCG-only or unlisted): ${skipped.join(', ')}.`);
    const offers = [];
    const errors = [];
    let active = 0;
    removeListener = window.deckline.onMarketProgress((update) => {
      const fraction = Number.isFinite(update.candidateIndex) && update.candidateCount > 0 ? update.candidateIndex / update.candidateCount : 0;
      bar.value = ((active + fraction) / buyList.length) * 100;
      label.textContent = update.message;
    });

    for (const [index, item] of buyList.entries()) {
      if (cancelled) break;
      active = index;
      label.textContent = `Searching TCGplayer for ${item.card.name} (${index + 1} of ${buyList.length})…`;
      bar.value = (index / buyList.length) * 100;
      try {
        const result = await window.deckline.findTcgplayerOffers(item.card.name);
        offers.push(...result.offers);
        warnings.push(...result.warnings);
        if (!result.offers.length && result.candidates) warnings.push(`No eligible seller listings were found for ${item.card.name}.`);
      } catch (error) {
        if (cancelled) warnings.push('Search cancelled. The plan only includes results collected so far.');
        else errors.push(`${item.card.name}: ${error.message}`);
        for (const remaining of buyList.slice(index + 1)) warnings.push(`${remaining.card.name} was not searched.`);
        break;
      }
    }
    removeListener();
    finished = true;
    if (!modal.dialog.isConnected) return;

    bar.value = 100;
    cancel.remove();
    label.textContent = errors.length ? 'Search complete with issues.' : cancelled ? 'Search stopped.' : 'Search complete.';
    const requests = buyList.map((item) => ({ name: item.card.name, quantity: item.quantity }));
    let currentSettings = settings;
    let plans = calculateSellerPlans(requests, offers, currentSettings);
    let planIndex = 0;
    const onSeller = async (name, action) => {
      const key = normalizeSellerName(name);
      const without = (list) => (list || []).filter((entry) => normalizeSellerName(entry) !== key);
      const favorites = without(currentSettings.favoriteSellers);
      const blacklist = without(currentSettings.blacklistedSellers);
      const wasFavorite = (currentSettings.favoriteSellers || []).length !== favorites.length;
      const wasBlocked = (currentSettings.blacklistedSellers || []).length !== blacklist.length;
      if (action === 'favorite' && !wasFavorite) favorites.push(name);
      if (action === 'block' && !wasBlocked) blacklist.push(name);
      try {
        await window.App.saveSettings({ favoriteSellers: favorites, blacklistedSellers: blacklist });
      } catch (error) {
        toast(error.message, true);
        return;
      }
      currentSettings = window.App.settings;
      plans = calculateSellerPlans(requests, offers, currentSettings);
      planIndex = Math.min(planIndex, Math.max(0, plans.length - 1));
      draw();
    };
    const draw = () => {
      if (!plans.length) {
        planRoot.replaceChildren(h('div', { class: 'plan-warning', text: 'No plan could be built.' }));
        return;
      }
      renderPlan(planRoot, plans, planIndex, warnings, errors, currentSettings, (step) => {
        planIndex = Math.min(plans.length - 1, Math.max(0, planIndex + step));
        draw();
      }, onSeller);
    };
    if (plans.length) {
      draw();
      const best = plans[0];
      window.deckline.notifyMarketComplete({
        sellerCount: best.sellers.length,
        planCount: plans.length,
        cardCount: best.filledQuantity,
        skippedCount: skipped.length,
        hadIssues: Boolean(errors.length || best.unfilled.length || skipped.length)
      }).catch(() => {});
    } else {
      planRoot.append(h('div', { class: 'plan-warning', text: 'No plan could be built.' }));
    }
  };
})();
