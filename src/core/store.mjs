// Where a desk keeps its things: one small key-value interface with two homes. MemoryStore is
// for tests; IdbStore keeps everything in the browser's IndexedDB on the desk's own origin.
// Keys for model providers are never kept here (KEY-01); they live in the runtime's own setup.

export class MemoryStore {
  constructor() {
    this.data = new Map();
  }

  async get(ns, key) {
    const v = this.data.get(ns)?.get(key);
    return v === undefined ? undefined : structuredClone(v);
  }

  async put(ns, key, value) {
    if (!this.data.has(ns)) this.data.set(ns, new Map());
    this.data.get(ns).set(key, structuredClone(value));
  }

  async list(ns) {
    const m = this.data.get(ns);
    return m ? [...m.keys()].sort().map((k) => structuredClone(m.get(k))) : [];
  }

  async delete(ns, key) {
    this.data.get(ns)?.delete(key);
  }

  async clear() {
    this.data.clear();
  }

  async dump() {
    const out = {};
    for (const [ns, m] of this.data) out[ns] = Object.fromEntries([...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
    return structuredClone(out);
  }

  async load(dump) {
    this.data.clear();
    for (const [ns, rows] of Object.entries(dump)) for (const [k, v] of Object.entries(rows)) await this.put(ns, k, v);
  }
}

const DB = "handoff-desk";
const OBJECT_STORE = "kv";

export class IdbStore {
  constructor(name = DB) {
    this.name = name;
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(OBJECT_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  async tx(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(OBJECT_STORE, mode);
      const out = fn(t.objectStore(OBJECT_STORE));
      t.oncomplete = () => resolve(out.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  async get(ns, key) {
    return this.tx("readonly", (s) => s.get(`${ns}/${key}`));
  }

  async put(ns, key, value) {
    await this.tx("readwrite", (s) => s.put(structuredClone(value), `${ns}/${key}`));
  }

  async list(ns) {
    return this.tx("readonly", (s) => s.getAll(IDBKeyRange.bound(`${ns}/`, `${ns}/\uffff`)));
  }

  async delete(ns, key) {
    await this.tx("readwrite", (s) => s.delete(`${ns}/${key}`));
  }

  async clear() {
    await this.tx("readwrite", (s) => s.clear());
  }

  async dump() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const out = {};
      const req = db.transaction(OBJECT_STORE, "readonly").objectStore(OBJECT_STORE).openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return resolve(out);
        const [ns, ...rest] = String(cur.key).split("/");
        (out[ns] ??= {})[rest.join("/")] = cur.value;
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async load(dump) {
    await this.clear();
    for (const [ns, rows] of Object.entries(dump)) for (const [k, v] of Object.entries(rows)) await this.put(ns, k, v);
  }
}
