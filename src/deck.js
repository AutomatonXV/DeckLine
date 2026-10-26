function decodeEntities(text) {
  return text.replace(/&amp;|&quot;|&#39;|&apos;|&lt;|&gt;|&#(?:x([0-9a-f]+)|([0-9]+));/gi, (entity, hex, decimal) => {
    const named = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&lt;': '<', '&gt;': '>' };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(decimal, 10);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function parseYdk(text) {
  const cards = [];
  let section = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '#main') section = 'main';
    else if (line === '#extra') section = 'extra';
    else if (line === '!side') section = 'side';
    else if (section !== 'side' && section && /^\d+$/.test(line)) {
      const id = Number(line);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error(`Invalid card ID: ${line}`);
      cards.push({ id, quantity: 1, section });
    }
  }

  if (!cards.length) throw new Error('No main- or extra-deck cards were found in this YDK file.');
  if (cards.length > 100) throw new Error('This YDK file contains more than 100 cards.');
  return cards;
}

function parseTextDeck(text) {
  const cards = [];
  let section = 'main';

  for (const rawLine of text.split(/\r?\n/)) {
    const line = decodeEntities(rawLine.trim());
    if (!line) continue;
    if (/^extra\s+deck\s*:?\s*$/i.test(line)) {
      section = 'extra';
      continue;
    }
    if (/^side\s+deck\s*:?\s*$/i.test(line)) {
      section = 'side';
      continue;
    }
    if (/^main\s+deck\s*:?\s*$/i.test(line) || /^-+$/.test(line)) {
      section = 'main';
      continue;
    }

    const match = line.match(/^(\d+)\s*x\s+(.+?)\s*$/i);
    if (!match || section === 'side') continue;
    const quantity = Number(match[1]);
    const name = match[2].trim();
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 60 || !name) {
      throw new Error(`Invalid card entry: ${line}`);
    }
    cards.push({ name, quantity, section });
  }

  if (!cards.length) throw new Error('No cards in “quantity x card name” format were found in this text file.');
  if (cards.length > 100) throw new Error('This text file contains more than 100 card entries.');
  return cards;
}

function normalizeName(name) {
  return String(name).trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function cardKey(card) {
  return card.id ? `id:${card.id}` : `name:${normalizeName(card.name)}`;
}

function hasTcgplayerMarketPrice(card) {
  const price = Number(card?.card_prices?.[0]?.tcgplayer_price);
  return Number.isFinite(price) && price > 0;
}

function mergeDuplicateEntries(entries) {
  const merged = [];
  const byCard = new Map();
  for (const entry of entries) {
    const key = entry.card
      ? cardKey(entry.card)
      : entry.id
        ? `id:${entry.id}`
        : entry.name
          ? `name:${normalizeName(entry.name)}`
          : null;
    const existing = key ? byCard.get(key) : null;
    if (!existing) {
      const copy = { ...entry };
      merged.push(copy);
      if (key) byCard.set(key, copy);
      continue;
    }
    existing.quantity += entry.quantity;
    if (entry.section === 'extra') existing.section = 'extra';
    if (entry.status === 'valid') {
      existing.status = 'valid';
      existing.card = entry.card;
      existing.name = entry.name || entry.card?.name || existing.name;
    }
  }
  return merged;
}

function calculateStats(entries) {
  const stats = {
    total: 0,
    monsters: 0,
    spells: 0,
    traps: 0,
    extra: 0,
    main: 0,
    fusion: 0,
    xyz: 0,
    synchro: 0,
    link: 0,
    marketValue: 0,
    unpriced: 0
  };
  const extraTypes = new Set(['fusion', 'xyz', 'synchro', 'link']);

  for (const entry of entries) {
    if (!entry.card || entry.status !== 'valid') continue;
    const card = entry.card;
    const quantity = entry.quantity;
    const type = String(card.type || '').toLowerCase();
    const frame = String(card.frameType || '').toLowerCase();
    stats.total += quantity;
    if (type.includes('monster')) stats.monsters += quantity;
    if (type.includes('spell')) stats.spells += quantity;
    if (type.includes('trap')) stats.traps += quantity;

    if (extraTypes.has(frame)) {
      stats.extra += quantity;
      stats[frame] += quantity;
    } else {
      stats.main += quantity;
    }

    const price = Number(card.card_prices?.[0]?.tcgplayer_price);
    if (Number.isFinite(price) && price > 0) stats.marketValue += price * quantity;
    else stats.unpriced += quantity;
  }
  return stats;
}

function calculateMissing(desired, owned) {
  const remaining = new Map();
  for (const entry of owned) {
    if (!entry.card || entry.status !== 'valid') continue;
    const key = cardKey(entry.card);
    remaining.set(key, (remaining.get(key) || 0) + entry.quantity);
  }

  const missing = new Map();
  for (const entry of desired) {
    if (!entry.card || entry.status !== 'valid') continue;
    const key = cardKey(entry.card);
    const available = remaining.get(key) || 0;
    const used = Math.min(available, entry.quantity);
    remaining.set(key, available - used);
    const quantity = entry.quantity - used;
    if (quantity) {
      const prior = missing.get(key);
      missing.set(key, { card: entry.card, quantity: (prior?.quantity || 0) + quantity });
    }
  }
  return Array.from(missing.values());
}

function calculateOwnedCoverage(desired, owned) {
  const availableByCard = new Map();
  for (const entry of owned) {
    if (!entry.card || entry.status !== 'valid') continue;
    const key = cardKey(entry.card);
    availableByCard.set(key, (availableByCard.get(key) || 0) + entry.quantity);
  }

  return desired.map((entry) => {
    const quantity = entry.quantity;
    if (!entry.card || entry.status !== 'valid') return { covered: 0, remaining: quantity };
    const key = cardKey(entry.card);
    const available = availableByCard.get(key) || 0;
    const covered = Math.min(available, quantity);
    availableByCard.set(key, available - covered);
    return { covered, remaining: quantity - covered };
  });
}

const deckHelpers = { calculateMissing, calculateOwnedCoverage, calculateStats, hasTcgplayerMarketPrice, mergeDuplicateEntries, normalizeName, parseTextDeck, parseYdk };
if (typeof module !== 'undefined') module.exports = deckHelpers;
if (typeof window !== 'undefined') window.Deck = deckHelpers;
