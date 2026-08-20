// dashboard.js — 実績の集計・表示（仕様3.1）
// 距離・歩数: sessionsストアの合算 / カロリー: 体重×距離km×1.036
// dateKey() は db.js で定義された共通ロジックを使用する。
const Dashboard = (() => {
  const DEFAULT_GOAL_KM = 100;
  const DEFAULT_WEIGHT = 60;
  const EDIT_RANGE_DAYS = 14;

  async function getData() {
    const [sessions, goalKm, weight] = await Promise.all([
      DB.allSessions(),
      DB.getSetting("goalKm", DEFAULT_GOAL_KM),
      DB.getSetting("weightKg", DEFAULT_WEIGHT),
    ]);
    return { sessions, goalKm, weight };
  }

  // 直近7日（古い→新しい）の日付キー配列
  function last7Days() {
    const arr = [];
    const now = Date.now();
    for (let i = 6; i >= 0; i--) arr.push(dateKey(now - i * 86400000));
    return arr;
  }

  function renderChart(perDayKm) {
    const days = last7Days();
    const max = Math.max(0.1, ...days.map((d) => perDayKm[d] || 0));
    const W = 680, H = 220, padB = 28, padT = 22, n = days.length;
    const slot = W / n, bw = slot * 0.56;
    const chartEl = document.getElementById("weeklyChart");
    if (!chartEl) return;

    let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
    days.forEach((d, i) => {
      const km = perDayKm[d] || 0;
      const h = ((H - padB - padT) * km) / max;
      const x = i * slot + (slot - bw) / 2;
      const y = H - padB - h;
      const label = d.slice(5).replace("-", "/");

      svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="var(--primary)" opacity="0.95" />`;
      if (km > 0) {
        svg += `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="var(--primary)">${km.toFixed(1)}</text>`;
      }
      svg += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--muted)">${label}</text>`;
    });
    svg += `</svg>`;
    chartEl.innerHTML = svg;
  }

  function fmtMin(ms) {
    return Math.round(ms / 60000);
  }
  function fmtHM(ts) {
    const d = new Date(ts);
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const pad = (n) => String(n).padStart(2, "0");
    return `${m}/${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function sessionTimes(s) {
    const start = s.startTs || 0;
    const end = s.endTs || (s.status === "active" || s.status === "paused" ? Date.now() : start);
    const grossMs = Math.max(0, end - start);
    const pauses = Array.isArray(s.pauses) ? s.pauses : [];
    let pauseMs = 0;
    for (const p of pauses) {
      if (!p.start) continue;
      const pEnd = p.end || (s.status === "paused" ? Date.now() : p.start);
      pauseMs += Math.max(0, pEnd - p.start);
    }
    const netMs = Math.max(0, grossMs - pauseMs);
    return { netMs, pauseMs, pauseCount: pauses.length };
  }

  function renderActiveBanner(active) {
    const el = document.getElementById("sessionBanner");
    if (!el) return;
    if (!active) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    const { netMs, pauseMs, pauseCount } = sessionTimes(active);
    const stateText = active.status === "paused" ? "一時停止中" : "計測中";
    const pauseInfo = pauseCount > 0 ? `（休憩 ${pauseCount}回・計${fmtMin(pauseMs)}分）` : "";
    el.textContent = `▶ セッション${stateText}: 歩行 ${fmtMin(netMs)}分 ${pauseInfo}`;
    el.classList.toggle("is-paused", active.status === "paused");
    el.hidden = false;
  }

  async function renderRecordList() {
    const from = dateKey(Date.now() - (EDIT_RANGE_DAYS - 1) * 86400000);
    const to = dateKey(Date.now());
    const sessions = await DB.getSessionsInRange(from, to);
    sessions.sort((a, b) => b.startTs - a.startTs);
    const list = document.getElementById("recordList");
    if (!list) return;

    if (sessions.length === 0) {
      list.innerHTML = `<p class="empty">直近${EDIT_RANGE_DAYS}日間の記録はありません</p>`;
      return;
    }
    list.innerHTML = sessions.map((s) => {
      const statusSuffix = s.status === "active" ? "（計測中）" : s.status === "paused" ? "（一時停止中）" : "";
      const { netMs, pauseMs, pauseCount } = sessionTimes(s);
      const timeLine = pauseCount > 0
        ? `歩行 ${fmtMin(netMs)}分（休憩${pauseCount}回・計${fmtMin(pauseMs)}分）`
        : `歩行 ${fmtMin(netMs)}分`;
      return `
      <div class="record-row" data-id="${s.id}">
        <div class="record-main">
          <div class="record-date">${fmtHM(s.startTs)}${statusSuffix}</div>
          <div class="record-meta">${((s.distanceM || 0) / 1000).toFixed(2)} km ・ ${s.steps != null ? s.steps.toLocaleString() + " 歩" : "歩数未入力"}</div>
          <div class="record-meta">${timeLine}</div>
        </div>
        <button class="btn btn-secondary record-edit" data-id="${s.id}">編集</button>
      </div>
    `;
    }).join("");
  }

  async function refresh() {
    const { sessions, goalKm, weight } = await getData();
    const active = await DB.getActiveSession();
    renderActiveBanner(active);
    const today = active ? active.dateKey : dateKey(Date.now());

    const perDayKm = {};
    let totalM = 0;
    sessions.forEach((s) => {
      if (s.distanceM && (s.status === "completed" || s.status === "active" || s.status === "paused")) {
        const k = s.dateKey || dateKey(s.startTs);
        perDayKm[k] = (perDayKm[k] || 0) + s.distanceM / 1000;
        totalM += s.distanceM;
      }
    });

    const totalKm = totalM / 1000;
    const pct = Math.min(100, (totalKm / goalKm) * 100);
    const goalDistEl = document.getElementById("goalDistance");
    const goalTargetEl = document.getElementById("goalTarget");
    const goalBarEl = document.getElementById("goalBar");
    const goalPctEl = document.getElementById("goalPercent");
    if (goalDistEl) goalDistEl.textContent = totalKm.toFixed(1);
    if (goalTargetEl) goalTargetEl.textContent = goalKm;
    if (goalBarEl) goalBarEl.style.width = pct + "%";
    if (goalPctEl) goalPctEl.textContent = `達成 ${pct.toFixed(0)}%`;

    const todaySessions = await DB.getSessionsByDateKey(today);
    const todaySteps = todaySessions.reduce((sum, s) => sum + (s.steps || 0), 0);
    const todayKm = perDayKm[today] || 0;
    const todayCal = Math.round(weight * todayKm * 1.036);

    const todayDistEl = document.getElementById("todayDistance");
    const todayStepsEl = document.getElementById("todaySteps");
    const todayCalEl = document.getElementById("todayCalories");
    if (todayDistEl) todayDistEl.textContent = todayKm.toFixed(1);
    if (todayStepsEl) todayStepsEl.textContent = todaySteps.toLocaleString();
    if (todayCalEl) todayCalEl.textContent = todayCal.toLocaleString();

    const weightEl = document.getElementById("weightInput");
    if (weightEl && !weightEl.value) weightEl.placeholder = `例）${weight}`;

    renderChart(perDayKm);
    await renderRecordList();
  }

  async function findManualSessionForDate(key) {
    const sessions = await DB.getSessionsByDateKey(key);
    return sessions.find((s) => s.source === "manual") || null;
  }

  async function saveSteps(steps) {
    const active = await DB.getActiveSession();
    if (active) {
      await DB.updateSession(active.id, { steps });
      return;
    }
    const today = dateKey(Date.now());
    const manual = await findManualSessionForDate(today);
    if (manual) {
      await DB.updateSession(manual.id, { steps });
    } else {
      const ts = Date.now();
      await DB.createSession({
        id: new Date(ts).toISOString(),
        startTs: ts,
        endTs: ts,
        status: "completed",
        dateKey: today,
        distanceM: 0,
        steps,
        source: "manual",
        createdAt: ts,
        updatedAt: ts,
      });
    }
  }

  function toLocalInputValue(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openEditModal(session) {
    const overlay = document.getElementById("recordEditOverlay");
    if (!overlay) return;
    const startEl = document.getElementById("recordStart");
    const endEl = document.getElementById("recordEnd");
    const distEl = document.getElementById("recordDistance");
    const stepsEl = document.getElementById("recordSteps");
    const deleteBtn = document.getElementById("recordDelete");

    overlay.dataset.id = session ? session.id : "";
    if (startEl) startEl.value = session ? toLocalInputValue(session.startTs) : toLocalInputValue(Date.now());
    if (endEl) endEl.value = session && session.endTs ? toLocalInputValue(session.endTs) : toLocalInputValue(Date.now());
    if (distEl) distEl.value = session ? (session.distanceM / 1000).toFixed(2) : "";
    if (stepsEl) stepsEl.value = session && session.steps != null ? session.steps : "";
    if (deleteBtn) deleteBtn.hidden = !session;
    overlay.hidden = false;
  }

  function closeEditModal() {
    const overlay = document.getElementById("recordEditOverlay");
    if (overlay) overlay.hidden = true;
  }

  async function saveEditModal() {
    const overlay = document.getElementById("recordEditOverlay");
    if (!overlay) return;
    const id = overlay.dataset.id;
    const startTs = new Date(document.getElementById("recordStart").value).getTime();
    const endTs = new Date(document.getElementById("recordEnd").value).getTime();
    const km = parseFloat(document.getElementById("recordDistance").value) || 0;
    const stepsVal = document.getElementById("recordSteps").value;
    const steps = stepsVal === "" ? null : parseInt(stepsVal, 10);

    if (isNaN(startTs) || isNaN(endTs)) return;

    if (id) {
      await DB.updateSession(id, {
        startTs, endTs, dateKey: dateKey(startTs),
        distanceM: Math.round(km * 1000), steps,
      });
    } else {
      await DB.createSession({
        id: new Date(startTs).toISOString(),
        startTs, endTs, status: "completed",
        dateKey: dateKey(startTs),
        distanceM: Math.round(km * 1000),
        steps,
        source: "manual",
        createdAt: Date.now(), updatedAt: Date.now(),
      });
    }
    closeEditModal();
    refresh();
  }

  async function deleteEditModal() {
    const overlay = document.getElementById("recordEditOverlay");
    if (!overlay) return;
    const id = overlay.dataset.id;
    if (id) await DB.deleteSession(id);
    closeEditModal();
    refresh();
  }

  function init() {
    const stepsSaveBtn = document.getElementById("stepsSave");
    if (stepsSaveBtn) {
      stepsSaveBtn.addEventListener("click", async () => {
        const stepsInput = document.getElementById("stepsInput");
        const v = parseInt(stepsInput ? stepsInput.value : "", 10);
        if (!isNaN(v) && v >= 0) {
          await saveSteps(v);
          if (stepsInput) stepsInput.value = "";
          refresh();
        }
      });
    }

    const weightSaveBtn = document.getElementById("weightSave");
    if (weightSaveBtn) {
      weightSaveBtn.addEventListener("click", async () => {
        const weightInput = document.getElementById("weightInput");
        const v = parseFloat(weightInput ? weightInput.value : "");
        if (!isNaN(v) && v > 0) {
          await DB.setSetting("weightKg", v);
          if (weightInput) weightInput.value = "";
          refresh();
        }
      });
    }

    const recordAddBtn = document.getElementById("recordAdd");
    if (recordAddBtn) {
      recordAddBtn.addEventListener("click", () => openEditModal(null));
    }

    const recordListEl = document.getElementById("recordList");
    if (recordListEl) {
      recordListEl.addEventListener("click", async (e) => {
        const btn = e.target.closest(".record-edit");
        if (!btn) return;
        const sessions = await DB.getSessionsInRange(
          dateKey(Date.now() - (EDIT_RANGE_DAYS - 1) * 86400000), dateKey(Date.now())
        );
        const session = sessions.find((s) => s.id === btn.dataset.id);
        if (session) openEditModal(session);
      });
    }

    const recordCancelBtn = document.getElementById("recordCancel");
    if (recordCancelBtn) recordCancelBtn.addEventListener("click", closeEditModal);

    const recordSaveBtn = document.getElementById("recordSave");
    if (recordSaveBtn) recordSaveBtn.addEventListener("click", saveEditModal);

    const recordDeleteBtn = document.getElementById("recordDelete");
    if (recordDeleteBtn) recordDeleteBtn.addEventListener("click", deleteEditModal);

    refresh();
  }

  return { init, refresh };
})();
