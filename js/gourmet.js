// gourmet.js — 周辺施設提案（グルメ・自動販売機・公衆トイレ）
//  検索範囲: 半径500m / 通信量: テキストのみ・距離順
//  オンライン時のみ動作。オフライン時は待機し、復帰時に自動再取得。
const Gourmet = (() => {
  const RADIUS = 500;
  // Overpass API ミラーサーバー一覧（406/429/通信エラー時の自動フォールバック用）
  const ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.nchc.org.tw/api/interpreter"
  ];
  let lastLatLng = null;     // 最後に検索した座標
  let pendingRetry = false;  // オフラインで待機中か
  let currentCategory = "gourmet"; // 現在選択中のカテゴリ
  const cachedResults = { gourmet: null, vending: null, toilet: null };

  function haversine(a, b) {
    const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  const setStatus = (t) => {
    const el = document.getElementById("gourmetStatus");
    if (el) el.textContent = t;
  };

  const CATEGORY_MAP = {
    restaurant: "レストラン", cafe: "カフェ", fast_food: "ファストフード",
  };

  // --- opening_hours パーサ ---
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

  const CONFIG = {
    gourmet: {
      name: "グルメ",
      title: "いま近くで営業中のお店",
      hint: "現在地から半径500m以内で、いま営業している飲食店を探します。",
      note: "※ 営業時間はOpenStreetMapの提供データに基づく目安です。実際の営業状況は店舗にご確認ください。",
      emptyText: "半径500m以内に、いま営業中のお店は見つかりませんでした。",
      buildQuery: (lat, lng) => `[out:json][timeout:25];(node["amenity"~"^(restaurant|cafe|fast_food)$"](around:${RADIUS},${lat},${lng});way["amenity"~"^(restaurant|cafe|fast_food)$"](around:${RADIUS},${lat},${lng}););out body center;`,
      parse: (el, dist) => {
        if (!el.tags || !el.tags.name) return null;
        const st = openState(el.tags);
        if (st.open === false) return null;
        return {
          name: el.tags.name,
          category: CATEGORY_MAP[el.tags.amenity] || "飲食店",
          dist,
          badge: st.open
            ? `<span class="badge badge-open">営業中</span>`
            : `<span class="badge badge-unknown">${st.text}</span>`,
          lat: el.lat != null ? el.lat : (el.center && el.center.lat),
          lng: el.lon != null ? el.lon : (el.center && el.center.lon),
        };
      }
    },
    vending: {
      name: "自販機",
      title: "近くの自動販売機",
      hint: "現在地から半径500m以内の自動販売機を探します。",
      note: "※ 自動販売機情報はOpenStreetMapの提供データに基づく目安です。設置・稼働状況は現地でご確認ください。",
      emptyText: "半径500m以内に自動販売機は見つかりませんでした。",
      buildQuery: (lat, lng) => `[out:json][timeout:25];(node["amenity"="vending_machine"](around:${RADIUS},${lat},${lng}););out body;`,
      parse: (el, dist) => {
        const tags = el.tags || {};
        const name = tags.name || "自動販売機";
        let typeText = "自動販売機";
        if (tags.vending === "drinks") typeText = "飲料自販機";
        else if (tags.vending) typeText = `自販機 (${tags.vending})`;
        return {
          name,
          category: typeText,
          dist,
          badge: `<span class="badge badge-vending">自販機</span>`,
          lat: el.lat != null ? el.lat : (el.center && el.center.lat),
          lng: el.lon != null ? el.lon : (el.center && el.center.lon),
        };
      }
    },
    toilet: {
      name: "トイレ",
      title: "近くの公衆トイレ",
      hint: "現在地から半径500m以内の公衆トイレを探します。",
      note: "※ トイレ情報はOpenStreetMapの提供データに基づく目安です。設置・利用可否状況は現地でご確認ください。",
      emptyText: "半径500m以内に公衆トイレは見つかりませんでした。",
      buildQuery: (lat, lng) => `[out:json][timeout:25];(node["amenity"="toilets"](around:${RADIUS},${lat},${lng}););out body;`,
      parse: (el, dist) => {
        const tags = el.tags || {};
        const name = tags.name || "公衆トイレ";
        let wcBadge = "";
        if (tags.wheelchair === "yes") {
          wcBadge = `<span class="badge badge-wheelchair">♿ 車椅子可</span>`;
        } else if (tags.wheelchair === "limited") {
          wcBadge = `<span class="badge badge-unknown">♿ 制限あり</span>`;
        }
        const mainBadge = `<span class="badge badge-toilet">トイレ</span>`;
        return {
          name,
          category: "公衆トイレ",
          dist,
          badge: (mainBadge + " " + wcBadge).trim(),
          lat: el.lat != null ? el.lat : (el.center && el.center.lat),
          lng: el.lon != null ? el.lon : (el.center && el.center.lon),
        };
      }
    }
  };

  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!("geolocation" in navigator)) return reject(new Error("お使いの端末・ブラウザでは位置情報（GPS）がサポートされていません。"));
      
      const tryGet = (highAcc) => {
        navigator.geolocation.getCurrentPosition(
          (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
          (e) => {
            if (highAcc) {
              tryGet(false);
            } else {
              let msg = "位置情報の取得に失敗しました。";
              if (e.code === e.PERMISSION_DENIED) msg = "位置情報の利用が許可されていません。ブラウザの設定で位置情報を許可してください。";
              else if (e.code === e.POSITION_UNAVAILABLE) msg = "現在地を取得できませんでした。電波やGPSの状態をご確認ください。";
              else if (e.code === e.TIMEOUT) msg = "位置情報の取得がタイムアウトしました。再度お試しください。";
              reject(new Error(msg));
            }
          },
          { enableHighAccuracy: highAcc, timeout: highAcc ? 10000 : 15000, maximumAge: 30000 }
        );
      };
      
      tryGet(true);
    });
  }

  // GET リクエスト＆マルチ・エンドポイント・フォールバック対応
  async function fetchNearby(center, catKey) {
    const cfg = CONFIG[catKey] || CONFIG.gourmet;
    const q = cfg.buildQuery(center.lat, center.lng);
    const queryUrl = "?data=" + encodeURIComponent(q);

    let lastError = null;
    for (const endpoint of ENDPOINTS) {
      try {
        const res = await fetch(endpoint + queryUrl, {
          method: "GET",
          headers: { "Accept": "application/json" }
        });
        if (!res.ok) continue;
        const data = await res.json();
        return (data.elements || [])
          .map((el) => {
            const lat = el.lat != null ? el.lat : (el.center && el.center.lat);
            const lng = el.lon != null ? el.lon : (el.center && el.center.lon);
            if (lat == null || lng == null) return null;
            const dist = Math.round(haversine(center, { lat, lng }));
            return cfg.parse(el, dist);
          })
          .filter((s) => s != null && s.dist <= RADIUS)
          .sort((a, b) => a.dist - b.dist);
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error("Overpass APIサーバーとの通信に失敗しました。時間をおいて再度お試しください。");
  }

  function render(items, catKey) {
    const cfg = CONFIG[catKey] || CONFIG.gourmet;
    const list = document.getElementById("gourmetList");
    if (!list) return;

    if (!items || !items.length) {
      list.innerHTML = `<div class="empty">${cfg.emptyText}</div>`;
      return;
    }
    list.innerHTML = items.map((s) => {
      const distText = s.dist < 1000 ? `${s.dist}m` : `${(s.dist / 1000).toFixed(1)}km`;
      const mapUrl = `https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lng}#map=18/${s.lat}/${s.lng}`;
      return `<a class="shop" href="${mapUrl}" target="_blank" rel="noopener">
        <div class="shop-main">
          <div class="shop-name">${s.name}</div>
          <div class="shop-meta">${s.category}　${s.badge}</div>
        </div>
        <div class="shop-dist">${distText}</div>
      </a>`;
    }).join("");
  }

  function updateCardText(catKey) {
    const cfg = CONFIG[catKey] || CONFIG.gourmet;
    const titleEl = document.getElementById("poiTitle");
    const hintEl = document.getElementById("poiHint");
    const noteEl = document.getElementById("poiNote");
    if (titleEl) titleEl.textContent = cfg.title;
    if (hintEl) hintEl.textContent = cfg.hint;
    if (noteEl) noteEl.textContent = cfg.note;
  }

  async function search(forceFetch = false) {
    if (!navigator.onLine) {
      pendingRetry = true;
      setStatus("オフラインです。電波が戻ると自動で再検索します。");
      return;
    }
    const cfg = CONFIG[currentCategory];
    updateCardText(currentCategory);

    if (!forceFetch && lastLatLng && cachedResults[currentCategory] !== null) {
      render(cachedResults[currentCategory], currentCategory);
      setStatus(`半径500m以内：${cachedResults[currentCategory].length}件`);
      return;
    }

    setStatus("現在地を取得しています…");
    const list = document.getElementById("gourmetList");
    if (list) list.innerHTML = `<div class="empty">位置情報を取得し、周辺の${cfg.name}を検索中…</div>`;

    try {
      const center = await getPosition();
      lastLatLng = center;
      setStatus(`近くの${cfg.name}を探しています…`);
      const items = await fetchNearby(center, currentCategory);
      cachedResults[currentCategory] = items;
      render(items, currentCategory);
      setStatus(`半径500m以内：${items.length}件`);
      const hereBtn = document.getElementById("gourmetHere");
      if (hereBtn) hereBtn.hidden = false;
      pendingRetry = false;
    } catch (e) {
      const errMsg = e && e.message ? e.message : "取得に失敗しました。位置情報の許可をご確認ください。";
      setStatus(errMsg);
      if (list) list.innerHTML = `<div class="empty">${errMsg}</div>`;
    }
  }

  function switchCategory(catKey) {
    if (!CONFIG[catKey]) return;
    currentCategory = catKey;
    
    document.querySelectorAll(".category-btn").forEach((btn) => {
      const active = btn.dataset.category === catKey;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    updateCardText(catKey);

    if (cachedResults[catKey] !== null) {
      render(cachedResults[catKey], catKey);
      setStatus(`半径500m以内：${cachedResults[catKey].length}件`);
    } else if (lastLatLng) {
      search(true);
    } else {
      const list = document.getElementById("gourmetList");
      if (list) list.innerHTML = `<div class="empty">「現在地で探す」を押すと、近くの${CONFIG[catKey].name}を検索します。</div>`;
      setStatus("");
    }
  }

  function onOnline() {
    if (pendingRetry) {
      setStatus("オンラインに復帰。再検索します…");
      search(true);
    }
  }

  function init() {
    const searchBtn = document.getElementById("gourmetSearch");
    const hereBtn = document.getElementById("gourmetHere");
    if (searchBtn) searchBtn.addEventListener("click", () => search(true));
    if (hereBtn) hereBtn.addEventListener("click", () => search(true));

    document.querySelectorAll(".category-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchCategory(btn.dataset.category));
    });
  }

  return { init, onOnline };
})();
