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
  let onUpdate = null;   // (distanceM, durationS) => void

  // 2点間の距離(m)。Haversine。
  function haversine(a, b) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const la1 = toRad(a.lat), la2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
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

  // GPS監視の開始（start()・resume()共通）。初回fixでresolveするPromiseを返す。
  function beginWatch() {
    return new Promise((resolve, reject) => {
      let started = false;
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const p = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            t: pos.timestamp,
            acc: pos.coords.accuracy,
          };
          // ノイズ除去: 精度が悪い点は捨てる
          if (p.acc != null && p.acc > 30) { if (!started) { started = true; resolve(); } return; }
          if (skipNextFix) {
            // 再開直後の1点は基準点として置くだけで距離加算しない（GPS再取得の誤差対策）
            points.push(p);
            skipNextFix = false;
          } else {
            const prev = points[points.length - 1];
            if (prev) {
              const d = haversine(prev, p);
              if (d >= 3) { distanceM += d; points.push(p); } // 3m未満は静止とみなす
            } else {
              points.push(p);
            }
          }
          if (!started) { started = true; resolve(); }
        },
        (err) => { if (!started) reject(err); },
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
      );
    });
  }

  function startUpdateTimer() {
    timer = setInterval(() => {
      if (onUpdate) onUpdate(distanceM, Math.round((Date.now() - startTs) / 1000));
      DB.updateSession(sessionId, { distanceM: Math.round(distanceM), points: points.slice() });
    }, 1000);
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
    // 開始と同時に "active" セッションとして即保存する。日付が変わっても同じ id を
    // 更新し続けるため、深夜0時をまたいでも記録が消えたように見えなくなる。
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
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    if (timer) { clearInterval(timer); timer = null; }
    releaseWakeLock();
    pauses.push({ pauseTs: Date.now(), resumeTs: null });
    sessionStatus = "paused";
    DB.updateSession(sessionId, { status: "paused", pauses: pauses.slice(), distanceM: Math.round(distanceM), points: points.slice() });
  }

  function resume() {
    if (sessionStatus !== "paused") return Promise.resolve();
    const last = pauses[pauses.length - 1];
    if (last) last.resumeTs = Date.now();
    sessionStatus = "tracking";
    skipNextFix = true;
    DB.updateSession(sessionId, { status: "active", pauses: pauses.slice(), distanceM: Math.round(distanceM), points: points.slice() });
    requestWakeLock();
    startUpdateTimer();
    return beginWatch();
  }

  async function stop() {
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    if (timer) { clearInterval(timer); timer = null; }
    releaseWakeLock();
    const endTs = Date.now();
    if (sessionStatus === "paused") {
      const last = pauses[pauses.length - 1];
      if (last && last.resumeTs == null) last.resumeTs = endTs;
    }
    const durationS = Math.round((endTs - startTs) / 1000);
    const walk = { startTs, endTs, distanceM: Math.round(distanceM), durationS, points: points.slice() };
    if (distanceM >= 1) {
      await DB.addWalk(walk); // ほぼ動いていない記録は保存しない
      await DB.updateSession(sessionId, {
        endTs, distanceM: Math.round(distanceM), status: "completed", pauses: pauses.slice(), points: points.slice(),
      });
    } else {
      await DB.deleteSession(sessionId);
    }
    sessionId = null;
    sessionStatus = "idle";
    pauses = [];
    points = [];
    return walk;
  }

  // アプリ復帰（タブフォーカス等）時に Wake Lock を自動再取得
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && sessionStatus === "tracking") {
      requestWakeLock();
    }
  });

  async function restoreSession(session, cb) {
    if (!session || (session.status !== "active" && session.status !== "paused")) return false;
    // 24時間以上更新がない放置セッションは自動完了とする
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
    sessionStatus = session.status;
    points = Array.isArray(session.points) ? session.points.slice() : [];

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
