// gourmet.js — 周辺を探す（グルメ・自動販売機）（仕様3.2拡張）
//  検索範囲: 半径500m / 抽出: いま営業中のお店・飲料自販機 / 距離順 ＆ SVGレーダーマップ視覚化
//  オンライン時のみ動作。オフライン時は待機し、復帰時に自動再取得。
const Gourmet = (() => {
  const RADIUS = 500;
  const ENDPOINT = "https://overpass-api.de/api/interpreter";
  let lastLatLng = null;     // 最後に検索した座標
  let allItems = [];         // 取得した全スポット（グルメ＋自販機）
  let currentFilter = "all"; // "all" | "vending" | "food"
  let pendingRetry = false;  // オフラインで待機中か

  function haversine(a, b) {
    const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const setStatus = (t) => { document.getElementById("gourmetStatus").textContent = t; };

  const CATEGORY = {
    restaurant: "レストラン", cafe: "カフェ", fast_food: "ファストフード",
    vending_machine: "自動販売機",
  };

  // --- 軽量 opening_hours パーサ ---
  const WD = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };
  const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  function daySelMatch(sel, day) {
    if (sel.includes("-")) {
      const [a, b] = sel.split("-").map((x) => WD[x]);
      if (a == null || b == null) return false;
      return a <= b ? day >= a && day <= b : day >= a || day <= b;
    }
    return WD[sel] === day;
  }
  function isOpenNow(str, now) {
    if (!str) return null;
    const s = str.trim();
    if (s === "24/7") return true;
    const day = now.getDay();
    const mins = now.getHours() * 60 + now.getMinutes();
    let known = false, open = false;
    for (let rule of s.split(";")) {
      rule = rule.trim();
      if (!rule || /^(PH|SH)\b/i.test(rule)) continue;
      const wdMatch = rule.match(/^([A-Za-z]{2}(?:[-,][A-Za-z]{2})*)/);
      let appliesDay = true;
      if (wdMatch && WD[wdMatch[1].slice(0, 2)] !== undefined) {
        appliesDay = wdMatch[1].split(",").some((p) => daySelMatch(p, day));
      }
      if (!appliesDay) continue;
      if (/\b(off|closed)\b/i.test(rule)) { known = true; continue; }
      const times = rule.match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g);
      if (times) {
        known = true;
        for (const tr of times) {
          let [a, b] = tr.split("-").map((x) => toMin(x.trim()));
          if (b === 0) b = 1440;
          if (b <= a) { if (mins >= a || mins < b) open = true; }
          else if (mins >= a && mins < b) open = true;
        }
      }
    }
    return known ? open : null;
  }

  function openState(tags) {
    const oh = tags && tags.opening_hours;
    if (!oh) return { open: null, text: "営業時間不明" };
    const open = isOpenNow(oh, new Date());
    if (open === null) return { open: null, text: "営業時間不明" };
    return { open, text: open ? "営業中" : "営業時間外" };
  }

  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!("geolocation" in navigator)) return reject(new Error("位置情報が使えません"));
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        (e) => reject(e),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 }
      );
    });
  }

  async function fetchNearby(center) {
    const q = `[out:json][timeout:25];(` +
      `node["amenity"~"^(restaurant|cafe|fast_food)$"](around:${RADIUS},${center.lat},${center.lng});` +
      `way["amenity"~"^(restaurant|cafe|fast_food)$"](around:${RADIUS},${center.lat},${center.lng});` +
      `node["amenity"="vending_machine"](around:${RADIUS},${center.lat},${center.lng});` +
      `node["vending"~"^(drinks|beverages)$"](around:${RADIUS},${center.lat},${center.lng});` +
      `);out body center;`;
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "data=" + encodeURIComponent(q),
    });
    if (!res.ok) throw new Error("検索に失敗しました（時間をおいて再度お試しください）");
    const data = await res.json();
    const seen = new Set();
    const items = [];

    (data.elements || []).forEach((el) => {
      const isVending = (el.tags && el.tags.amenity === "vending_machine") || (el.tags && el.tags.vending);
      const name = (el.tags && el.tags.name) ? el.tags.name : (isVending ? "自動販売機" : null);
      if (!name) return;

      const lat = el.lat != null ? el.lat : (el.center && el.center.lat);
      const lng = el.lon != null ? el.lon : (el.center && el.center.lon);
      if (lat == null || lng == null) return;

      const key = `${lat.toFixed(5)},${lng.toFixed(5)},${name}`;
      if (seen.has(key)) return;
      seen.add(key);

      const dist = Math.round(haversine(center, { lat, lng }));
      if (dist > RADIUS) return;

      const st = openState(el.tags);
      if (!isVending && st.open === false) return; // 営業時間外の飲食店は除外

      const type = isVending ? "vending" : "food";
      const category = isVending ? "自動販売機" : (CATEGORY[el.tags.amenity] || "飲食店");

      items.push({
        id: el.id,
        name,
        category,
        type,
        dist,
        open: isVending ? true : st.open,
        openText: isVending ? "設置店舗" : st.text,
        lat, lng,
      });
    });

    items.sort((a, b) => a.dist - b.dist);
    return items;
  }

  // レーダーマップ描画 (SVG視覚化)
  function renderRadarMap(items, center) {
    const card = document.getElementById("radarMapCard");
    const container = document.getElementById("radarMap");
    if (!center || !items.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const Size = 320, cx = 160, cy = 160, rMax = 130; // 500m -> 130px

    // 方位と距離からXY座標を算出 (北: y-, 東: x+)
    let pins = "";
    items.forEach((item) => {
      const dLat = (item.lat - center.lat) * 111000;
      const dLng = (item.lng - center.lng) * 111000 * Math.cos((center.lat * Math.PI) / 180);
      const x = cx + (dLng / RADIUS) * rMax;
      const y = cy - (dLat / RADIUS) * rMax;
      const icon = item.type === "vending" ? "🥤" : "🍴";
      const mapUrl = `https://www.google.com/maps/search/?api=1&query=${item.lat},${item.lng}`;

      pins += `<g class="radar-pin" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" onclick="window.open('${mapUrl}','_blank')">
        <circle r="14" fill="${item.type === 'vending' ? '#3b82f6' : '#10b981'}" opacity="0.2"></circle>
        <text font-size="16" text-anchor="middle" dominant-baseline="central" y="1">${icon}</text>
        <title>${item.name} (${item.dist}m)</title>
      </g>`;
    });

    const svg = `<svg viewBox="0 0 ${Size} ${Size}" role="img" aria-label="周辺スポットのレーダーマップ">
      <!-- 同心円ガイドリング -->
      <circle cx="${cx}" cy="${cy}" r="${(rMax * 0.2).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3,3" fill="none"></circle>
      <circle cx="${cx}" cy="${cy}" r="${(rMax * 0.6).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3,3" fill="none"></circle>
      <circle cx="${cx}" cy="${cy}" r="${rMax}" stroke="var(--primary)" stroke-width="1.5" fill="none"></circle>

      <!-- 方位ガイド軸 -->
      <line x1="${cx}" y1="${cy - rMax}" x2="${cx}" y2="${cy + rMax}" stroke="var(--border)"></line>
      <line x1="${cx - rMax}" y1="${cy}" x2="${cx + rMax}" y2="${cy}" stroke="var(--border)"></line>

      <!-- 方位テキスト -->
      <text x="${cx}" y="${cy - rMax - 6}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--muted)">N (北)</text>
      <text x="${cx}" y="${cy + rMax + 14}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--muted)">S (南)</text>
      <text x="${cx + rMax + 8}" y="${cy + 3}" text-anchor="start" font-size="10" font-weight="700" fill="var(--muted)">E</text>
      <text x="${cx - rMax - 8}" y="${cy + 3}" text-anchor="end" font-size="10" font-weight="700" fill="var(--muted)">W</text>

      <!-- 距離目安テキスト -->
      <text x="${cx + 4}" y="${cy - rMax * 0.6 + 10}" font-size="9" fill="var(--muted)">300m</text>
      <text x="${cx + 4}" y="${cy - rMax + 10}" font-size="9" fill="var(--muted)">500m</text>

      <!-- ピン -->
      ${pins}

      <!-- 中心（現在地） -->
      <circle cx="${cx}" cy="${cy}" r="7" fill="var(--danger)"></circle>
      <circle cx="${cx}" cy="${cy}" r="12" fill="var(--danger)" opacity="0.3"></circle>
    </svg>`;

    container.innerHTML = svg;
  }

  function renderList(shops) {
    const list = document.getElementById("gourmetList");
    if (!shops.length) {
      list.innerHTML = `<div class="empty">半径500m以内に該当する施設は見つかりませんでした。</div>`;
      return;
    }
    list.innerHTML = shops.map((s) => {
      const distText = s.dist < 1000 ? `${s.dist}m` : `${(s.dist / 1000).toFixed(1)}km`;
      const badge = s.type === "vending"
        ? `<span class="badge badge-vending">自販機</span>`
        : s.open
        ? `<span class="badge badge-open">営業中</span>`
        : `<span class="badge badge-unknown">${s.openText}</span>`;
      const icon = s.type === "vending" ? "🥤" : "🍴";
      const mapUrl = `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}`;
      return `<a class="shop" href="${mapUrl}" target="_blank" rel="noopener">
        <div class="shop-main">
          <div class="shop-name">${icon} ${s.name}</div>
          <div class="shop-meta">${s.category}　${badge}</div>
        </div>
        <div class="shop-dist">${distText}</div>
      </a>`;
    }).join("");
  }

  function applyFilter() {
    const filtered = allItems.filter((item) => {
      if (currentFilter === "vending") return item.type === "vending";
      if (currentFilter === "food") return item.type === "food";
      return true;
    });
    renderList(filtered);
    renderRadarMap(filtered, lastLatLng);
  }

  async function search() {
    if (!navigator.onLine) {
      pendingRetry = true;
      setStatus("オフラインです。電波が戻ると自動でお店・自販機を探します。");
      return;
    }
    setStatus("現在地を取得しています…");
    try {
      const center = await getPosition();
      lastLatLng = center;
      setStatus("近くのお店・自販機を探しています…");
      allItems = await fetchNearby(center);
      applyFilter();
      const vCount = allItems.filter((i) => i.type === "vending").length;
      const fCount = allItems.filter((i) => i.type === "food").length;
      setStatus(`半径500m以内：グルメ ${fCount}件 / 自販機 ${vCount}件`);
      document.getElementById("gourmetHere").hidden = false;
      pendingRetry = false;
    } catch (e) {
      setStatus(e && e.message ? e.message : "取得に失敗しました。位置情報の許可をご確認ください。");
    }
  }

  function onOnline() {
    if (pendingRetry) { setStatus("オンラインに復帰。再検索します…"); search(); }
  }

  function init() {
    document.getElementById("gourmetSearch").addEventListener("click", search);
    document.getElementById("gourmetHere").addEventListener("click", search);

    // フィルターボタンイベント
    document.querySelectorAll(".filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentFilter = btn.dataset.filter;
        document.querySelectorAll(".filter-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
        applyFilter();
      });
    });
  }

  return { init, onOnline };
})();
