// db.js — IndexedDB ラッパ（オフライン対応のローカルDB）
// ストア: walks（歩行記録）/ dailySteps（歩数手入力）/ settings（設定）
// すべて Promise を返すシンプルなAPIを提供する。
const DB = (() => {
  const NAME = "walking_app";
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("walks")) {
          db.createObjectStore("walks", { keyPath: "id", autoIncrement: true });
        }
        if (!db.objectStoreNames.contains("dailySteps")) {
          db.createObjectStore("dailySteps", { keyPath: "date" });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  function tx(store, mode) {
    return open().then((db) => db.transaction(store, mode).objectStore(store));
  }
  function done(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  return {
    // --- walks ---
    addWalk(walk) { return tx("walks", "readwrite").then((s) => done(s.add(walk))); },
    allWalks() { return tx("walks", "readonly").then((s) => done(s.getAll())); },

    // --- dailySteps ---
    setSteps(date, steps) {
      return tx("dailySteps", "readwrite").then((s) => done(s.put({ date, steps })));
    },
    getSteps(date) {
      return tx("dailySteps", "readonly").then((s) => done(s.get(date)))
        .then((r) => (r ? r.steps : 0));
    },

    // --- settings ---
    setSetting(key, value) {
      return tx("settings", "readwrite").then((s) => done(s.put({ key, value })));
    },
    getSetting(key, fallback) {
      return tx("settings", "readonly").then((s) => done(s.get(key)))
        .then((r) => (r ? r.value : fallback));
    },
  };
})();
