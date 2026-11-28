// tracker.js — GPSによる歩行記録（オフラインでも動作）
// 仕様4.1: 電波の無い山間部でもローカルに記録できる。
// 仕様4.2: 常時通信せず、測位のみ。Wake Lockで画面を維持し誤停止を防ぐ。
const Tracker = (() => {
  let watchId = null;
  let wakeLock = null;
  let startTs = 0;
  let sessionId = null;
  let sessionStatus = "idle"; // "idle" | "tracking" | "paused"
  let pauses = [];        // { pauseTs, resumeTs }
  let skipNextFix = false; // 再開直後の1点は距離加算せず基準点リセットのみに使う
  let points = [];       // {lat,lng,t,acc}
  let distanceM = 0;
  let timer = null;
  let persistTick = 0;
  let lastFixTs = 0;
  let onUpdate = null;   // (distanceM, durationS) => void

  // 歩行には 5〜15 秒に1点あれば足りる。高頻度 GPS は電池を大きく食う。
  const GEO_TRACKING = { enableHighAccuracy: true, maximumAge: 15000, timeout: 25000 };
  const MIN_FIX_INTERVAL_MS = 8000;
  const MAX_ACCURACY_M = 80; // 山間部の GPS は 30m 超が普通。厳しすぎると再開後に点が乗らない
  const MIN_MOVE_M = 5;
  const UI_TICK_MS = 1000;
  const PERSIST_EVERY_TICKS = 10; // IndexedDB は 10 秒に1回

  function haversine(a, b) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const la1 = toRad(a.lat), la2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function pausedMs(now) {
    return pauses.reduce((sum, p) => {
      const end = p.resumeTs != null ? p.resumeTs : now;
      return sum + Math.max(0, end - p.pauseTs);
    }, 0);
  }

  function durationS(now = Date.now()) {
    if (!startTs) return 0;
    return Math.max(0, Math.round((now - startTs - pausedMs(now)) / 1000));
  }

  function persistSession(extra) {
    if (!sessionId) return;
    const patch = {
      distanceM: Math.round(distanceM),
      points: points.slice(),
      pauses: pauses.slice(),
      ...extra,
    };
    DB.updateSession(sessionId, patch);
  }

  async function requestWakeLock() {
    try {
      if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
    } catch (_) { /* 非対応端末は無視 */ }
  }
  function releaseWakeLock() {
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }

  function isActive() { return sessionStatus !== "idle"; }
  function isPaused() { return sessionStatus === "paused"; }

  function onFix(pos) {
    if (sessionStatus !== "tracking") return;
    const now = pos.timestamp || Date.now();
    if (lastFixTs && now - lastFixTs < MIN_FIX_INTERVAL_MS) return;
    const p = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      t: now,
      acc: pos.coords.accuracy,
    };
    if (p.acc != null && p.acc > MAX_ACCURACY_M) return;
    lastFixTs = now;

    if (skipNextFix) {
      points.push(p);
      skipNextFix = false;
      return;
    }
    const prev = points[points.length - 1];
    if (prev) {
      const d = haversine(prev, p);
      if (d >= MIN_MOVE_M) {
        distanceM += d;
        points.push(p);
      }
    } else {
      points.push(p);
    }
  }

  function clearWatch() {
    if (watchId !== null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
  }

  function beginWatch() {
    clearWatch();
    lastFixTs = 0;
    if (!("geolocation" in navigator)) {
      return Promise.reject(new Error("この端末では位置情報が使えません"));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          onFix(pos);
          if (!settled) { settled = true; resolve(); }
        },
        (err) => {
          if (!settled) { settled = true; reject(err); }
        },
        GEO_TRACKING
      );
    });
  }

  function startUpdateTimer() {
    if (timer) clearInterval(timer);
    persistTick = 0;
    if (onUpdate) onUpdate(distanceM, durationS());
    timer = setInterval(() => {
      if (sessionStatus !== "tracking") return;
      if (onUpdate) onUpdate(distanceM, durationS());
      persistTick += 1;
      if (persistTick >= PERSIST_EVERY_TICKS) {
        persistTick = 0;
        persistSession({ status: "active" });
      }
    }, UI_TICK_MS);
  }

  function stopUpdateTimer() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function start(cb) {
    if (!("geolocation" in navigator)) {
      return Promise.reject(new Error("この端末では位置情報が使えません"));
    }
    onUpdate = cb;
    startTs = Date.now();
    sessionId = new Date(startTs).toISOString();
    sessionStatus = "tracking";
    pauses = [];
    points = [];
    distanceM = 0;
    skipNextFix = false;
    lastFixTs = 0;
    persistTick = 0;
    DB.createSession({
      id: sessionId,
      startTs,
      endTs: null,
      status: "active",
      dateKey: dateKey(startTs),
      distanceM: 0,
      steps: null,
      source: "auto",
      pauses: [],
      points: [],
      createdAt: startTs,
      updatedAt: startTs,
    });
    requestWakeLock();
    startUpdateTimer();
    return beginWatch();
  }

  function pause() {
    if (sessionStatus !== "tracking") return;
    clearWatch();
    stopUpdateTimer();
    releaseWakeLock();
    pauses.push({ pauseTs: Date.now(), resumeTs: null });
    sessionStatus = "paused";
    persistSession({ status: "paused" });
    if (onUpdate) onUpdate(distanceM, durationS());
  }

  function resume() {
    if (sessionStatus !== "paused") return Promise.resolve();
    const last = pauses[pauses.length - 1];
    if (last) last.resumeTs = Date.now();
    sessionStatus = "tracking";
    skipNextFix = true;
    persistSession({ status: "active" });
    requestWakeLock();
    startUpdateTimer();
    beginWatch().catch(() => {});
    return Promise.resolve();
  }

  async function stop() {
    clearWatch();
    stopUpdateTimer();
    releaseWakeLock();
    const endTs = Date.now();
    if (sessionStatus === "paused") {
      const last = pauses[pauses.length - 1];
      if (last && last.resumeTs == null) last.resumeTs = endTs;
    }
    const walk = {
      startTs,
      endTs,
      distanceM: Math.round(distanceM),
      durationS: durationS(endTs),
      points: points.slice(),
    };
    if (distanceM >= 1) {
      await DB.addWalk(walk);
      await DB.updateSession(sessionId, {
        endTs,
        distanceM: Math.round(distanceM),
        status: "completed",
        pauses: pauses.slice(),
        points: points.slice(),
      });
    } else {
      await DB.deleteSession(sessionId);
    }
    sessionId = null;
    sessionStatus = "idle";
    pauses = [];
    points = [];
    distanceM = 0;
    startTs = 0;
    onUpdate = null;
    return walk;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && sessionStatus === "tracking") {
      requestWakeLock();
    }
  });

  async function restoreSession(session, cb) {
    if (!session || (session.status !== "active" && session.status !== "paused")) return false;
    const lastUpdate = session.updatedAt || session.startTs;
    if (Date.now() - lastUpdate > 24 * 3600 * 1000) {
      await DB.updateSession(session.id, { status: "completed", endTs: lastUpdate });
      return false;
    }

    onUpdate = cb;
    sessionId = session.id;
    startTs = session.startTs;
    distanceM = session.distanceM || 0;
    pauses = session.pauses || [];
    points = Array.isArray(session.points) ? session.points.slice() : [];
    lastFixTs = 0;
    persistTick = 0;
    // DB は "active"、内部状態は "tracking"
    sessionStatus = session.status === "paused" ? "paused" : "tracking";

    if (onUpdate) onUpdate(distanceM, durationS());

    if (sessionStatus === "tracking") {
      skipNextFix = true;
      requestWakeLock();
      startUpdateTimer();
      beginWatch().catch(() => {});
    }
    return true;
  }

  return { start, stop, pause, resume, isActive, isPaused, restoreSession, requestWakeLock };
})();
