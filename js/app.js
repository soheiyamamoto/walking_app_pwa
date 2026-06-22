// app.js — 起動・タブ切替・オンライン監視・歩行ボタン・初回ヘルプ・SW登録
(() => {
  // ---- タブ切替 ----
  const panels = { dashboard: document.getElementById("tab-dashboard"), gourmet: document.getElementById("tab-gourmet") };
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
      Object.entries(panels).forEach(([k, el]) => { el.hidden = k !== tab; });
      window.scrollTo(0, 0);
    });
  });

  // ---- 歩行記録ボタン ----
  const toggle = document.getElementById("trackToggle");
  const live = document.getElementById("trackLive");
  const distEl = document.getElementById("trackDistance");
  const timeEl = document.getElementById("trackTime");
  const statusEl = document.getElementById("trackStatus");

  function fmtTime(s) {
    const m = Math.floor(s / 60), ss = s % 60;
    return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }

  toggle.addEventListener("click", async () => {
    if (!Tracker.isActive()) {
      statusEl.textContent = "現在地を取得しています…";
      try {
        await Tracker.start((m, s) => {
          distEl.textContent = (m / 1000).toFixed(2) + " km";
          timeEl.textContent = fmtTime(s);
        });
        live.hidden = false;
        statusEl.textContent = "記録中です。歩き終えたら「ストップ」を押してください。";
        toggle.textContent = "ストップ";
        toggle.classList.add("is-tracking");
      } catch (e) {
        statusEl.textContent = "位置情報を取得できませんでした。許可をご確認ください。";
      }
    } else {
      const walk = await Tracker.stop();
      toggle.textContent = "スタート";
      toggle.classList.remove("is-tracking");
      live.hidden = true;
      const km = (walk.distanceM / 1000).toFixed(2);
      statusEl.textContent = walk.distanceM >= 1 ? `お疲れさまでした！ ${km} km を記録しました。` : "移動が検出されなかったため記録しませんでした。";
      Dashboard.refresh();
    }
  });

  // ---- オンライン/オフライン監視 ----
  const bar = document.getElementById("offlineBar");
  function updateOnline() {
    bar.hidden = navigator.onLine;
    if (navigator.onLine) Gourmet.onOnline();
  }
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();

  // ---- 初回ヘルプ ----
  const overlay = document.getElementById("helpOverlay");
  document.getElementById("helpBtn").addEventListener("click", () => { overlay.hidden = false; });
  document.getElementById("helpClose").addEventListener("click", async () => {
    overlay.hidden = true;
    await DB.setSetting("helpSeen", true);
  });
  DB.getSetting("helpSeen", false).then((seen) => { if (!seen) overlay.hidden = false; });

  // ---- 初期化 ----
  Dashboard.init();
  Gourmet.init();

  // ---- Service Worker 登録（オフライン対応）----
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW登録失敗", e));
    });
  }
})();
