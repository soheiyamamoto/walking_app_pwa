// app.js — 起動・タブ切替・オンライン監視・歩行ボタン・初回ヘルプ・SW登録
(() => {
  const panels = { dashboard: document.getElementById("tab-dashboard"), gourmet: document.getElementById("tab-gourmet") };
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
      Object.entries(panels).forEach(([k, el]) => { el.hidden = k !== tab; });
      window.scrollTo(0, 0);
    });
  });

  const toggle = document.getElementById("trackToggle");
  const pauseBtn = document.getElementById("trackPauseToggle");
  const live = document.getElementById("trackLive");
  const distEl = document.getElementById("trackDistance");
  const timeEl = document.getElementById("trackTime");
  const statusEl = document.getElementById("trackStatus");
  const trackCard = document.getElementById("trackCard");
  const trackActions = document.getElementById("trackActions");

  function fmtTime(s) {
    const m = Math.floor(s / 60), ss = s % 60;
    return `${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }

  function onLive(m, s) {
    distEl.textContent = (m / 1000).toFixed(2) + " km";
    timeEl.textContent = fmtTime(s);
  }

  function setWalking(on) {
    document.body.classList.toggle("is-walking", on);
    if (on) document.body.appendChild(trackActions);
    else if (trackCard) trackCard.appendChild(trackActions);
  }

  function confirmAction({ title, message, okText, danger }) {
    const overlay = document.getElementById("confirmOverlay");
    const titleEl = document.getElementById("confirmTitle");
    const msgEl = document.getElementById("confirmMessage");
    const okBtn = document.getElementById("confirmOk");
    const cancelBtn = document.getElementById("confirmCancel");
    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = okText;
    okBtn.classList.toggle("btn-danger", !!danger);
    okBtn.classList.toggle("btn-primary", !danger);
    overlay.hidden = false;
    return new Promise((resolve) => {
      const done = (val) => {
        overlay.hidden = true;
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        overlay.removeEventListener("click", onBackdrop);
        resolve(val);
      };
      const onOk = () => done(true);
      const onCancel = () => done(false);
      const onBackdrop = (e) => { if (e.target === overlay) done(false); };
      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      overlay.addEventListener("click", onBackdrop);
    });
  }

  function showIdle(walk) {
    setWalking(false);
    toggle.textContent = "スタート";
    toggle.classList.remove("is-tracking");
    live.hidden = true;
    pauseBtn.hidden = true;
    pauseBtn.textContent = "一時停止";
    pauseBtn.classList.remove("is-resume");
    if (walk) {
      const km = (walk.distanceM / 1000).toFixed(2);
      statusEl.textContent = walk.distanceM >= 1
        ? `お疲れさまでした！ ${km} km を記録しました。`
        : "移動が検出されなかったため記録しませんでした。";
    }
  }

  function showTracking() {
    setWalking(true);
    live.hidden = false;
    pauseBtn.hidden = false;
    pauseBtn.textContent = "一時停止";
    pauseBtn.classList.remove("is-resume");
    toggle.textContent = "終了する";
    toggle.classList.add("is-tracking");
    statusEl.textContent = "記録中。信号や休憩は下の大きな「一時停止」。歩き終わりだけ上の「終了する」。";
  }

  function showPaused() {
    setWalking(true);
    live.hidden = false;
    pauseBtn.hidden = false;
    pauseBtn.textContent = "再開する";
    pauseBtn.classList.add("is-resume");
    toggle.textContent = "終了する";
    toggle.classList.add("is-tracking");
    statusEl.textContent = "一時停止中。下の大きな「再開する」で続きから。終わらせるときだけ上の「終了する」。";
  }

  async function showDone(walk) {
    if (!walk || walk.distanceM < 1) return;
    const overlay = document.getElementById("doneOverlay");
    const effort = await Dashboard.effortSummary();
    const km = (walk.distanceM / 1000).toFixed(2);
    document.getElementById("doneDistance").textContent = `${km} km を記録しました`;
    document.getElementById("doneStreak").textContent =
      effort.streaks.current > 0
        ? `連続 ${effort.streaks.current} 日（最長 ${effort.streaks.longest} 日）`
        : `連続記録を開始しました（最長 ${effort.streaks.longest} 日）`;
    document.getElementById("doneMonth").textContent =
      `今月 ${effort.month.km.toFixed(1)} km ・ ${effort.month.days} 日`;
    overlay.hidden = false;
  }

  toggle.addEventListener("click", async () => {
    if (!Tracker.isActive()) {
      statusEl.textContent = "現在地を取得しています…";
      try {
        await Tracker.start(onLive);
        showTracking();
      } catch (e) {
        statusEl.textContent = "位置情報を取得できませんでした。許可をご確認ください。";
      }
      return;
    }

    const ok = await confirmAction({
      title: "記録を終了しますか？",
      message: "終了するとこの歩行は保存されて終わります。休憩だけなら「キャンセル」して、大きな「一時停止」を使ってください。",
      okText: "終了する",
      danger: true,
    });
    if (!ok) return;

    const walk = await Tracker.stop();
    showIdle(walk);
    await Dashboard.refresh();
    await showDone(walk);
  });

  pauseBtn.addEventListener("click", async () => {
    if (Tracker.isPaused()) {
      statusEl.textContent = "現在地を再取得しています…";
      await Tracker.resume();
      showTracking();
      statusEl.textContent = "記録を再開しました。同じ歩行の続きです。";
      Dashboard.refresh();
      return;
    }
    if (!Tracker.isActive() || Tracker.isPaused()) return;

    Tracker.pause();
    showPaused();
    Dashboard.refresh();
  });

  const bar = document.getElementById("offlineBar");
  function updateOnline() {
    bar.hidden = navigator.onLine;
    if (navigator.onLine) Gourmet.onOnline();
  }
  window.addEventListener("online", updateOnline);
  window.addEventListener("offline", updateOnline);
  updateOnline();

  const overlay = document.getElementById("helpOverlay");
  document.getElementById("helpBtn").addEventListener("click", () => { overlay.hidden = false; });
  document.getElementById("helpClose").addEventListener("click", async () => {
    overlay.hidden = true;
    await DB.setSetting("helpSeen", true);
  });
  DB.getSetting("helpSeen", false).then((seen) => { if (!seen) overlay.hidden = false; });

  const doneOverlay = document.getElementById("doneOverlay");
  document.getElementById("doneClose").addEventListener("click", () => { doneOverlay.hidden = true; });
  doneOverlay.addEventListener("click", (e) => { if (e.target === doneOverlay) doneOverlay.hidden = true; });

  Dashboard.init();
  Gourmet.init();

  DB.getActiveSession().then(async (active) => {
    if (!active) return;
    const restored = await Tracker.restoreSession(active, onLive);
    if (restored) {
      if (Tracker.isPaused()) showPaused();
      else showTracking();
    } else {
      Dashboard.refresh();
    }
  });

  if ("serviceWorker" in navigator) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").then((reg) => {
        const updateBanner = document.getElementById("updateBanner");
        const updateBtn = document.getElementById("updateBtn");

        function showUpdateBanner(worker) {
          if (worker) worker.postMessage({ action: "skipWaiting" });
          if (updateBanner) {
            updateBanner.hidden = false;
            updateBtn.onclick = () => {
              if (worker) worker.postMessage({ action: "skipWaiting" });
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
