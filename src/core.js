const MAX_COPIES = 3;
const ZONE_LIMITS = { main: 60, extra: 15, side: 15 };
const ZONES = ['main', 'extra', 'side'];
const HAND_SPREAD_LIMIT = 6;

function normalizeName(name) {
  return String(name).trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function decodeEntities(text) {
  return text.replace(/&amp;|&quot;|&#39;|&apos;|&lt;|&gt;/gi, (entity) => (
    { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>' }[entity.toLowerCase()]
  ));
}

function isExtraDeckCard(card) {
  return /^(fusion|synchro|xyz|link)/.test(String(card?.frameType || '').toLowerCase());
}

const SORT_MODES = [
  { value: 'az', label: 'A–Z' },
  { value: 'kind', label: 'Monster / Spell / Trap' },
  { value: 'level', label: 'Level' },
  { value: 'rank', label: 'Rank' },
  { value: 'link', label: 'Link Rating' },
  { value: 'extra', label: 'Fusion / Synchro / Xyz / Link' },
  { value: 'attribute', label: 'Attribute' }
];

const frameOf = (card) => String(card?.frameType || '').toLowerCase();
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

function cardKind(card) {
  const type = String(card?.type || '').toLowerCase();
  if (type.includes('spell')) return 1;
  if (type.includes('trap')) return 2;
  return 0;
}

// Cards that do not have the sorted attribute (e.g. spells when sorting by Level) go last.
function sortKey(card, mode) {
  const frame = frameOf(card);
  switch (mode) {
    case 'kind': return [cardKind(card)];
    case 'level': return [frame.startsWith('xyz') || frame.startsWith('link') || !isNumber(card.level) ? 1 : 0, -(card.level || 0)];
    case 'rank': return [frame.startsWith('xyz') && isNumber(card.level) ? 0 : 1, -(card.level || 0)];
    case 'link': return [frame.startsWith('link') && isNumber(card.linkval) ? 0 : 1, -(card.linkval || 0)];
    case 'extra': {
      const index = ['fusion', 'synchro', 'xyz', 'link'].findIndex((prefix) => frame.startsWith(prefix));
      return [index < 0 ? 4 : index];
    }
    case 'attribute': return [card.attribute ? 0 : 1, String(card.attribute || '')];
    default: return [];
  }
}

function compareCards(mode) {
  return (left, right) => {
    const a = sortKey(left, mode);
    const b = sortKey(right, mode);
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] === b[index]) continue;
      return typeof a[index] === 'string' ? a[index].localeCompare(b[index]) : a[index] - b[index];
    }
    return String(left.name).localeCompare(String(right.name));
  };
}

function emptyDeck() {
  return { main: [], extra: [], side: [] };
}

function countCopies(deck, id) {
  let total = 0;
  for (const zone of ZONES) total += deck[zone].filter((value) => value === id).length;
  return total;
}

// Returns null when the card may be added, otherwise a human-readable reason.
function addCardBlocker(deck, card, zone) {
  if (!card) return 'Unknown card.';
  if (!ZONES.includes(zone)) return 'Unknown deck zone.';
  if (countCopies(deck, card.id) >= MAX_COPIES) return `A deck can hold at most ${MAX_COPIES} copies of ${card.name}.`;
  if (deck[zone].length >= ZONE_LIMITS[zone]) return `The ${zone} deck is full (${ZONE_LIMITS[zone]} cards).`;
  if (zone === 'main' && isExtraDeckCard(card)) return `${card.name} belongs in the Extra Deck.`;
  if (zone === 'extra' && !isExtraDeckCard(card)) return `${card.name} cannot go in the Extra Deck.`;
  return null;
}

function defaultZone(card) {
  return isExtraDeckCard(card) ? 'extra' : 'main';
}

// Copies of a card are owned in order: main, then extra, then side, so a deck with
// 3 copies and 2 owned shows 2 ticks regardless of how the copies are split across zones.
function allocateOwnership(deck, inventory) {
  const remaining = new Map();
  const result = {};
  for (const zone of ZONES) {
    result[zone] = deck[zone].map((id) => {
      const available = remaining.has(id) ? remaining.get(id) : Number(inventory[id]) || 0;
      if (available > 0) {
        remaining.set(id, available - 1);
        return true;
      }
      remaining.set(id, 0);
      return false;
    });
  }
  return result;
}

function deckCost(deck, inventory, getPrice, considerInventory = true) {
  const quantities = new Map();
  for (const zone of ZONES) {
    for (const id of deck[zone]) quantities.set(id, (quantities.get(id) || 0) + 1);
  }

  const lines = [];
  let total = 0;
  let unpriced = 0;
  for (const [id, quantity] of quantities) {
    const owned = considerInventory ? Math.min(quantity, Number(inventory[id]) || 0) : 0;
    const toBuy = quantity - owned;
    const unit = getPrice(id);
    const priced = Number.isFinite(unit) && unit > 0;
    const subtotal = priced ? unit * toBuy : 0;
    total += subtotal;
    if (!priced && toBuy > 0) unpriced += toBuy;
    lines.push({ id, quantity, owned, toBuy, unit: priced ? unit : null, subtotal });
  }

  let mostCostly = null;
  for (const line of lines) {
    if (line.subtotal <= 0) continue;
    if (!mostCostly || line.subtotal > mostCostly.subtotal || (line.subtotal === mostCostly.subtotal && line.unit > mostCostly.unit)) {
      mostCostly = line;
    }
  }
  return { total, lines, unpriced, mostCostly };
}

function missingCards(deck, inventory) {
  return deckCost(deck, inventory, () => 0, true).lines
    .filter((line) => line.toBuy > 0)
    .map((line) => ({ id: line.id, quantity: line.toBuy }));
}

function shuffled(values, random = Math.random) {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

// Horizontal distance between neighbouring drawn cards. Up to six cards sit side by side;
// beyond that they overlap just enough to fit inside the same row width.
function handStep(count, containerWidth, cardWidth, gap) {
  const natural = cardWidth + gap;
  if (count <= HAND_SPREAD_LIMIT) return natural;
  const rowWidth = HAND_SPREAD_LIMIT * cardWidth + (HAND_SPREAD_LIMIT - 1) * gap;
  const available = Math.min(containerWidth, rowWidth);
  return Math.max(1, Math.min(natural, (available - cardWidth) / (count - 1)));
}

function defaultThumbnailIds(deck, getCard) {
  const picked = [];
  for (const zone of ['extra', 'main', 'side']) {
    for (const id of deck[zone]) {
      if (picked.length >= 3) return picked;
      if (getCard(id) && !picked.includes(id)) picked.push(id);
    }
  }
  if (picked.length < 3) {
    for (const zone of ['extra', 'main', 'side']) {
      for (const id of deck[zone]) {
        if (picked.length >= 3) return picked;
        if (getCard(id)) picked.push(id);
      }
    }
  }
  return picked;
}

function thumbnailIds(deckRecord, getCard) {
  const chosen = (deckRecord.thumbIds || []).filter((id) => getCard(id)).slice(0, 3);
  return chosen.length ? chosen : defaultThumbnailIds(deckRecord, getCard);
}

function parseYdk(text) {
  const deck = emptyDeck();
  let zone = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '#main') zone = 'main';
    else if (line === '#extra') zone = 'extra';
    else if (line === '!side') zone = 'side';
    else if (zone && /^\d+$/.test(line)) {
      const id = Number(line);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error(`Invalid card ID: ${line}`);
      deck[zone].push(id);
    }
  }
  if (deck.main.length + deck.extra.length + deck.side.length === 0) {
    throw new Error('No cards were found in this YDK file.');
  }
  if (deck.main.length + deck.extra.length + deck.side.length > 300) {
    throw new Error('This YDK file contains too many cards.');
  }
  return deck;
}

function parseTextList(text) {
  const entries = [];
  let zone = 'main';
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = decodeEntities(rawLine.trim());
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (/^extra(\s+deck)?\s*:?\s*$/i.test(line)) { zone = 'extra'; continue; }
    if (/^side(\s+deck)?\s*:?\s*$/i.test(line)) { zone = 'side'; continue; }
    if (/^main(\s+deck)?\s*:?\s*$/i.test(line) || /^-+$/.test(line)) { zone = 'main'; continue; }

    const match = line.match(/^(\d+)\s*x?\s+(.+?)\s*$/i);
    if (!match) continue;
    const quantity = Number(match[1]);
    const name = match[2].trim();
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999 || !name) {
      throw new Error(`Invalid card entry: ${line}`);
    }
    entries.push({ name, quantity, zone });
  }
  if (!entries.length) throw new Error('No cards in “quantity x card name” format were found.');
  if (entries.length > 500) throw new Error('This list contains too many card entries.');
  return entries;
}

// Converts a parsed file into a deck, respecting copy limits. Returns skipped explanations.
function buildDeckFromImport(parsed, resolveName, resolveId) {
  const deck = emptyDeck();
  const problems = [];
  const ocg = [];
  const place = (card, zone) => {
    if (card.ocgOnly) {
      if (!ocg.includes(card.name)) ocg.push(card.name);
      return;
    }
    const target = isExtraDeckCard(card) && zone === 'main' ? 'extra' : zone;
    const blocker = addCardBlocker(deck, card, target);
    if (blocker) problems.push(blocker);
    else deck[target].push(card.id);
  };

  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const card = resolveName(entry.name);
      if (!card) {
        problems.push(`Unknown card: ${entry.name}`);
        continue;
      }
      for (let copy = 0; copy < entry.quantity; copy += 1) place(card, entry.zone);
    }
  } else {
    for (const zone of ZONES) {
      for (const id of parsed[zone]) {
        const card = resolveId(id);
        if (!card) problems.push(`Unknown card ID: ${id}`);
        else place(card, zone);
      }
    }
  }
  return { deck, problems, ocg };
}

function buildInventoryFromImport(parsed, resolveName, resolveId) {
  const counts = {};
  const problems = [];
  const ocg = [];
  const add = (card, quantity) => {
    if (card.ocgOnly) {
      if (!ocg.includes(card.name)) ocg.push(card.name);
      return;
    }
    counts[card.id] = (counts[card.id] || 0) + quantity;
  };
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      const card = resolveName(entry.name);
      if (!card) problems.push(`Unknown card: ${entry.name}`);
      else add(card, entry.quantity);
    }
  } else {
    for (const zone of ZONES) {
      for (const id of parsed[zone]) {
        const card = resolveId(id);
        if (!card) problems.push(`Unknown card ID: ${id}`);
        else add(card, 1);
      }
    }
  }
  return { counts, problems, ocg };
}

function priceAtTime(points, time) {
  if (!Array.isArray(points) || !points.length) return null;
  let value = points[0][1];
  for (const [pointTime, price] of points) {
    if (pointTime > time) break;
    value = price;
  }
  return value;
}

// Sums each deck copy's last known price at every moment any of those cards' prices were recorded.
function deckValueSeries(deck, history) {
  const quantities = new Map();
  for (const zone of ZONES) {
    for (const id of deck[zone]) quantities.set(id, (quantities.get(id) || 0) + 1);
  }
  const times = new Set();
  for (const id of quantities.keys()) {
    for (const [time] of history[id] || []) times.add(time);
  }
  return Array.from(times).sort((left, right) => left - right).map((time) => {
    let total = 0;
    for (const [id, quantity] of quantities) {
      const price = priceAtTime(history[id], time);
      if (Number.isFinite(price)) total += price * quantity;
    }
    return { time, total };
  });
}

const coreHelpers = {
  HAND_SPREAD_LIMIT,
  SORT_MODES,
  compareCards,
  MAX_COPIES,
  ZONES,
  ZONE_LIMITS,
  addCardBlocker,
  allocateOwnership,
  buildDeckFromImport,
  buildInventoryFromImport,
  countCopies,
  deckCost,
  deckValueSeries,
  defaultThumbnailIds,
  defaultZone,
  emptyDeck,
  handStep,
  isExtraDeckCard,
  missingCards,
  normalizeName,
  parseTextList,
  parseYdk,
  priceAtTime,
  shuffled,
  thumbnailIds
};
if (typeof module !== 'undefined') module.exports = coreHelpers;
if (typeof window !== 'undefined') window.Core = coreHelpers;
