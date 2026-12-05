function normalizeMarketName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function planItemFromOffer(option, quantity) {
  return {
    name: option.name,
    quantity,
    unitPrice: option.price,
    directFulfilled: option.directFulfilled,
    productUrl: option.productUrl,
    shipping: option.shipping,
    shippingKnown: option.shippingKnown,
    freeShippingThreshold: option.freeShippingThreshold,
    rating: option.rating,
    sales: option.sales,
    sellerUrl: option.sellerUrl
  };
}

function recalculateSellerPackage(seller) {
  seller.subtotal = seller.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  seller.shipping = seller.items.reduce((maximum, item) => Math.max(maximum, item.shipping || 0), 0);
  seller.shippingKnown = seller.items.every((item) => item.shippingKnown);
  const freeThreshold = seller.items.reduce((maximum, item) => {
    const threshold = item.freeShippingThreshold;
    return Number.isFinite(threshold) ? Math.max(maximum, threshold) : maximum;
  }, null);
  if (freeThreshold !== null && seller.subtotal > freeThreshold) {
    seller.shipping = 0;
    seller.shippingKnown = true;
  }
  seller.total = seller.subtotal + seller.shipping;
  const representative = seller.items.find((item) => item.sellerUrl);
  seller.sellerUrl = representative?.sellerUrl || seller.sellerUrl;
  seller.rating = seller.items.find((item) => Number.isFinite(item.rating))?.rating ?? seller.rating;
  seller.sales = seller.items.find((item) => Number.isFinite(item.sales))?.sales ?? seller.sales;
}

function regroupSmallSellerPackages(selected, sellerOffers, lowestCardPrices, wiggleRoom) {
  const cardCount = (seller) => new Set(seller.items.map((item) => normalizeMarketName(item.name))).size;
  const sourcePackages = [...selected].sort((left, right) => cardCount(left) - cardCount(right));

  for (const source of sourcePackages) {
    const sourceCardCount = cardCount(source);
    if (sourceCardCount === 0 || sourceCardCount > 2) continue;

    for (const item of [...source.items]) {
      const cardKey = normalizeMarketName(item.name);
      const eligibleTargets = selected
        .filter((target) => target !== source && cardCount(target) > sourceCardCount)
        .map((target) => {
          const options = sellerOffers.get(target.seller)?.get(cardKey) || [];
          const inRange = options.filter((option) => option.price <= (lowestCardPrices.get(cardKey) ?? Infinity) + wiggleRoom);
          const available = inRange.reduce((sum, option) => {
            const alreadyUsed = target.items
              .filter((assigned) => normalizeMarketName(assigned.name) === cardKey
                && assigned.productUrl === option.productUrl && assigned.unitPrice === option.price)
              .reduce((quantity, assigned) => quantity + assigned.quantity, 0);
            return sum + Math.max(0, option.quantity - alreadyUsed);
          }, 0);
          return { target, inRange, available };
        })
        .filter((candidate) => candidate.available > 0)
        .sort((left, right) => cardCount(right.target) - cardCount(left.target)
          || right.available - left.available
          || Math.min(...left.inRange.map((option) => option.price)) - Math.min(...right.inRange.map((option) => option.price)));
      const destination = eligibleTargets[0];
      if (!destination) continue;

      let toMove = Math.min(item.quantity, destination.available);
      const options = [...destination.inRange].sort((left, right) => left.price - right.price);
      for (const option of options) {
        if (!toMove) break;
        const alreadyUsed = destination.target.items
          .filter((assigned) => normalizeMarketName(assigned.name) === cardKey
            && assigned.productUrl === option.productUrl && assigned.unitPrice === option.price)
          .reduce((quantity, assigned) => quantity + assigned.quantity, 0);
        const quantity = Math.min(toMove, Math.max(0, option.quantity - alreadyUsed));
        if (!quantity) continue;
        destination.target.items.push(planItemFromOffer(option, quantity));
        item.quantity -= quantity;
        toMove -= quantity;
      }
      source.items = source.items.filter((assigned) => assigned.quantity > 0);
    }
  }

  const retained = selected.filter((seller) => seller.items.length > 0);
  for (const seller of retained) recalculateSellerPackage(seller);
  selected.splice(0, selected.length, ...retained);
}

function calculateSellerPlan(requests, offers, preferences = {}, strategy = {}) {
  const needs = new Map();
  for (const request of requests) {
    const key = normalizeMarketName(request.name);
    if (!key || !Number.isSafeInteger(request.quantity) || request.quantity < 1) continue;
    const existing = needs.get(key);
    needs.set(key, { name: existing?.name || request.name, remaining: (existing?.remaining || 0) + request.quantity });
  }

  const maxPrice = Number(preferences.cardPrice) === 10 ? Infinity : Number(preferences.cardPrice ?? 10);
  const minimumRating = Number(preferences.rating ?? 90);
  const minimumSales = Number(preferences.sales ?? 0);
  const minimumYears = Number(preferences.years ?? 0);
  const configuredWiggleRoom = Number(preferences.wiggleRoom ?? 2);
  const wiggleRoom = Number.isFinite(configuredWiggleRoom) ? Math.max(1, configuredWiggleRoom) : 2;
  const sellers = new Map();
  const excluded = { direct: 0, price: 0, rating: 0, sales: 0, tenure: 0, blacklisted: 0, favorite: 0 };
  const seen = new Set();
  const blacklist = sellerNameSet(preferences.blacklistedSellers);
  const favorites = sellerNameSet(preferences.favoriteSellers);

  for (const offer of offers) {
    const cardKey = normalizeMarketName(offer.name);
    const seller = String(offer.seller || '').trim();
    const price = Number(offer.price);
    const quantity = Number(offer.quantity);
    if (!needs.has(cardKey) || !seller || !Number.isFinite(price) || price < 0 || !Number.isSafeInteger(quantity) || quantity < 1) continue;
    if (/^tcgplayer\s+direct$/i.test(seller)) {
      excluded.direct += 1;
      continue;
    }
    if (blacklist.has(normalizeSellerName(seller))) {
      excluded.blacklisted += 1;
      continue;
    }
    if (preferences.onlyFavoriteSellers && !favorites.has(normalizeSellerName(seller))) {
      excluded.favorite += 1;
      continue;
    }
    if (price > maxPrice) {
      excluded.price += 1;
      continue;
    }
    if (!Number.isFinite(Number(offer.rating)) || Number(offer.rating) < minimumRating) {
      excluded.rating += 1;
      continue;
    }
    if (!Number.isFinite(Number(offer.sales)) || Number(offer.sales) < minimumSales) {
      excluded.sales += 1;
      continue;
    }
    // Tenure is not shown in public listing rows, so it is only enforced when a value is actually known.
    if (minimumYears > 0 && Number.isFinite(Number(offer.years)) && Number(offer.years) < minimumYears) {
      excluded.tenure += 1;
      continue;
    }

    const fingerprint = [cardKey, seller.toLocaleLowerCase(), offer.productUrl || '', price, quantity].join('|');
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    if (!sellers.has(seller)) sellers.set(seller, new Map());
    const byCard = sellers.get(seller);
    if (!byCard.has(cardKey)) byCard.set(cardKey, []);
    byCard.get(cardKey).push({
      name: needs.get(cardKey).name,
      seller,
      price,
      quantity,
      shipping: typeof offer.shipping === 'number' && Number.isFinite(offer.shipping) ? Math.max(0, offer.shipping) : 0,
      shippingKnown: typeof offer.shipping === 'number' && Number.isFinite(offer.shipping),
      freeShippingThreshold: typeof offer.freeShippingThreshold === 'number' && Number.isFinite(offer.freeShippingThreshold)
        ? offer.freeShippingThreshold
        : null,
      rating: Number(offer.rating),
      sales: Number(offer.sales),
      directFulfilled: Boolean(offer.directFulfilled),
      sellerUrl: offer.sellerUrl || '',
      productUrl: offer.productUrl || ''
    });
  }

  for (const cards of sellers.values()) {
    for (const options of cards.values()) options.sort((a, b) => a.price - b.price);
  }

  const lowestCardPrices = new Map();
  for (const cards of sellers.values()) {
    for (const [cardKey, options] of cards) {
      const price = options[0]?.price;
      if (Number.isFinite(price)) lowestCardPrices.set(cardKey, Math.min(lowestCardPrices.get(cardKey) ?? Infinity, price));
    }
  }

  const selected = [];
  const remaining = new Map(Array.from(needs, ([key, value]) => [key, value.remaining]));
  const availableSellers = new Set(sellers.keys());

  while (availableSellers.size && Array.from(remaining.values()).some((quantity) => quantity > 0)) {
    const candidates = [];
    for (const seller of availableSellers) {
      const byCard = sellers.get(seller);
      let coverage = 0;
      let merchandise = 0;
      let shipping = 0;
      let shippingKnown = true;
      let freeThreshold = null;
      let quantityCoverage = 0;
      let wiggleCoverage = 0;
      let wiggleQuantity = 0;
      const allocations = [];
      for (const [cardKey, stillNeeded] of remaining) {
        if (stillNeeded <= 0) continue;
        const options = byCard.get(cardKey);
        if (!options?.length) continue;
        let toFill = Math.min(stillNeeded, options.reduce((sum, option) => sum + option.quantity, 0));
        if (toFill <= 0) continue;
        coverage += 1;
        let cardWiggleQuantity = 0;
        for (const option of options) {
          if (!toFill) break;
          const quantity = Math.min(toFill, option.quantity);
          allocations.push({ cardKey, option, quantity });
          quantityCoverage += quantity;
          if (option.price <= lowestCardPrices.get(cardKey) + wiggleRoom) cardWiggleQuantity += quantity;
          toFill -= quantity;
          merchandise += option.price * quantity;
          shipping = Math.max(shipping, option.shipping);
          shippingKnown = shippingKnown && option.shippingKnown;
          if (option.freeShippingThreshold !== null) {
            freeThreshold = freeThreshold === null ? option.freeShippingThreshold : Math.max(freeThreshold, option.freeShippingThreshold);
          }
        }
        if (cardWiggleQuantity > 0) wiggleCoverage += 1;
        wiggleQuantity += cardWiggleQuantity;
      }
      if (!coverage) continue;
      if (freeThreshold !== null && merchandise > freeThreshold) {
        shipping = 0;
        shippingKnown = true;
      }
      candidates.push({ seller, coverage, quantityCoverage, wiggleCoverage, wiggleQuantity, allocations, estimate: merchandise + shipping, shippingKnown });
    }

    if (!candidates.length) break;
    let chosen = !selected.length && strategy.seedSeller
      ? candidates.find((candidate) => candidate.seller === strategy.seedSeller)
      : null;
    if (!chosen && strategy.favorites) {
      // Favorite sellers go first: the one covering the most cards, then the most copies, then the lowest price.
      chosen = candidates
        .filter((candidate) => favorites.has(normalizeSellerName(candidate.seller)))
        .sort((a, b) => b.coverage - a.coverage || b.quantityCoverage - a.quantityCoverage || a.estimate - b.estimate || a.seller.localeCompare(b.seller))[0] || null;
    }
    if (!chosen) {
      if (strategy.mode === 'price') {
        candidates.sort((a, b) => a.estimate - b.estimate || b.coverage - a.coverage || a.seller.localeCompare(b.seller));
      } else if (strategy.mode === 'quantity') {
        candidates.sort((a, b) => b.quantityCoverage - a.quantityCoverage || b.coverage - a.coverage || a.estimate - b.estimate || a.seller.localeCompare(b.seller));
      } else {
        const maximumCoverage = Math.max(...candidates.map((candidate) => candidate.coverage));
        const topCoverage = candidates.filter((candidate) => candidate.coverage === maximumCoverage);
        topCoverage.sort((a, b) => b.wiggleCoverage - a.wiggleCoverage
          || b.wiggleQuantity - a.wiggleQuantity
          || b.quantityCoverage - a.quantityCoverage
          || a.estimate - b.estimate
          || a.seller.localeCompare(b.seller));
        const rankedCandidates = topCoverage;
        chosen = rankedCandidates[0];
      }
      chosen ||= candidates[0];
    }
    const sellerPackage = {
      seller: chosen.seller,
      sellerUrl: '',
      rating: null,
      sales: null,
      items: [],
      subtotal: 0,
      shipping: 0,
      shippingKnown: true
    };
    let freeThreshold = null;

    for (const allocation of chosen.allocations) {
      const { cardKey, option, quantity } = allocation;
      sellerPackage.items.push({
        ...planItemFromOffer(option, quantity)
      });
      sellerPackage.subtotal += option.price * quantity;
      sellerPackage.shipping = Math.max(sellerPackage.shipping, option.shipping);
      sellerPackage.shippingKnown = sellerPackage.shippingKnown && option.shippingKnown;
      if (option.sellerUrl) sellerPackage.sellerUrl = option.sellerUrl;
      sellerPackage.rating = option.rating;
      sellerPackage.sales = option.sales;
      if (option.freeShippingThreshold !== null) {
        freeThreshold = freeThreshold === null ? option.freeShippingThreshold : Math.max(freeThreshold, option.freeShippingThreshold);
      }
      remaining.set(cardKey, Math.max(0, remaining.get(cardKey) - quantity));
    }
    if (freeThreshold !== null && sellerPackage.subtotal > freeThreshold) {
      sellerPackage.shipping = 0;
      sellerPackage.shippingKnown = true;
    }
    sellerPackage.total = sellerPackage.subtotal + sellerPackage.shipping;
    selected.push(sellerPackage);
    availableSellers.delete(chosen.seller);
  }

  regroupSmallSellerPackages(selected, sellers, lowestCardPrices, wiggleRoom);

  const unfilled = [];
  for (const [key, quantity] of remaining) {
    if (quantity > 0) unfilled.push({ name: needs.get(key).name, quantity });
  }
  const allocated = new Map();
  for (const seller of selected) {
    for (const item of seller.items) {
      const key = normalizeMarketName(item.name);
      allocated.set(key, (allocated.get(key) || 0) + item.quantity);
    }
  }
  const subtotal = selected.reduce((sum, seller) => sum + seller.subtotal, 0);
  const shipping = selected.reduce((sum, seller) => sum + seller.shipping, 0);
  const shippingUnknownCount = selected.filter((seller) => !seller.shippingKnown).length;
  const requestedQuantity = Array.from(needs.values()).reduce((sum, request) => sum + request.remaining, 0);
  const filledQuantity = Array.from(allocated.values()).reduce((sum, quantity) => sum + quantity, 0);

  return {
    sellers: selected,
    unfilled,
    excluded,
    requestedQuantity,
    filledQuantity,
    subtotal,
    shipping,
    shippingUnknownCount,
    total: subtotal + shipping
  };
}

function normalizeSellerName(name) {
  return String(name || '').trim().toLocaleLowerCase();
}

function sellerNameSet(list) {
  return new Set((Array.isArray(list) ? list : []).map(normalizeSellerName).filter(Boolean));
}

function calculateSellerPlans(requests, offers, preferences = {}, maxPlans = 8) {
  const strategies = [{ mode: 'coverage' }, { mode: 'quantity' }, { mode: 'price' }];
  const blacklist = sellerNameSet(preferences.blacklistedSellers);
  const favorites = sellerNameSet(preferences.favoriteSellers);
  const favoriteStrategies = favorites.size
    ? [{ mode: 'coverage', favorites: true }, { mode: 'quantity', favorites: true }, { mode: 'price', favorites: true }]
    : [];
  const needs = new Set(requests.map((request) => normalizeMarketName(request.name)));
  const maxPrice = Number(preferences.cardPrice) === 10 ? Infinity : Number(preferences.cardPrice ?? 10);
  const minimumRating = Number(preferences.rating ?? 90);
  const minimumSales = Number(preferences.sales ?? 0);
  const minimumYears = Number(preferences.years ?? 0);
  const sellerCoverage = new Map();
  for (const offer of offers) {
    const seller = String(offer.seller || '').trim();
    const cardKey = normalizeMarketName(offer.name);
    if (!seller || !needs.has(cardKey) || /^tcgplayer\s+direct$/i.test(seller)
      || blacklist.has(normalizeSellerName(seller))
      || (preferences.onlyFavoriteSellers && !favorites.has(normalizeSellerName(seller)))
      || Number(offer.price) > maxPrice
      || !Number.isFinite(Number(offer.rating)) || Number(offer.rating) < minimumRating
      || !Number.isFinite(Number(offer.sales)) || Number(offer.sales) < minimumSales
      || (minimumYears > 0 && Number.isFinite(Number(offer.years)) && Number(offer.years) < minimumYears)) continue;
    if (!sellerCoverage.has(seller)) sellerCoverage.set(seller, new Set());
    sellerCoverage.get(seller).add(cardKey);
  }
  const seedSellers = Array.from(sellerCoverage)
    .sort((left, right) => right[1].size - left[1].size || left[0].localeCompare(right[0]))
    .slice(0, 20)
    .map(([seller]) => seller);
  for (const seller of seedSellers) {
    strategies.push({ mode: 'coverage', seedSeller: seller });
    strategies.push({ mode: 'quantity', seedSeller: seller });
  }

  const uniquePlans = new Map();
  for (const strategy of [...strategies, ...favoriteStrategies]) {
    const plan = calculateSellerPlan(requests, offers, preferences, strategy);
    const signature = plan.sellers.map((seller) => {
      const items = seller.items
        .map((item) => `${normalizeMarketName(item.name)}:${item.quantity}@${item.unitPrice}`)
        .sort()
        .join(',');
      return `${normalizeMarketName(seller.seller)}[${items}]`;
    }).sort().join('|');
    const favoriteQuantity = plan.sellers
      .filter((seller) => favorites.has(normalizeSellerName(seller.seller)))
      .reduce((sum, seller) => sum + seller.items.reduce((count, item) => count + item.quantity, 0), 0);
    if (!uniquePlans.has(signature)) uniquePlans.set(signature, { ...plan, signature, favoriteQuantity, favoritePlan: Boolean(strategy.favorites) });
  }

  const alternatives = Array.from(uniquePlans.values());
  const unfilledQuantity = (plan) => plan.unfilled.reduce((sum, item) => sum + item.quantity, 0);
  // The cheapest plan ignores favorite sellers so it stays purely price-driven.
  const cheapest = [...alternatives.filter((plan) => !plan.favoritePlan)].sort((left, right) => unfilledQuantity(left) - unfilledQuantity(right)
    || left.total - right.total
    || left.sellers.length - right.sellers.length)[0];
  const mostConsolidated = [...alternatives].sort((left, right) => unfilledQuantity(left) - unfilledQuantity(right)
    || left.sellers.length - right.sellers.length
    || right.favoriteQuantity - left.favoriteQuantity
    || right.filledQuantity - left.filledQuantity
    || left.total - right.total)[0];
  const ordered = [];
  if (cheapest) ordered.push({ ...cheapest, label: 'CHEAPEST PLAN' });
  if (mostConsolidated && mostConsolidated.signature !== cheapest?.signature) {
    ordered.push({ ...mostConsolidated, label: 'MOST CARDS PER SELLER' });
  }
  const remaining = alternatives
    .filter((plan) => plan.signature !== cheapest?.signature && plan.signature !== mostConsolidated?.signature)
    .sort((left, right) => unfilledQuantity(left) - unfilledQuantity(right)
      || right.favoriteQuantity - left.favoriteQuantity
      || left.sellers.length - right.sellers.length
      || left.total - right.total);
  for (const plan of remaining) {
    if (ordered.length >= Math.max(1, maxPlans)) break;
    ordered.push({ ...plan, label: 'ALTERNATIVE PLAN' });
  }
  return ordered;
}

const marketHelpers = { calculateSellerPlan, calculateSellerPlans, normalizeMarketName, normalizeSellerName };
if (typeof module !== 'undefined') module.exports = marketHelpers;
if (typeof window !== 'undefined') window.Market = marketHelpers;
