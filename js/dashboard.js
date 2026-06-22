// dashboard.js — 実績の集計・表示（仕様3.1）
// 距離: GPS記録(walks)の合計 / 歩数: 手入力 / カロリー: 体重×距離km×1.036
const Dashboard = (() => {
  const DEFAULT_GOAL_KM = 100;
  const DEFAULT_WEIGHT = 60;

  function dateKey(ts) {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  async function getData() {
    const [walks, goalKm, weight] = await Promise.all([
      DB.allWalks(),
      DB.getSetting("goalKm", DEFAULT_GOAL_KM),
      DB.getSetting("weightKg", DEFAULT_WEIGHT),
    ]);
    return { walks, goalKm, weight };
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

  async function refresh() {
    const { walks, goalKm, weight } = await getData();
    const today = dateKey(Date.now());

    // 日別距離(km)
    const perDayKm = {};
    let totalM = 0;
    walks.forEach((w) => {
      const k = dateKey(w.startTs);
      perDayKm[k] = (perDayKm[k] || 0) + w.distanceM / 1000;
      totalM += w.distanceM;
    });

    // ゴール進捗
    const totalKm = totalM / 1000;
    const pct = Math.min(100, (totalKm / goalKm) * 100);
    document.getElementById("goalDistance").textContent = totalKm.toFixed(1);
    document.getElementById("goalTarget").textContent = goalKm;
    document.getElementById("goalBar").style.width = pct + "%";
    document.getElementById("goalPercent").textContent = `達成 ${pct.toFixed(0)}%`;

    // 今日の実績
    const todayKm = perDayKm[today] || 0;
    const todaySteps = await DB.getSteps(today);
    const todayCal = Math.round(weight * todayKm * 1.036);
    document.getElementById("todayDistance").textContent = todayKm.toFixed(1);
    document.getElementById("todaySteps").textContent = todaySteps.toLocaleString();
    document.getElementById("todayCalories").textContent = todayCal.toLocaleString();

    // 設定欄の初期値
    const weightEl = document.getElementById("weightInput");
    if (!weightEl.value) weightEl.placeholder = `例）${weight}`;

    renderChart(perDayKm);
  }

  function init() {
    // 歩数保存
    document.getElementById("stepsSave").addEventListener("click", async () => {
      const v = parseInt(document.getElementById("stepsInput").value, 10);
      if (!isNaN(v) && v >= 0) {
        await DB.setSteps(dateKey(Date.now()), v);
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
    refresh();
  }

  return { init, refresh };
})();
