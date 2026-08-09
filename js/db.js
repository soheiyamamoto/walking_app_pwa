// db.js — IndexedDB ラッパ（オフライン対応のローカルDB）
// ストア: walks（歩行記録の詳細ログ）/ sessions（日付境界に依存しないセッション集計）/ settings（設定）
// すべて Promise を返すシンプルなAPIを提供する。

// dateKey() はセッションの「所属日」を決める共通ロジック。tracker.js / dashboard.js からも参照される。
function dateKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const DB = (() => {
  const NAME = "walking_app";
  const VERSION = 2;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        const tx = e.target.transaction;
        if (!db.objectStoreNames.contains("walks")) {
          db.createObjectStore("walks", { keyPath: "id", autoIncrement: true });
        }
        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("sessions")) {
          const store = db.createObjectStore("sessions", { keyPath: "id" });
          store.createIndex("by_dateKey", "dateKey");
        }
        // v1 -> v2: dailySteps（手入力歩数のみ）を sessions へ変換して廃止する
        if (db.objectStoreNames.contains("dailySteps")) {
          const oldStore = tx.objectStore("dailySteps");
          const sessionStore = tx.objectStore("sessions");
          oldStore.getAll().onsuccess = (ev) => {
            ev.target.result.forEach((rec) => {
              const noon = new Date(`${rec.date}T12:00:00`).getTime();
              sessionStore.put({
                id: new Date(noon).toISOString(),
                startTs: noon,
                endTs: noon,
                status: "completed",
                dateKey: rec.date,
                distanceM: 0,
                steps: rec.steps,
                source: "manual",
                createdAt: noon,
                updatedAt: noon,
              });
            });
            try { db.deleteObjectStore("dailySteps"); } catch (_) {}
          };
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

    // --- sessions ---
    createSession(session) {
      return tx("sessions", "readwrite").then((s) => done(s.add(session)));
    },
    updateSession(id, patch) {
      return tx("sessions", "readwrite").then((s) => new Promise((resolve, reject) => {
        const getReq = s.get(id);
        getReq.onsuccess = () => {
          const current = getReq.result;
          if (!current) { resolve(null); return; }
          const updated = { ...current, ...patch, updatedAt: Date.now() };
          const putReq = s.put(updated);
          putReq.onsuccess = () => resolve(updated);
          putReq.onerror = () => reject(putReq.error);
        };
        getReq.onerror = () => reject(getReq.error);
      }));
    },
    deleteSession(id) {
      return open().then((db) => new Promise((resolve, reject) => {
        const transaction = db.transaction(["sessions", "walks"], "readwrite");
        const sStore = transaction.objectStore("sessions");
        const wStore = transaction.objectStore("walks");
        const getReq = sStore.get(id);
        getReq.onsuccess = () => {
          const session = getReq.result;
          sStore.delete(id);
          if (session && session.startTs) {
            const walksReq = wStore.getAll();
            walksReq.onsuccess = () => {
              const match = (walksReq.result || []).find((w) => w.startTs === session.startTs);
              if (match) wStore.delete(match.id);
            };
          }
        };
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => reject(transaction.error);
      }));
    },
    getSessionsByDateKey(key) {
      return tx("sessions", "readonly").then((s) => done(s.index("by_dateKey").getAll(key)));
    },
    getSessionsInRange(fromKey, toKey) {
      return tx("sessions", "readonly").then((s) =>
        done(s.index("by_dateKey").getAll(IDBKeyRange.bound(fromKey, toKey))));
    },
    allSessions() {
      return tx("sessions", "readonly").then((s) => done(s.getAll()));
    },
    // 進行中セッション（tracking中の"active"、一時停止中の"paused"のいずれか）を返す。
    async getActiveSession() {
      const s = await tx("sessions", "readonly");
      const all = await done(s.getAll());
      return all.find((r) => r.status === "active" || r.status === "paused") || null;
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
