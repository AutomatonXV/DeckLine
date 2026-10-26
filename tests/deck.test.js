const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateMissing, calculateOwnedCoverage, calculateStats, hasTcgplayerMarketPrice, mergeDuplicateEntries, normalizeName, parseTextDeck, parseYdk } = require('../src/deck');
const { calculateSellerPlan, calculateSellerPlans } = require('../src/market');

test('parses YDK main and extra cards and ignores side deck', () => {
  const cards = parseYdk('#main\n123\n123\n#extra\n456\n!side\n789\n');
  assert.deepEqual(cards, [
    { id: 123, quantity: 1, section: 'main' },
    { id: 123, quantity: 1, section: 'main' },
    { id: 456, quantity: 1, section: 'extra' }
  ]);
});

test('parses the provided text-list format with deck sections and HTML entities', () => {
  const cards = parseTextDeck('Main Deck:\n3x Ash Blossom &amp; Joyous Spring\n---------\nExtra Deck:\n1x Sky Striker Ace - Kagari\n---------\nSide Deck:\n1x Dark Magician\n');
  assert.deepEqual(cards, [
    { name: 'Ash Blossom & Joyous Spring', quantity: 3, section: 'main' },
    { name: 'Sky Striker Ace - Kagari', quantity: 1, section: 'extra' }
  ]);
});

test('merges repeated text-list names and repeated YDK card IDs', () => {
  assert.deepEqual(mergeDuplicateEntries(parseTextDeck('3x Sky Striker Ace - Raye\n3x  sky striker ace - raye  ')), [
    { name: 'Sky Striker Ace - Raye', quantity: 6, section: 'main' }
  ]);
  assert.deepEqual(mergeDuplicateEntries(parseYdk('#main\n123\n123\n#extra\n456\n')), [
    { id: 123, quantity: 2, section: 'main' },
    { id: 456, quantity: 1, section: 'extra' }
  ]);
});

test('merges manually added entries by resolved card identity', () => {
  const card = { id: 123, name: 'Sky Striker Ace - Raye' };
  assert.deepEqual(mergeDuplicateEntries([
    { uid: 1, name: card.name, quantity: 3, status: 'valid', card },
    { uid: 2, name: card.name, quantity: 1, status: 'valid', card }
  ]), [
    { uid: 1, name: card.name, quantity: 4, status: 'valid', card }
  ]);
});

test('rejects empty or invalid deck files', () => {
  assert.throws(() => parseYdk('#main\n'));
  assert.throws(() => parseTextDeck('not a deck list'));
  assert.throws(() => parseTextDeck('61x Dark Magician'));
});

test('subtracts owned copies by card identity and combines missing entries', () => {
  const desired = [
    { quantity: 3, status: 'valid', card: { id: 1, name: 'A' } },
    { quantity: 2, status: 'valid', card: { id: 2, name: 'B' } },
    { quantity: 1, status: 'valid', card: { id: 1, name: 'A' } }
  ];
  const owned = [{ quantity: 2, status: 'valid', card: { id: 1, name: 'A' } }];
  assert.deepEqual(calculateMissing(desired, owned), [
    { card: { id: 1, name: 'A' }, quantity: 2 },
    { card: { id: 2, name: 'B' }, quantity: 2 }
  ]);
});

test('breaks desired quantities into owned and remaining copies across duplicate rows', () => {
  const desired = [
    { quantity: 2, status: 'valid', card: { id: 1, name: 'A' } },
    { quantity: 2, status: 'valid', card: { id: 1, name: 'A' } },
    { quantity: 3, status: 'valid', card: { id: 2, name: 'B' } }
  ];
  const owned = [
    { quantity: 3, status: 'valid', card: { id: 1, name: 'A' } },
    { quantity: 3, status: 'valid', card: { id: 2, name: 'B' } }
  ];
  assert.deepEqual(calculateOwnedCoverage(desired, owned), [
    { covered: 2, remaining: 0 },
    { covered: 1, remaining: 1 },
    { covered: 3, remaining: 0 }
  ]);
});

test('estimates market value using only copies still missing from the collection', () => {
  const card = { id: 1, name: 'A', type: 'Effect Monster', frameType: 'effect', card_prices: [{ tcgplayer_price: '2.50' }] };
  const desired = [{ quantity: 3, status: 'valid', card }];
  const owned = [{ quantity: 1, status: 'valid', card }];
  const missing = calculateMissing(desired, owned).map((entry) => ({ ...entry, status: 'valid' }));
  assert.equal(calculateStats(missing).marketValue, 5);
});

test('counts card categories, extra-deck types, and quantity-weighted prices', () => {
  const entries = [
    { status: 'valid', quantity: 3, card: { type: 'Effect Monster', frameType: 'effect', card_prices: [{ tcgplayer_price: '0.50' }] } },
    { status: 'valid', quantity: 1, card: { type: 'Link Monster', frameType: 'link', card_prices: [{ tcgplayer_price: '2.00' }] } },
    { status: 'valid', quantity: 2, card: { type: 'Spell Card', frameType: 'spell', card_prices: [{ tcgplayer_price: '0.25' }] } },
    { status: 'valid', quantity: 1, card: { type: 'Trap Card', frameType: 'trap', card_prices: [] } }
  ];
  assert.deepEqual(calculateStats(entries), {
    total: 7, monsters: 4, spells: 2, traps: 1, extra: 1, main: 6,
    fusion: 0, xyz: 0, synchro: 0, link: 1, marketValue: 4, unpriced: 1
  });
});

test('normalizes whitespace and casing for card-name matching', () => {
  assert.equal(normalizeName('  Dark   Magician '), 'dark magician');
});

test('recognizes cards without a positive TCGplayer market price', () => {
  assert.equal(hasTcgplayerMarketPrice({ card_prices: [{ tcgplayer_price: '0.15' }] }), true);
  assert.equal(hasTcgplayerMarketPrice({ card_prices: [{ tcgplayer_price: '0' }] }), false);
  assert.equal(hasTcgplayerMarketPrice({ card_prices: [] }), false);
});

test('prefers one seller covering more card names before cheaper split sellers', () => {
  const requests = [
    { name: 'Kuriboh', quantity: 2 },
    { name: 'Dark Magician', quantity: 1 },
    { name: 'Monster Reborn', quantity: 1 }
  ];
  const offers = [
    { name: 'Kuriboh', seller: 'Wide Seller', price: 0.3, quantity: 2, shipping: 1.49, rating: 99, sales: 5000 },
    { name: 'Dark Magician', seller: 'Wide Seller', price: 0.4, quantity: 1, shipping: 1.49, rating: 99, sales: 5000 },
    { name: 'Monster Reborn', seller: 'Wide Seller', price: 0.5, quantity: 1, shipping: 1.49, rating: 99, sales: 5000 },
    { name: 'Kuriboh', seller: 'Cheap Seller', price: 0.01, quantity: 2, rating: 99, sales: 5000 },
    { name: 'Dark Magician', seller: 'Cheap Seller', price: 0.01, quantity: 1, rating: 99, sales: 5000 }
  ];

  const plan = calculateSellerPlan(requests, offers, { cardPrice: 10, rating: 95, sales: 1000 });
  assert.equal(plan.sellers.length, 1);
  assert.equal(plan.sellers[0].seller, 'Wide Seller');
  assert.equal(plan.filledQuantity, 4);
  assert.equal(plan.total, 2.99);
});

test('uses wiggle room to keep more copies of the same card with one seller', () => {
  const requests = [{ name: 'Sky Striker Ace - Raye', quantity: 3 }];
  const offers = [
    { name: 'Sky Striker Ace - Raye', seller: 'TCGU LLC', price: 0.15, quantity: 3, shipping: 0, rating: 99, sales: 50000 },
    { name: 'Sky Striker Ace - Raye', seller: 'Big City Cards', price: 0.05, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'Sky Striker Ace - Raye', seller: 'Mazing Media', price: 0.1, quantity: 2, shipping: 0, rating: 99, sales: 50000 }
  ];

  const plan = calculateSellerPlan(requests, offers, { cardPrice: 10, rating: 95, sales: 1000, wiggleRoom: 2 });
  assert.equal(plan.sellers.length, 1);
  assert.equal(plan.sellers[0].seller, 'TCGU LLC');
  assert.equal(plan.sellers[0].items[0].quantity, 3);
});

test('keeps a slightly more expensive card with the seller covering the rest of the deck', () => {
  const requests = ['A', 'B', 'C', 'D', 'E', 'Ghost Belle & Haunted Mansion']
    .map((name) => ({ name, quantity: 1 }));
  const offers = ['A', 'B', 'C', 'D', 'E'].map((name) => ({
    name, seller: 'TCGU LLC', price: 0.5, quantity: 1, shipping: 0, rating: 99, sales: 50000
  }));
  offers.push(
    { name: 'Ghost Belle & Haunted Mansion', seller: 'TCGU LLC', price: 1.09, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'Ghost Belle & Haunted Mansion', seller: 'Top Deck TCG', price: 0.99, quantity: 1, shipping: 0, rating: 99, sales: 50000 }
  );

  const plan = calculateSellerPlan(requests, offers, { cardPrice: 10, rating: 95, sales: 1000, wiggleRoom: 2 });
  assert.equal(plan.sellers.length, 1);
  assert.equal(plan.sellers[0].seller, 'TCGU LLC');
  assert.equal(plan.sellers[0].items.find((item) => item.name === 'Ghost Belle & Haunted Mansion').unitPrice, 1.09);
});

test('regroups a small seller card into an existing larger seller package within wiggle room', () => {
  const names = ['A', 'B', 'C', 'D', 'E'];
  const requests = [...names, 'Droll & Lock Bird'].map((name) => ({ name, quantity: 1 }));
  const offers = names.map((name) => ({
    name, seller: 'TCGU LLC', price: 0.5, quantity: 1, shipping: 0, rating: 99, sales: 50000
  }));
  offers.push(
    { name: 'Droll & Lock Bird', seller: 'KoreanYugioh', price: 0.99, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'Droll & Lock Bird', seller: 'TCGU LLC', price: 1.09, quantity: 1, shipping: 0, rating: 99, sales: 50000 }
  );

  const plan = calculateSellerPlan(
    requests,
    offers,
    { cardPrice: 10, rating: 95, sales: 1000, wiggleRoom: 2 },
    { seedSeller: 'KoreanYugioh' }
  );
  assert.equal(plan.sellers.length, 1);
  assert.equal(plan.sellers[0].seller, 'TCGU LLC');
  assert.equal(plan.sellers[0].items.find((item) => item.name === 'Droll & Lock Bird').unitPrice, 1.09);
  assert.equal(plan.total, 3.59);
});

test('shows cheapest plan first and maximum consolidation second', () => {
  const requests = [{ name: 'A', quantity: 1 }, { name: 'B', quantity: 1 }];
  const offers = [
    { name: 'A', seller: 'Full Store', price: 4, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'B', seller: 'Full Store', price: 4, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'A', seller: 'Cheap A', price: 0.25, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'B', seller: 'Cheap B', price: 0.25, quantity: 1, shipping: 0, rating: 99, sales: 50000 }
  ];

  const plans = calculateSellerPlans(requests, offers, { cardPrice: 10, rating: 95, sales: 1000, wiggleRoom: 2 });
  assert.ok(plans.length >= 2);
  assert.equal(plans[0].label, 'CHEAPEST PLAN');
  assert.equal(plans[0].sellers.length, 2);
  assert.ok(plans[1].label.includes('MOST CARDS PER SELLER'));
  assert.equal(plans[1].sellers.length, 1);
  assert.equal(plans[1].sellers[0].seller, 'Full Store');
  assert.ok(plans[0].total < plans[1].total);
});

test('does not use a seller outside the configured wiggle room to consolidate stock', () => {
  const requests = [{ name: 'Sky Striker Ace - Raye', quantity: 3 }];
  const offers = [
    { name: 'Sky Striker Ace - Raye', seller: 'TCGU LLC', price: 2.5, quantity: 3, shipping: 0, rating: 99, sales: 50000 },
    { name: 'Sky Striker Ace - Raye', seller: 'Big City Cards', price: 0.15, quantity: 1, shipping: 0, rating: 99, sales: 50000 },
    { name: 'Sky Striker Ace - Raye', seller: 'Mazing Media', price: 0.15, quantity: 2, shipping: 0, rating: 99, sales: 50000 }
  ];

  const plan = calculateSellerPlan(requests, offers, { cardPrice: 10, rating: 95, sales: 1000, wiggleRoom: 2 });
  assert.deepEqual(plan.sellers.map((seller) => seller.seller).sort(), ['Big City Cards', 'Mazing Media']);
});

test('applies price, positive-rating, sales, tenure, and Direct-seller filters', () => {
  const requests = [{ name: 'Kuriboh', quantity: 1 }];
  const offers = [
    { name: 'Kuriboh', seller: 'TCGplayer Direct', price: 0.01, quantity: 1, rating: 100, sales: 50000 },
    { name: 'Kuriboh', seller: 'Too Expensive', price: 3, quantity: 1, rating: 100, sales: 50000, years: 10 },
    { name: 'Kuriboh', seller: 'Low Rating', price: 0.5, quantity: 1, rating: 90, sales: 50000, years: 10 },
    { name: 'Kuriboh', seller: 'Few Sales', price: 0.5, quantity: 1, rating: 100, sales: 999, years: 10 },
    { name: 'Kuriboh', seller: 'Unknown Tenure', price: 0.5, quantity: 1, rating: 100, sales: 50000 }
  ];

  const plan = calculateSellerPlan(requests, offers, { cardPrice: 1, rating: 95, sales: 1000, years: 1 });
  assert.equal(plan.sellers.length, 0);
  assert.equal(plan.excluded.direct, 1);
  assert.equal(plan.excluded.price, 1);
  assert.equal(plan.excluded.rating, 1);
  assert.equal(plan.excluded.sales, 1);
  assert.equal(plan.excluded.tenure, 1);
  assert.deepEqual(plan.unfilled, [{ name: 'Kuriboh', quantity: 1 }]);
});

test('estimates shipping once per seller and honors the public free-shipping threshold', () => {
  const requests = [{ name: 'A', quantity: 1 }, { name: 'B', quantity: 1 }];
  const offers = [
    { name: 'A', seller: 'One Store', price: 2.51, quantity: 1, shipping: 1.49, freeShippingThreshold: 5, rating: 100, sales: 2000 },
    { name: 'B', seller: 'One Store', price: 2.51, quantity: 1, shipping: 1.49, freeShippingThreshold: 5, rating: 100, sales: 2000 }
  ];

  const plan = calculateSellerPlan(requests, offers, { cardPrice: 10, rating: 90, sales: 1000 });
  assert.equal(plan.sellers.length, 1);
  assert.equal(plan.sellers[0].shipping, 0);
  assert.equal(plan.total, 5.02);
  assert.equal(plan.unfilled.length, 0);
});

test('does not apply an "over" free-shipping threshold when the subtotal only equals it', () => {
  const requests = [{ name: 'A', quantity: 1 }, { name: 'B', quantity: 1 }];
  const offers = [
    { name: 'A', seller: 'One Store', price: 2.5, quantity: 1, shipping: 1.49, freeShippingThreshold: 5, rating: 100, sales: 2000 },
    { name: 'B', seller: 'One Store', price: 2.5, quantity: 1, shipping: 1.49, freeShippingThreshold: 5, rating: 100, sales: 2000 }
  ];
  const plan = calculateSellerPlan(requests, offers, { cardPrice: 10, rating: 90, sales: 1000 });
  assert.equal(plan.sellers[0].shipping, 1.49);
  assert.equal(plan.total, 6.49);
});

test('marks listing totals incomplete when a public page omits shipping details', () => {
  const plan = calculateSellerPlan(
    [{ name: 'Kuriboh', quantity: 1 }],
    [{ name: 'Kuriboh', seller: 'No Shipping Data', price: 0.25, quantity: 1, rating: 100, sales: 2000 }],
    { cardPrice: 10, rating: 90, sales: 1000 }
  );
  assert.equal(plan.sellers[0].shippingKnown, false);
  assert.equal(plan.shippingUnknownCount, 1);
  assert.equal(plan.total, 0.25);
});
