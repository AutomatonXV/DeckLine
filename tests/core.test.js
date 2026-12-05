const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../src/core.js');
const { recordSnapshot, DAY_MS } = require('../src/history.js');

const monster = { id: 1, name: 'Kuriboh', type: 'Effect Monster' };
const fusion = { id: 2, name: 'Fusion Guy', type: 'Fusion Monster', frameType: 'fusion' };
const cards = { 1: monster, 2: fusion };

test('ownership ticks never exceed owned copies', () => {
  const deck = { main: [1, 1, 1], extra: [], side: [] };
  assert.deepEqual(Core.allocateOwnership(deck, { 1: 2 }).main, [true, true, false]);
  assert.deepEqual(Core.allocateOwnership(deck, { 1: 1 }).main, [true, false, false]);
  assert.deepEqual(Core.allocateOwnership(deck, {}).main, [false, false, false]);
});

test('ownership is shared across zones', () => {
  const deck = { main: [1, 1], extra: [], side: [1] };
  const result = Core.allocateOwnership(deck, { 1: 2 });
  assert.deepEqual(result.main, [true, true]);
  assert.deepEqual(result.side, [false]);
});

test('three copy cap and zone rules', () => {
  const deck = { main: [1, 1], extra: [], side: [1] };
  assert.match(Core.addCardBlocker(deck, monster, 'main'), /at most 3/);
  assert.match(Core.addCardBlocker(Core.emptyDeck(), fusion, 'main'), /Extra/);
  assert.match(Core.addCardBlocker(Core.emptyDeck(), monster, 'extra'), /cannot/);
  assert.equal(Core.addCardBlocker(Core.emptyDeck(), monster, 'main'), null);
});

test('cost respects consider inventory', () => {
  const deck = { main: [1, 1, 1], extra: [], side: [] };
  const price = () => 2;
  assert.equal(Core.deckCost(deck, { 1: 1 }, price, true).total, 4);
  assert.equal(Core.deckCost(deck, { 1: 1 }, price, false).total, 6);
  assert.equal(Core.deckCost(deck, { 1: 9 }, price, true).total, 0);
});

test('handStep spreads up to 6 then overlaps within row width', () => {
  assert.equal(Core.handStep(6, 1000, 100, 10), 110);
  const step = Core.handStep(12, 1000, 100, 10);
  assert.ok(step < 110);
  assert.ok(100 + step * 11 <= 6 * 100 + 5 * 10 + 0.001);
});

test('parsers', () => {
  assert.deepEqual(Core.parseYdk('#main\n1\n1\n#extra\n2\n!side\n1\n'), { main: [1, 1], extra: [2], side: [1] });
  const entries = Core.parseTextList('3x Kuriboh\nExtra Deck\n1 Fusion Guy');
  assert.deepEqual(entries, [
    { name: 'Kuriboh', quantity: 3, zone: 'main' },
    { name: 'Fusion Guy', quantity: 1, zone: 'extra' }
  ]);
  assert.throws(() => Core.parseYdk('nothing'));
});

test('import caps copies', () => {
  const byName = (name) => Object.values(cards).find((card) => card.name === name);
  const { deck, problems } = Core.buildDeckFromImport([{ name: 'Kuriboh', quantity: 5, zone: 'main' }], byName, (id) => cards[id]);
  assert.equal(deck.main.length, 3);
  assert.equal(problems.length, 2);
  const inv = Core.buildInventoryFromImport([{ name: 'Kuriboh', quantity: 9 }], byName, (id) => cards[id]);
  assert.equal(inv.counts[1], 9);
});

test('thumbnails prefer extra deck then fall back', () => {
  const getCard = (id) => cards[id];
  assert.deepEqual(Core.defaultThumbnailIds({ main: [1], extra: [2], side: [] }, getCard)[0], 2);
  assert.deepEqual(Core.defaultThumbnailIds(Core.emptyDeck(), getCard), []);
});

test('deck value series and snapshots', () => {
  const history = {};
  assert.equal(recordSnapshot(history, [1], () => 5, 0), true);
  assert.equal(recordSnapshot(history, [1], () => 5, 1000), false);
  assert.equal(recordSnapshot(history, [1], () => 5, DAY_MS), true);
  assert.equal(recordSnapshot(history, [1], () => 6, DAY_MS + 1), true);
  const series = Core.deckValueSeries({ main: [1, 1], extra: [], side: [] }, history.cards);
  assert.equal(series.at(-1).total, 12);
  assert.equal(series[0].total, 10);
});

test('sort modes order cards', () => {
  const list = [
    { name: 'B', type: 'Effect Monster', frameType: 'effect', level: 4, attribute: 'DARK' },
    { name: 'A', type: 'Effect Monster', frameType: 'effect', level: 8, attribute: 'LIGHT' },
    { name: 'X', type: 'XYZ Monster', frameType: 'xyz', level: 4, attribute: 'WATER' },
    { name: 'L', type: 'Link Monster', frameType: 'link', linkval: 2, attribute: 'EARTH' },
    { name: 'S', type: 'Spell Card', frameType: 'spell' },
    { name: 'F', type: 'Fusion Monster', frameType: 'fusion', level: 6, attribute: 'DARK' }
  ];
  const order = (mode) => [...list].sort(Core.compareCards(mode)).map((card) => card.name).join('');
  assert.equal(order('az'), 'ABFLSX');
  assert.equal(order('level').slice(0, 3), 'AFB');
  assert.equal(order('rank')[0], 'X');
  assert.equal(order('link')[0], 'L');
  assert.equal(order('extra').slice(0, 3), 'FXL');
  assert.equal(order('kind').at(-1), 'S');
  assert.equal(order('attribute').at(-1), 'S');
});

test('OCG-only cards are removed from imports with a report', () => {
  const ocgCard = { id: 9, name: 'Ocg Only', type: 'Effect Monster', frameType: 'effect', ocgOnly: true };
  const byName = (name) => (name === 'Ocg Only' ? ocgCard : monster);
  const { deck, ocg } = Core.buildDeckFromImport([{ name: 'Ocg Only', quantity: 2, zone: 'main' }, { name: 'Kuriboh', quantity: 1, zone: 'main' }], byName, () => null);
  assert.deepEqual(deck.main, [1]);
  assert.deepEqual(ocg, ['Ocg Only']);
  const inv = Core.buildInventoryFromImport([{ name: 'Ocg Only', quantity: 3 }], byName, () => null);
  assert.deepEqual(inv.counts, {});
  assert.deepEqual(inv.ocg, ['Ocg Only']);
});

test('seller tenure filter ignores unknown tenure but enforces known tenure', () => {
  const Market = require('../src/market.js');
  const offer = (seller, years) => ({ name: 'Kuriboh', seller, price: 1, quantity: 3, rating: 99, sales: 20000, years, productUrl: 'u' });
  const prefs = { years: 3, rating: 95, sales: 10000, cardPrice: 10, budget: 300, wiggleRoom: 2 };
  const plans = Market.calculateSellerPlans([{ name: 'Kuriboh', quantity: 2 }], [offer('A', undefined), offer('B', 1)], prefs);
  assert.equal(plans[0].sellers.length, 1);
  assert.equal(plans[0].sellers[0].seller, 'A');
});

test('blacklisted sellers are never used and favorites lead non-cheapest plans', () => {
  const Market = require('../src/market.js');
  const offer = (seller, name, price) => ({ name, seller, price, quantity: 3, rating: 99, sales: 20000, productUrl: `u-${name}` });
  const offers = [
    offer('Cheap', 'Kuriboh', 1), offer('Cheap', 'Sangan', 1),
    offer('Fav', 'Kuriboh', 1.5), offer('Fav', 'Sangan', 1.5)
  ];
  const requests = [{ name: 'Kuriboh', quantity: 1 }, { name: 'Sangan', quantity: 1 }];
  const base = { rating: 95, sales: 10000, cardPrice: 10, budget: 300, wiggleRoom: 2 };

  const blocked = Market.calculateSellerPlans(requests, offers, { ...base, blacklistedSellers: ['cheap'] });
  assert.ok(blocked.every((plan) => plan.sellers.every((seller) => seller.seller !== 'Cheap')));

  const plans = Market.calculateSellerPlans(requests, offers, { ...base, favoriteSellers: ['FAV'] });
  assert.equal(plans[0].label, 'CHEAPEST PLAN');
  assert.equal(plans[0].sellers[0].seller, 'Cheap');
  const consolidated = plans.find((plan) => plan.label === 'MOST CARDS PER SELLER');
  assert.equal(consolidated.sellers[0].seller, 'Fav');
});

test('favorite-only setting excludes every non-favorite seller from plans', () => {
  const Market = require('../src/market.js');
  const offer = (seller, price) => ({ name: 'Kuriboh', seller, price, quantity: 3, rating: 99, sales: 20000, productUrl: `u-${seller}` });
  const offers = [offer('Fav', 2), offer('Other', 1)];
  const plans = Market.calculateSellerPlans([{ name: 'Kuriboh', quantity: 2 }], offers, {
    favoriteSellers: ['fAV'], onlyFavoriteSellers: true, rating: 95, sales: 10000, cardPrice: 10
  });

  assert.ok(plans.length > 0);
  assert.ok(plans.every((plan) => plan.sellers.every((seller) => seller.seller === 'Fav')));
  assert.ok(plans.every((plan) => plan.unfilled.length === 0));
});
