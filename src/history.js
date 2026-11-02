const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_POINTS_PER_CARD = 1500;

// Appends a point when a price changed, or at least once a day so the chart shows an unbroken line.
function recordSnapshot(history, trackedIds, getPrice, now = Date.now()) {
  const cards = history.cards || (history.cards = {});
  let changed = false;
  for (const id of trackedIds) {
    const price = getPrice(id);
    if (!Number.isFinite(price) || price <= 0) continue;
    const points = cards[id] || (cards[id] = []);
    const last = points[points.length - 1];
    if (!last || last[1] !== price || now - last[0] >= DAY_MS) {
      points.push([now, price]);
      if (points.length > MAX_POINTS_PER_CARD) points.splice(0, points.length - MAX_POINTS_PER_CARD);
      changed = true;
    }
  }
  return changed;
}

module.exports = { DAY_MS, MAX_POINTS_PER_CARD, recordSnapshot };
