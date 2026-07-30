export class MemoryStorage {
  constructor(entries = []) {
    this.values = new Map(entries);
    this.onGet = null;
    this.onSet = null;
    this.onRemove = null;
  }

  get length() {
    return this.values.size;
  }

  key(index) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key) {
    const original = this.values.has(key) ? this.values.get(key) : null;
    return this.onGet ? this.onGet(key, original) : original;
  }

  setItem(key, value) {
    const text = String(value);
    if (this.onSet) {
      const handled = this.onSet(key, text, this);
      if (handled === true) {
        return;
      }
    }
    this.values.set(key, text);
  }

  removeItem(key) {
    if (this.onRemove) {
      const handled = this.onRemove(key, this);
      if (handled === true) {
        return;
      }
    }
    this.values.delete(key);
  }
}
