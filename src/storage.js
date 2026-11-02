const fs = require('node:fs');
const path = require('node:path');

class JsonStore {
  constructor(file, fallback) {
    this.file = file;
    this.fallback = fallback;
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        try { fs.renameSync(this.file, `${this.file}.corrupt`); } catch (renameError) { /* keep going with defaults */ }
      }
      return typeof this.fallback === 'function' ? this.fallback() : structuredClone(this.fallback);
    }
  }

  write(value) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value), 'utf8');
    fs.renameSync(temporary, this.file);
  }
}

module.exports = { JsonStore };
