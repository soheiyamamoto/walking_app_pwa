// dashboard.js — 実績の集計・表示（仕様3.1）
// 距離・歩数: sessionsストアの合算 / カロリー: 体重×距離km×1.036
// dateKey() は db.js で定義された共通ロジックを使用する。
const Dashboard = (() => {
  const DEFAULT_GOAL_KM = 100;
  const DEFAULT_WEIGHT = 60;
  const EDIT_RANGE_DAYS = 14;
  const WALK_DAY_KM = 0.1;
  const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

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

  function shiftDateKey(key, days) {
    const [y, m, d] = key.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + days);
    return dateKey(dt.getTime());
  }

  function isCountedSession(s) {
    return s.status === "completed" || s.status === "active" || s.status === "paused";
  }

  function isWalkedDay(totals) {
    return !!(totals && (totals.km >= WALK_DAY_KM || totals.steps >= 1));
  }

  function dayTotals(sessions) {
    const byDay = {};
    sessions.forEach((s) => {
      if (!isCountedSession(s)) return;
      const k = s.dateKey || dateKey(s.startTs);
      if (!byDay[k]) byDay[k] = { km: 0, steps: 0, count: 0 };
      byDay[k].km += (s.distanceM || 0) / 1000;
      byDay[k].steps += s.steps || 0;
      byDay[k].count += 1;
    });
    return byDay;
  }

  function computeStreaks(byDay, todayKey) {
    function countBack(fromKey) {
      let n = 0;
      let k = fromKey;
      while (isWalkedDay(byDay[k])) {
        n += 1;
        k = shiftDateKey(k, -1);
      }
      return n;
    }
    let current = countBack(todayKey);
    if (current === 0) current = countBack(shiftDateKey(todayKey, -1));

    const keys = Object.keys(byDay).filter((k) => isWalkedDay(byDay[k])).sort();
    let longest = 0;
    let run = 0;
    let prev = null;
    keys.forEach((k) => {
      if (prev && shiftDateKey(prev, 1) === k) run += 1;
      else run = 1;
      if (run > longest) longest = run;
      prev = k;
    });
    return { current, longest };
  }

  function monthPrefix(now) {
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    return { year: y, month: m, prefix: `${y}-${String(m).padStart(2, "0")}` };
  }

  function computeMonth(byDay, now = new Date()) {
    const { year, month, prefix } = monthPrefix(now);
    let km = 0, days = 0, count = 0;
    Object.entries(byDay).forEach(([k, t]) => {
      if (!k.startsWith(prefix)) return;
      km += t.km;
      count += t.count;
      if (isWalkedDay(t)) days += 1;
    });
    return { year, month, km, days, count };
  }

  function effortFromSessions(sessions, now = new Date()) {
    const byDay = dayTotals(sessions);
    const todayKey = dateKey(now.getTime());
    return {
      byDay,
      todayKey,
      streaks: computeStreaks(byDay, todayKey),
      month: computeMonth(byDay, now),
    };
  }

  function renderCalendar(byDay, year, month, todayKey) {
    const el = document.getElementById("monthCalendar");
    const first = new Date(year, month - 1, 1);
    const lastDate = new Date(year, month, 0).getDate();
    const startWeekday = first.getDay();
    let html = WEEKDAYS.map((w) => `<div class="cal-dow">${w}</div>`).join("");
    for (let i = 0; i < startWeekday; i++) html += `<div class="cal-cell is-empty"></div>`;
    for (let d = 1; d <= lastDate; d++) {
      const key = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const t = byDay[key];
      const walked = isWalkedDay(t);
      const today = key === todayKey ? " is-today" : "";
      const walkedCls = walked ? " is-walked" : "";
      const kmLabel = walked && t.km >= WALK_DAY_KM ? `<span class="cal-km">${t.km.toFixed(1)}</span>` : "";
      html += `<div class="cal-cell${walkedCls}${today}">${d}${kmLabel}</div>`;
    }
    el.innerHTML = html;
  }

  function renderEffort(effort) {
    document.getElementById("streakCurrent").textContent = String(effort.streaks.current);
    document.getElementById("streakBest").textContent = String(effort.streaks.longest);
    document.getElementById("monthKm").textContent = effort.month.km.toFixed(1);
    document.getElementById("monthSummary").textContent =
      `${effort.month.month}月 ${effort.month.days}日 ・ ${effort.month.count}回`;
    renderCalendar(effort.byDay, effort.month.year, effort.month.month, effort.todayKey);
  }

  function renderChart(perDayKm) {
    const days = last7Days();
    const max = Math.max(0.1, ...days.map((d) => perDayKm[d] || 0));
    const W = 680, H = 220, padB = 28, padT = 22, n = days.length;
    const slot = W / n, bw = slot * 0.56;
    let bars = "";
    days.forEach((d, i) => {
      const km = perDayKm[d] || 0;
      const h = ((H - padB - padT) * km) / max;
      const x = i * slot + (slot - bw) / 2;
      const y = H - padB - h;
      const label = d.slice(5).replace("-", "/");
      bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="4" fill="var(--primary)"></rect>`;
      if (km > 0) bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle" font-size="13" fill="var(--muted)">${km.toFixed(1)}</text>`;
      bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--muted)">${label}</text>`;
    });
    document.getElementById("weekChart").innerHTML =
      `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="直近7日間の距離"><line x1="0" y1="${H - padB}" x2="${W}" y2="${H - padB}" stroke="var(--border)"></line>${bars}</svg>`;
  }

  function fmtHM(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  // 休憩合計時間・正味の歩行時間・休憩回数を算出する。
  function sessionTimes(session) {
    const pauses = session.pauses || [];
    const end = session.endTs ?? Date.now();
    const pauseMs = pauses.reduce((sum, p) => sum + ((p.resumeTs ?? end) - p.pauseTs), 0);
    const netMs = Math.max(0, (end - session.startTs) - pauseMs);
    return { netMs, pauseMs, pauseCount: pauses.length };
  }
  function fmtMin(ms) { return Math.round(ms / 60000); }

  let bannerTimer = null;

  function renderActiveBanner(active) {
    const el = document.getElementById("activeSessionBanner");
    clearInterval(bannerTimer);
    bannerTimer = null;
    if (!active) {
      el.hidden = true;
      el.classList.remove("is-paused");
      return;
    }
    el.hidden = false;
    if (active.status === "paused") {
      const pauses = active.pauses || [];
      const last = pauses[pauses.length - 1];
      const ms = last ? Date.now() - last.pauseTs : 0;
      el.classList.add("is-paused");
      el.textContent = `一時停止中（休憩 ${fmtMin(ms)}分）`;
      // Date.now()基準の再計算のみで済むため、再フェッチ無しで自身を再描画する。
      bannerTimer = setInterval(() => renderActiveBanner(active), 15000);
    } else {
      el.classList.remove("is-paused");
      el.textContent = `計測中: ${fmtHM(active.startTs)}〜`;
    }
  }

  async function renderRecordList() {
    const to = dateKey(Date.now());
    const from = dateKey(Date.now() - (EDIT_RANGE_DAYS - 1) * 86400000);
    const sessions = await DB.getSessionsInRange(from, to);
    sessions.sort((a, b) => b.startTs - a.startTs);
    const list = document.getElementById("recordList");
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

    // 日別距離(km): sessions ストア（完了および現在進行中セッション）ベース
    const perDayKm = {};
    let totalM = 0;
    sessions.forEach((s) => {
      if (s.distanceM && (s.status === "completed" || s.status === "active" || s.status === "paused")) {
        const k = s.dateKey || dateKey(s.startTs);
        perDayKm[k] = (perDayKm[k] || 0) + s.distanceM / 1000;
        totalM += s.distanceM;
      }
    });

    // ゴール進捗
    const totalKm = totalM / 1000;
    const pct = Math.min(100, (totalKm / goalKm) * 100);
    document.getElementById("goalDistance").textContent = totalKm.toFixed(1);
    document.getElementById("goalTarget").textContent = goalKm;
    document.getElementById("goalBar").style.width = pct + "%";
    document.getElementById("goalPercent").textContent = `達成 ${pct.toFixed(0)}%`;

    // 今日の実績（歩数は sessions ストアの合算、距離は当日の合計）
    const todaySessions = await DB.getSessionsByDateKey(today);
    const todaySteps = todaySessions.reduce((sum, s) => sum + (s.steps || 0), 0);
    const todayKm = perDayKm[today] || 0;
    const todayCal = Math.round(weight * todayKm * 1.036);
    document.getElementById("todayDistance").textContent = todayKm.toFixed(1);
    document.getElementById("todaySteps").textContent = todaySteps.toLocaleString();
    document.getElementById("todayCalories").textContent = todayCal.toLocaleString();

    // 設定欄の初期値
    const weightEl = document.getElementById("weightInput");
    if (!weightEl.value) weightEl.placeholder = `例）${weight}`;

    renderChart(perDayKm);
    renderEffort(effortFromSessions(sessions));
    await renderRecordList();
  }

  async function effortSummary() {
    const sessions = await DB.allSessions();
    const effort = effortFromSessions(sessions);
    return { streaks: effort.streaks, month: effort.month };
  }

  // その日の「手動セッション」を探す。なければ null。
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

  // ---- 手動追加・編集モーダル ----
  function toLocalInputValue(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openEditModal(session) {
    const overlay = document.getElementById("recordEditOverlay");
    const startEl = document.getElementById("recordStart");
    const endEl = document.getElementById("recordEnd");
    const distEl = document.getElementById("recordDistance");
    const stepsEl = document.getElementById("recordSteps");
    const deleteBtn = document.getElementById("recordDelete");

    overlay.dataset.id = session ? session.id : "";
    startEl.value = session ? toLocalInputValue(session.startTs) : toLocalInputValue(Date.now());
    endEl.value = session && session.endTs ? toLocalInputValue(session.endTs) : toLocalInputValue(Date.now());
    distEl.value = session ? (session.distanceM / 1000).toFixed(2) : "";
    stepsEl.value = session && session.steps != null ? session.steps : "";
    deleteBtn.hidden = !session;
    overlay.hidden = false;
  }

  function closeEditModal() {
    document.getElementById("recordEditOverlay").hidden = true;
  }

  async function saveEditModal() {
    const overlay = document.getElementById("recordEditOverlay");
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
    const id = overlay.dataset.id;
    if (id) await DB.deleteSession(id);
    closeEditModal();
    refresh();
  }

  function init() {
    // 歩数保存
    document.getElementById("stepsSave").addEventListener("click", async () => {
      const v = parseInt(document.getElementById("stepsInput").value, 10);
      if (!isNaN(v) && v >= 0) {
        await saveSteps(v);
        document.getElementById("stepsInput").value = "";
        refresh();
      }
    });
    // 体重保存
    document.getElementById("weightSave").addEventListener("click", async () => {
      const v = parseFloat(document.getElementById("weightInput").value);
      if (!isNaN(v) && v > 0) {
        await DB.setSetting("weightKg", v);
        document.getElementById("weightInput").value = "";
        refresh();
      }
    });

    // 手動追加・編集
    document.getElementById("recordAdd").addEventListener("click", () => openEditModal(null));
    document.getElementById("recordList").addEventListener("click", async (e) => {
      const btn = e.target.closest(".record-edit");
      if (!btn) return;
      const sessions = await DB.getSessionsInRange(
        dateKey(Date.now() - (EDIT_RANGE_DAYS - 1) * 86400000), dateKey(Date.now())
      );
      const session = sessions.find((s) => s.id === btn.dataset.id);
      if (session) openEditModal(session);
    });
    document.getElementById("recordCancel").addEventListener("click", closeEditModal);
    document.getElementById("recordSave").addEventListener("click", saveEditModal);
    document.getElementById("recordDelete").addEventListener("click", deleteEditModal);

    refresh();
  }

  return { init, refresh, effortSummary };
})();
