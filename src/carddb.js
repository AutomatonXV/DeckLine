const API_ROOT = 'https://db.ygoprodeck.com/api/v7';
const BAN_LEVELS = { Forbidden: 0, Limited: 1, 'Semi-Limited': 2 };

// Skill cards and the "???" tournament placeholder are never usable in a real deck.
function isPlayable(card) {
  return card.type !== 'Skill Card' && card.name !== '???';
}

function slimCard(raw) {
  const info = raw.misc_info?.[0] || {};
  const formats = info.formats || [];
  const price = Number(raw.card_prices?.[0]?.tcgplayer_price);
  const ban = raw.banlist_info?.ban_tcg;
  return {
    id: raw.id,
    name: raw.name,
    type: raw.type,
    frameType: raw.frameType,
    desc: raw.desc,
    race: raw.race,
    attribute: raw.attribute,
    atk: raw.atk,
    def: raw.def,
    level: raw.level,
    scale: raw.scale,
    linkval: raw.linkval,
    ban: ban in BAN_LEVELS ? BAN_LEVELS[ban] : null,
    ocgOnly: !formats.includes('TCG') && !info.tcg_date,
    price: Number.isFinite(price) && price > 0 ? price : null,
    alts: (raw.card_images || []).map((image) => image.id).filter((id) => id !== raw.id)
  };
}

// Builds a single download per card-database version; individual lookups never hit the API.
async function fetchCardDatabase(fetchImpl = fetch) {
  const response = await fetchImpl(`${API_ROOT}/cardinfo.php?misc=yes`, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`The card database request failed (${response.status}).`);
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.data) || payload.data.length < 1000) {
    throw new Error('The card database returned an unexpected response.');
  }
  return payload.data.filter(isPlayable).map(slimCard);
}

async function fetchDatabaseVersion(fetchImpl = fetch) {
  const response = await fetchImpl(`${API_ROOT}/checkDBVer.php`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`The card database version check failed (${response.status}).`);
  const payload = await response.json();
  return String(payload?.[0]?.database_version || '');
}

module.exports = { fetchCardDatabase, fetchDatabaseVersion, isPlayable, slimCard };
