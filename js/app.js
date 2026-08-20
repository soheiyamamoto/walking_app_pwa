// app.js — 起動・タブ切替・オンライン監視・歩行ボタン・初回ヘルプ・SW登録
(() => {
  // ---- タブ切替 ----
  const panels = { dashboard: document.getElementById("tab-dashboard"), gourmet: document.getElementById("tab-gourmet") };
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
      Object.entries(panels).forEach(([k, el]) => { if (el) el.hidden = k !== tab; });
      window.scrollTo(0, 0);
    });
  });

  // ---- 歩行記録ボタン ----
  const toggle = document.getElementById("trackToggle");
  const pauseBtn = document.getElementById("trackPauseToggle");
  const live = document.getElementById("trackLive");
  const distEl = document.getElementById("trackDistance");
  const timeEl = document.getElementById("trackTime");
  const statusEl = document.getElementById("trackStatus");

  function fmtTime(s) {
    const m = Math.floor(s / 60), ss = s % 60;
    return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }

  if (toggle) {
    toggle.addEventListener("click", async () => {
      if (!Tracker.isActive()) {
        if (statusEl) statusEl.textContent = "現在地を取得しています…";
        try {
          await Tracker.start((m, s) => {
            if (distEl) distEl.textContent = (m / 1000).toFixed(2) + " km";
            if (timeEl) timeEl.textContent = fmtTime(s);
          });
          if (live) live.hidden = false;
          if (pauseBtn) pauseBtn.hidden = false;
          if (statusEl) statusEl.textContent = "記録中です。歩き終えたら「ストップ」を押してください。";
          toggle.textContent = "ストップ";
          toggle.classList.add("is-tracking");
        } catch (e) {
          if (statusEl) statusEl.textContent = "位置情報を取得できませんでした。許可をご確認ください。";
        }
      } else {
        const walk = await Tracker.stop();
        toggle.textContent = "スタート";
        toggle.classList.remove("is-tracking");
        if (live) live.hidden = true;
        if (pauseBtn) {
          pauseBtn.hidden = true;
          pauseBtn.textContent = "一時停止";
        }
        const km = (walk.distanceM / 1000).toFixed(2);
        if (statusEl) statusEl.textContent = walk.distanceM >= 1 ? `お疲れさまでした！ ${km} km を記録しました。` : "移動が検出されなかったため記録しませんでした。";
        Dashboard.refresh();
      }
    });
  }

  if (pauseBtn) {
    pauseBtn.addEventListener("click", async () => {
      if (!Tracker.isPaused()) {
        Tracker.pause();
        pauseBtn.textContent = "再開";
        if (statusEl) statusEl.textContent = "一時停止中です。休憩が終わったら「再開」を押してください。";
      } else {
        if (statusEl) statusEl.textContent = "現在地を再取得しています…";
        try {
          await Tracker.resume();
          pauseBtn.textContent = "一時停止";
          if (statusEl) statusEl.textContent = "記録を再開しました。";
        } catch (e) {
          if (statusEl) statusEl.textContent = "位置情報を再取得できませんでした。許可をご確認ください。";
        }
      }
      Dashboard.refresh();
    });
  }

  // ---- オンライン/オフライン監視 ----
  const bar = document.getElementById("offlineBar");
  function updateOnline() {
    if (bar) bar.hidden = navigator.onLine;
    if (navigator.onLine) Gourmet.onOnline();
  }
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();

  // ---- 初回ヘルプ ----
  const overlay = document.getElementById("helpOverlay");
  const helpBtn = document.getElementById("helpBtn");
  const helpClose = document.getElementById("helpClose");
  if (helpBtn && overlay) {
    helpBtn.addEventListener("click", () => { overlay.hidden = false; });
  }
  if (helpClose && overlay) {
    helpClose.addEventListener("click", async () => {
      overlay.hidden = true;
      await DB.setSetting("helpSeen", true);
    });
  }
  if (overlay) {
    DB.getSetting("helpSeen", false).then((seen) => { if (!seen) overlay.hidden = false; });
  }

  // ---- 初期化および未完了セッションの復元 ----
  Dashboard.init();
  Gourmet.init();

  DB.getActiveSession().then(async (active) => {
    if (!active) return;
    const restored = await Tracker.restoreSession(active, (m, s) => {
      if (distEl) distEl.textContent = (m / 1000).toFixed(2) + " km";
      if (timeEl) timeEl.textContent = fmtTime(s);
    });
    if (restored) {
      if (live) live.hidden = false;
      if (pauseBtn) pauseBtn.hidden = false;
      if (distEl) distEl.textContent = ((active.distanceM || 0) / 1000).toFixed(2) + " km";
      if (Tracker.isPaused()) {
        if (pauseBtn) pauseBtn.textContent = "再開";
        if (statusEl) statusEl.textContent = "一時停止中です。休憩が終わったら「再開」を押してください。";
      } else {
        if (pauseBtn) pauseBtn.textContent = "一時停止";
        if (statusEl) statusEl.textContent = "記録中です。歩き終えたら「ストップ」を押してください。";
      }
      if (toggle) {
        toggle.textContent = "ストップ";
        toggle.classList.add("is-tracking");
      }
    } else {
      Dashboard.refresh();
    }
  });

  // ---- Service Worker 登録 ----
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").then((reg) => {
        const updateBanner = document.getElementById("updateBanner");
        const updateBtn = document.getElementById("updateBtn");

        function showUpdateBanner(worker) {
          if (!updateBanner) return;
          updateBanner.hidden = false;
          if (updateBtn) {
            updateBtn.onclick = () => {
              worker.postMessage({ action: "skipWaiting" });
              window.location.reload();
            };
          }
        }

        if (reg.waiting) showUpdateBanner(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const newWorker = reg.installing;
          if (newWorker) {
            newWorker.addEventListener("statechange", () => {
              if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                showUpdateBanner(newWorker);
              }
            });
          }
        });

        const checkUpdate = () => reg.update().catch(() => {});
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") checkUpdate();
        });
        window.addEventListener("pageshow", checkUpdate);
      }).catch((e) => console.warn("SW登録失敗", e));
    });
  }
})();
