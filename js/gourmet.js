// gourmet.js — 周辺を探す（グルメ・トイレ・自販機）
// カテゴリはタブごとに分離する。グルメに自販機・トイレを混ぜない。
const Gourmet = (() => {
  const FOOD_RADIUS = 500;
  const TOILET_RADIUS = 1500;
  const VENDING_RADIUS = 10000;
  const NEARBY_VENDING_M = 1500;
  const OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.osm.jp/api/interpreter",
  ];
  let lastLatLng = null;
  let allItems = [];
  let currentFilter = "food";
  let pendingRetry = false;
  let radarRadiusM = FOOD_RADIUS;

  function haversine(a, b) {
    const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const setStatus = (t) => { document.getElementById("gourmetStatus").textContent = t; };

  const FOOD_CATEGORY = {
    restaurant: "レストラン", cafe: "カフェ", fast_food: "ファストフード", food_court: "フードコート",
  };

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

  function tagsBlob(tags) {
    if (!tags) return "";
    return [tags.brand, tags.operator, tags.name, tags.network, tags["brand:ja"]].filter(Boolean).join(" ");
  }
  function isCocaCola(tags) {
    return /coca-?cola|コカ.?コーラ|ccbji/i.test(tagsBlob(tags));
  }
  function isFoodAmenity(tags) {
    return /^(restaurant|cafe|fast_food|food_court)$/.test((tags && tags.amenity) || "");
  }
  function isPrivateAccess(tags) {
    const a = String((tags && tags.access) || "").toLowerCase();
    return a === "private" || a === "no";
  }
  function isDrinksVending(tags) {
    if (!tags || tags.amenity !== "vending_machine") return false;
    const v = String(tags.vending || "").toLowerCase();
    if (!v) return true;
    if (/cigarette|parking|ticket|condom|excrement|public_transport/.test(v)) return false;
    return /drink|beverage|can|bottle|soft_drink|water/.test(v) || isCocaCola(tags);
  }
  function isConvenience(tags) {
    return tags && tags.shop === "convenience";
  }
  function isToiletPoi(tags) {
    if (!tags || isPrivateAccess(tags)) return false;
    if (tags.amenity === "toilets") return true;
    if (tags.toilets === "yes" && !isFoodAmenity(tags) && tags.amenity !== "vending_machine") return true;
    return false;
  }

  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!("geolocation" in navigator)) return reject(new Error("位置情報が使えません"));
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        (e) => reject(e),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 }
      );
    });
  }

  function around(radius, lat, lng) {
    return `(around:${radius},${lat},${lng})`;
  }

  function foodQuery(center) {
    const a = around(FOOD_RADIUS, center.lat, center.lng);
    return `[out:json][timeout:25];(` +
      `node["amenity"~"^(restaurant|cafe|fast_food|food_court)$"]${a};` +
      `way["amenity"~"^(restaurant|cafe|fast_food|food_court)$"]${a};` +
      `);out body center;`;
  }

  function toiletQuery(center) {
    const a = around(TOILET_RADIUS, center.lat, center.lng);
    return `[out:json][timeout:25];(` +
      `node["amenity"="toilets"]${a};` +
      `way["amenity"="toilets"]${a};` +
      `node["toilets"="yes"]${a};` +
      `way["toilets"="yes"]${a};` +
      `);out body center;`;
  }

  function vendingQuery(center) {
    const far = around(VENDING_RADIUS, center.lat, center.lng);
    const mid = around(3000, center.lat, center.lng);
    const near = around(NEARBY_VENDING_M, center.lat, center.lng);
    // 10kmはコカ・コーラ等の絞り込み検索のみ。全自販機の10km取得はタイムアウトとタブ混在の原因になる。
    return `[out:json][timeout:40];(` +
      `node["amenity"="vending_machine"]["brand"~"Coca-Cola|コカ",i]${far};` +
      `node["amenity"="vending_machine"]["operator"~"コカ",i]${far};` +
      `node["amenity"="vending_machine"]["vending"~"drinks|beverages|drinks;food"]${mid};` +
      `node["amenity"="vending_machine"]${near};` +
      `node["shop"="convenience"]${far};` +
      `way["shop"="convenience"]${far};` +
      `);out body center;`;
  }

  async function postOverpass(q) {
    let lastErr = null;
    for (const endpoint of OVERPASS_ENDPOINTS) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "data=" + encodeURIComponent(q),
          signal: ctrl.signal,
        });
        if (!res.ok) { lastErr = new Error("検索に失敗しました（時間をおいて再度お試しください）"); continue; }
        return await res.json();
      } catch (e) {
        lastErr = e && e.name === "AbortError"
          ? new Error("検索に失敗しました（時間をおいて再度お試しください）")
          : e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr || new Error("検索に失敗しました（時間をおいて再度お試しください）");
  }

  function elementLatLng(el) {
    const lat = el.lat != null ? el.lat : (el.center && el.center.lat);
    const lng = el.lon != null ? el.lon : (el.center && el.center.lon);
    return lat == null || lng == null ? null : { lat, lng };
  }

  function poiName(tags) {
    return (tags && (tags.name || tags["name:ja"] || tags.brand || tags.operator)) || "";
  }

  function capByDist(arr, n) {
    return arr.slice().sort((a, b) => a.dist - b.dist).slice(0, n);
  }

  function pickFood(food) {
    const openNow = food.filter((i) => i.open === true);
    const unknown = food.filter((i) => i.open == null);
    // 営業中が1件でもあればそれだけ。無ければ営業時間不明をフォールバック。営業時間外は出さない。
    return capByDist(openNow.length ? openNow : unknown, 20);
  }

  function pickDrinks(vending, conveni) {
    const nearby = vending.filter((i) => i.dist <= NEARBY_VENDING_M);
    const drinks = nearby.length ? vending : vending.concat(conveni);
    return capByDist(drinks, 20);
  }

  function makeItem(el, pos, dist, extra) {
    return Object.assign({
      id: el.id,
      dist,
      lat: pos.lat,
      lng: pos.lng,
    }, extra);
  }

  async function fetchNearby(center) {
    const settled = await Promise.allSettled([
      postOverpass(foodQuery(center)),
      postOverpass(toiletQuery(center)),
      postOverpass(vendingQuery(center)),
    ]);
    const elements = [];
    settled.forEach((r) => {
      if (r.status === "fulfilled") elements.push(...(r.value.elements || []));
    });
    if (!elements.length && settled.some((r) => r.status === "rejected")) {
      const first = settled.find((r) => r.status === "rejected");
      throw first.reason;
    }
    const data = { elements };
    const seen = new Set();
    const food = [];
    const toilets = [];
    const vending = [];
    const conveni = [];

    function remember(item) {
      const key = `${item.lat.toFixed(5)},${item.lng.toFixed(5)},${item.type},${item.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (item.type === "food") food.push(item);
      else if (item.type === "toilet") toilets.push(item);
      else if (item.kind === "conveni") conveni.push(item);
      else vending.push(item);
    }

    (data.elements || []).forEach((el) => {
      const tags = el.tags || {};
      const pos = elementLatLng(el);
      if (!pos) return;
      const dist = Math.round(haversine(center, pos));
      const st = openState(tags);
      const named = poiName(tags);

      if (isFoodAmenity(tags) && dist <= FOOD_RADIUS) {
        if (named && st.open !== false) {
          remember(makeItem(el, pos, dist, {
            name: named,
            category: FOOD_CATEGORY[tags.amenity] || "飲食店",
            type: "food",
            kind: "food",
            open: st.open,
            openText: st.text,
          }));
        }
      }

      if (isToiletPoi(tags) && dist <= TOILET_RADIUS) {
        const toiletName = named
          ? (tags.amenity === "toilets" ? named : `${named}（トイレ）`)
          : "トイレ";
        remember(makeItem(el, pos, dist, {
          name: toiletName,
          category: tags.amenity === "toilets" ? "公衆トイレ" : "施設のトイレ",
          type: "toilet",
          kind: "toilet",
          open: true,
          openText: tags.fee === "yes" ? "有料" : "利用可",
        }));
      }

      if (isDrinksVending(tags) && dist <= VENDING_RADIUS) {
        const coke = isCocaCola(tags);
        const named = poiName(tags);
        const cokeGeneric = !named || /coca-?cola/i.test(named);
        remember(makeItem(el, pos, dist, {
          name: coke && cokeGeneric ? "コカ・コーラ自販機" : (named || "自動販売機"),
          category: coke ? "コカ・コーラ自販機" : "自動販売機",
          type: "vending",
          kind: coke ? "coke" : "vending",
          open: true,
          openText: "飲料自販機",
        }));
      }

      if (isConvenience(tags) && dist <= VENDING_RADIUS && st.open !== false) {
        remember(makeItem(el, pos, dist, {
          name: named || "コンビニ",
          category: "コンビニ（飲料）",
          type: "vending",
          kind: "conveni",
          open: st.open,
          openText: st.open ? "営業中" : st.text,
        }));
      }
    });

    const drinks = pickDrinks(vending, conveni);
    drinks.sort((a, b) => {
      const rank = { coke: 0, vending: 1, conveni: 2 };
      const ra = rank[a.kind] ?? 9, rb = rank[b.kind] ?? 9;
      if (ra !== rb) return ra - rb;
      return a.dist - b.dist;
    });

    return pickFood(food).concat(capByDist(toilets, 20), drinks);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function renderRadarMap(items, center) {
    const card = document.getElementById("radarMapCard");
    const container = document.getElementById("radarMap");
    const title = document.getElementById("radarMapTitle");
    if (!center || !items.length) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const catMax = currentFilter === "vending" ? VENDING_RADIUS
      : currentFilter === "toilet" ? TOILET_RADIUS
      : FOOD_RADIUS;
    const farthest = Math.max(FOOD_RADIUS, ...items.map((i) => i.dist));
    radarRadiusM = Math.min(catMax, Math.max(FOOD_RADIUS, Math.ceil(farthest / 500) * 500));
    if (title) title.textContent = `周辺位置マップ（半径${radarRadiusM >= 1000 ? (radarRadiusM / 1000).toFixed(1) + "km" : radarRadiusM + "m"}）`;

    const Size = 320, cx = 160, cy = 160, rMax = 130;
    const ringM = [radarRadiusM * 0.2, radarRadiusM * 0.6, radarRadiusM];

    let pins = "";
    items.forEach((item) => {
      const dLat = (item.lat - center.lat) * 111000;
      const dLng = (item.lng - center.lng) * 111000 * Math.cos((center.lat * Math.PI) / 180);
      const x = cx + (dLng / radarRadiusM) * rMax;
      const y = cy - (dLat / radarRadiusM) * rMax;
      if (x < 8 || x > Size - 8 || y < 8 || y > Size - 8) return;
      const icon = item.type === "toilet" ? "🚻" : (item.kind === "conveni" ? "🏪" : (item.type === "vending" ? "🥤" : "🍴"));
      const color = item.kind === "coke" ? "#dc2626"
        : item.type === "toilet" ? "#7c3aed"
        : (item.type === "vending" ? "#3b82f6" : "#10b981");
      const mapUrl = `https://www.google.com/maps/search/?api=1&query=${item.lat},${item.lng}`;
      pins += `<g class="radar-pin" transform="translate(${x.toFixed(1)},${y.toFixed(1)})" onclick="window.open('${mapUrl}','_blank')">
        <circle r="14" fill="${color}" opacity="0.2"></circle>
        <text font-size="16" text-anchor="middle" dominant-baseline="central" y="1">${icon}</text>
        <title>${esc(item.name)} (${item.dist}m)</title>
      </g>`;
    });

    const ringLabel = (m) => m >= 1000 ? `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)}km` : `${Math.round(m)}m`;
    const svg = `<svg viewBox="0 0 ${Size} ${Size}" role="img" aria-label="周辺スポットのレーダーマップ">
      <circle cx="${cx}" cy="${cy}" r="${(rMax * 0.2).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3,3" fill="none"></circle>
      <circle cx="${cx}" cy="${cy}" r="${(rMax * 0.6).toFixed(1)}" stroke="var(--border)" stroke-dasharray="3,3" fill="none"></circle>
      <circle cx="${cx}" cy="${cy}" r="${rMax}" stroke="var(--primary)" stroke-width="1.5" fill="none"></circle>
      <line x1="${cx}" y1="${cy - rMax}" x2="${cx}" y2="${cy + rMax}" stroke="var(--border)"></line>
      <line x1="${cx - rMax}" y1="${cy}" x2="${cx + rMax}" y2="${cy}" stroke="var(--border)"></line>
      <text x="${cx}" y="${cy - rMax - 6}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--muted)">N (北)</text>
      <text x="${cx}" y="${cy + rMax + 14}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--muted)">S (南)</text>
      <text x="${cx + rMax + 8}" y="${cy + 3}" text-anchor="start" font-size="10" font-weight="700" fill="var(--muted)">E</text>
      <text x="${cx - rMax - 8}" y="${cy + 3}" text-anchor="end" font-size="10" font-weight="700" fill="var(--muted)">W</text>
      <text x="${cx + 4}" y="${cy - rMax * 0.6 + 10}" font-size="9" fill="var(--muted)">${ringLabel(ringM[1])}</text>
      <text x="${cx + 4}" y="${cy - rMax + 10}" font-size="9" fill="var(--muted)">${ringLabel(ringM[2])}</text>
      ${pins}
      <circle cx="${cx}" cy="${cy}" r="7" fill="var(--danger)"></circle>
      <circle cx="${cx}" cy="${cy}" r="12" fill="var(--danger)" opacity="0.3"></circle>
    </svg>`;
    container.innerHTML = svg;
  }

  function distText(d) {
    return d < 1000 ? `${d}m` : `${(d / 1000).toFixed(1)}km`;
  }

  function emptyMessage() {
    if (currentFilter === "toilet") return "近くにトイレは見つかりませんでした。場所を変えて「この場所で更新」を試してください。";
    if (currentFilter === "vending") return "近くに飲料自販機は見つかりませんでした。場所を変えて「この場所で更新」を試してください。";
    return "近くで開店中の飲食店は見つかりませんでした。場所を変えて「この場所で更新」を試してください。";
  }

  function renderList(shops) {
    const list = document.getElementById("gourmetList");
    if (!shops.length) {
      list.innerHTML = `<div class="empty">${emptyMessage()}</div>`;
      return;
    }
    list.innerHTML = shops.map((s) => {
      let badge;
      if (s.kind === "coke") badge = `<span class="badge badge-coke">コカ・コーラ</span>`;
      else if (s.kind === "conveni") badge = `<span class="badge badge-conveni">コンビニ</span>`;
      else if (s.type === "vending") badge = `<span class="badge badge-vending">自販機</span>`;
      else if (s.type === "toilet") badge = `<span class="badge badge-toilet">トイレ</span>`;
      else if (s.open) badge = `<span class="badge badge-open">営業中</span>`;
      else badge = `<span class="badge badge-unknown">${esc(s.openText)}</span>`;
      const icon = s.type === "toilet" ? "🚻" : (s.kind === "conveni" ? "🏪" : (s.type === "vending" ? "🥤" : "🍴"));
      const mapUrl = `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}`;
      return `<a class="shop" href="${mapUrl}" target="_blank" rel="noopener">
        <div class="shop-main">
          <div class="shop-name">${icon} ${esc(s.name)}</div>
          <div class="shop-meta">${esc(s.category)}　${badge}</div>
        </div>
        <div class="shop-dist">${distText(s.dist)}</div>
      </a>`;
    }).join("");
  }

  function applyFilter() {
    const filtered = allItems.filter((item) => item.type === currentFilter);
    renderList(filtered);
    renderRadarMap(filtered, lastLatLng);
  }

  async function search() {
    if (!navigator.onLine) {
      pendingRetry = true;
      setStatus("オフラインです。電波が戻ると自動で周辺施設を探します。");
      return;
    }
    setStatus("現在地を取得しています…");
    try {
      const center = await getPosition();
      lastLatLng = center;
      setStatus("近くのグルメ・トイレ・自販機を探しています…");
      allItems = await fetchNearby(center);
      applyFilter();
      const fCount = allItems.filter((i) => i.type === "food").length;
      const tCount = allItems.filter((i) => i.type === "toilet").length;
      const vCount = allItems.filter((i) => i.kind === "coke" || i.kind === "vending").length;
      const cCount = allItems.filter((i) => i.kind === "conveni").length;
      const drinkNote = cCount
        ? `自販機 ${vCount + cCount}件（自販機 ${vCount} / コンビニ ${cCount}）`
        : `自販機 ${vCount}件`;
      setStatus(`グルメ ${fCount}件 / トイレ ${tCount}件 / ${drinkNote}`);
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
