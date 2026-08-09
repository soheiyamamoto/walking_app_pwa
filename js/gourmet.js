// gourmet.js — 周辺グルメ提案（仕様3.2）
//  検索範囲: 半径500m / 抽出: いま営業中 / 通信量: テキストのみ・距離順
//  オンライン時のみ動作。オフライン時は待機し、復帰時に自動再取得。
const Gourmet = (() => {
  const RADIUS = 500;
  const ENDPOINT = "https://overpass-api.de/api/interpreter";
  let lastLatLng = null;     // 最後に検索した座標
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
  };

  // --- 軽量 opening_hours パーサ（外部依存なし） ---
  // OSMで多い書式に対応：24/7 / "Mo-Fr 09:00-17:00; Sa 10:00-14:00" / 複数時間帯 / 深夜跨ぎ / off
  // 解釈できない書式は null（=不明）を返し、店舗は除外せず「営業時間不明」と表示する。
  const WD = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };
  const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  function daySelMatch(sel, day) {
    if (sel.includes("-")) {
      const [a, b] = sel.split("-").map((x) => WD[x]);
      if (a == null || b == null) return false;
      return a <= b ? day >= a && day <= b : day >= a || day <= b; // 週跨ぎ対応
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
      if (!rule || /^(PH|SH)\b/i.test(rule)) continue; // 祝日・学休日ルールは対象外
      const wdMatch = rule.match(/^([A-Za-z]{2}(?:[-,][A-Za-z]{2})*)/);
      let appliesDay = true, hadWd = false;
      if (wdMatch && WD[wdMatch[1].slice(0, 2)] !== undefined) {
        hadWd = true;
        appliesDay = wdMatch[1].split(",").some((p) => daySelMatch(p, day));
      }
      if (!appliesDay) continue;
      if (/\b(off|closed)\b/i.test(rule)) { known = true; continue; } // この曜日は休み
      const times = rule.match(/\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}/g);
      if (times) {
        known = true;
        for (const tr of times) {
          let [a, b] = tr.split("-").map((x) => toMin(x.trim()));
          if (b === 0) b = 1440;
          if (b <= a) { if (mins >= a || mins < b) open = true; } // 深夜跨ぎ
          else if (mins >= a && mins < b) open = true;
        }
      }
    }
    return known ? open : null;
  }

  // opening_hours タグから「いま営業中か」を判定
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
      `);out body center;`;
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "data=" + encodeURIComponent(q),
    });
    if (!res.ok) throw new Error("検索に失敗しました（時間をおいて再度お試しください）");
    const data = await res.json();
    return (data.elements || [])
      .filter((el) => el.tags && el.tags.name)
      .map((el) => {
        // Overpassのノードは経度を lon で返す（way/relation は center.lat/lon）
        const lat = el.lat != null ? el.lat : (el.center && el.center.lat);
        const lng = el.lon != null ? el.lon : (el.center && el.center.lon);
        const dist = Math.round(haversine(center, { lat, lng }));
        const st = openState(el.tags);
        return {
          name: el.tags.name,
          category: CATEGORY[el.tags.amenity] || "飲食店",
          dist,
          open: st.open,
          openText: st.text,
          lat, lng,
        };
      })
      .filter((s) => s.dist <= RADIUS)
      .filter((s) => s.open !== false)          // 営業時間外は除外。営業中・不明は表示
      .sort((a, b) => a.dist - b.dist);
  }

  function render(shops) {
    const list = document.getElementById("gourmetList");
    if (!shops.length) {
      list.innerHTML = `<div class="empty">半径500m以内に、いま営業中のお店は見つかりませんでした。</div>`;
      return;
    }
    list.innerHTML = shops.map((s) => {
      const distText = s.dist < 1000 ? `${s.dist}m` : `${(s.dist / 1000).toFixed(1)}km`;
      const badge = s.open
        ? `<span class="badge badge-open">営業中</span>`
        : `<span class="badge badge-unknown">${s.openText}</span>`;
      const mapUrl = `https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lng}#map=18/${s.lat}/${s.lng}`;
      return `<a class="shop" href="${mapUrl}" target="_blank" rel="noopener">
        <div class="shop-main">
          <div class="shop-name">${s.name}</div>
          <div class="shop-meta">${s.category}　${badge}</div>
        </div>
        <div class="shop-dist">${distText}</div>
      </a>`;
    }).join("");
  }

  async function search() {
    if (!navigator.onLine) {
      pendingRetry = true;
      setStatus("オフラインです。電波が戻ると自動でお店を探します。");
      return;
    }
    setStatus("現在地を取得しています…");
    try {
      const center = await getPosition();
      lastLatLng = center;
      setStatus("近くのお店を探しています…");
      const shops = await fetchNearby(center);
      render(shops);
      setStatus(`半径500m以内：${shops.length}件`);
      document.getElementById("gourmetHere").hidden = false;
      pendingRetry = false;
    } catch (e) {
      setStatus(e && e.message ? e.message : "取得に失敗しました。位置情報の許可をご確認ください。");
    }
  }

  // オンライン復帰時に待機していた検索を自動実行（仕様3.2/4.1）
  function onOnline() {
    if (pendingRetry) { setStatus("オンラインに復帰。再検索します…"); search(); }
  }

  function init() {
    document.getElementById("gourmetSearch").addEventListener("click", search);
    document.getElementById("gourmetHere").addEventListener("click", search);
  }

  return { init, onOnline };
})();
