const fs = require('node:fs');
const path = require('node:path');

const IMAGE_ROOT = 'https://images.ygoprodeck.com/images';
const FOLDERS = { s: 'cards_small', l: 'cards' };
// YGOPRODeck allows 20 requests/second and blocks the IP for an hour beyond that; stay well under.
const MAX_CONCURRENT = 5;
const MIN_START_INTERVAL_MS = 110;

class ImageCache {
  constructor(directory, fetchImpl = fetch) {
    this.directory = directory;
    this.fetchImpl = fetchImpl;
    this.pending = new Map();
    this.urgent = [];
    this.background = [];
    this.active = 0;
    this.lastStart = 0;
    this.pumping = false;
    this.missing = new Set();
    fs.mkdirSync(directory, { recursive: true });
  }

  static validKey(size, id) {
    return Object.hasOwn(FOLDERS, size) && Number.isSafeInteger(id) && id > 0;
  }

  filePath(size, id) {
    return path.join(this.directory, `${size}-${id}.jpg`);
  }

  has(size, id) {
    return fs.existsSync(this.filePath(size, id));
  }

  // Resolves to the cached file path, or null when the image does not exist upstream.
  // Newest on-demand requests are served first so the visible screen loads before off-screen cards.
  request(size, id, { background = false } = {}) {
    if (!ImageCache.validKey(size, id)) return Promise.resolve(null);
    const file = this.filePath(size, id);
    if (fs.existsSync(file)) return Promise.resolve(file);
    const key = `${size}-${id}`;
    if (this.missing.has(key)) return Promise.resolve(null);
    if (this.pending.has(key)) return this.pending.get(key).promise;

    const job = { size, id, key, file };
    job.promise = new Promise((resolve) => { job.resolve = resolve; });
    this.pending.set(key, job);
    (background ? this.background : this.urgent).push(job);
    this.pump();
    return job.promise;
  }

  async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.active < MAX_CONCURRENT && (this.urgent.length || this.background.length)) {
        const job = this.urgent.length ? this.urgent.pop() : this.background.shift();
        const wait = this.lastStart + MIN_START_INTERVAL_MS - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        this.lastStart = Date.now();
        this.active += 1;
        this.download(job).finally(() => {
          this.active -= 1;
          this.pending.delete(job.key);
          this.pump();
        });
      }
    } finally {
      this.pumping = false;
    }
  }

  async download(job, attempt = 0) {
    const url = `${IMAGE_ROOT}/${FOLDERS[job.size]}/${job.id}.jpg`;
    try {
      const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(20000) });
      if (response.status === 429 || response.status >= 500) throw new Error(`Image server returned ${response.status}.`);
      if (!response.ok || !/^image\//.test(response.headers.get('content-type') || '')) {
        this.missing.add(job.key);
        job.resolve(null);
        return;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      const temporary = `${job.file}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, bytes);
      fs.renameSync(temporary, job.file);
      job.resolve(job.file);
    } catch (error) {
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1500 * 2 ** attempt));
        return this.download(job, attempt + 1);
      }
      job.resolve(null);
    }
    return undefined;
  }

  // Downloads every small image not already on disk. `shouldStop` is polled between downloads.
  async downloadAll(ids, { onProgress, shouldStop } = {}) {
    const todo = ids.filter((id) => !this.has('s', id));
    const total = ids.length;
    let done = total - todo.length;
    const started = Date.now();
    let completed = 0;
    onProgress?.({ done, total, etaSeconds: null });

    let cursor = 0;
    const worker = async () => {
      while (cursor < todo.length && !shouldStop?.()) {
        const id = todo[cursor];
        cursor += 1;
        await this.request('s', id, { background: true });
        done += 1;
        completed += 1;
        const rate = completed / Math.max(1, (Date.now() - started) / 1000);
        onProgress?.({ done, total, etaSeconds: rate > 0 ? Math.round((total - done) / rate) : null });
      }
    };
    await Promise.all(Array.from({ length: MAX_CONCURRENT }, worker));
    return { done, total, stopped: Boolean(shouldStop?.()) };
  }
}

module.exports = { ImageCache, MAX_CONCURRENT, MIN_START_INTERVAL_MS };
