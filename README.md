# 歩行練習サポート（PWA版）

「行橋〜別府 100キロウォーク」の練習をサポートする **Webアプリ（PWA）** です。
GitHub Pages で公開し、**URLを共有するだけ**で仲間がそのまま使えます（インストール・登録不要）。

> 使い方の説明書は [つかいかた.md](つかいかた.md)（非エンジニア向け）を参照してください。

---

## 特徴

- **配布はURLだけ**：App Store審査もTestFlightも不要。リンクを送るだけ。
- **オフラインに強い**：一度開けば、電波の無い山間部でも歩行記録が動作（Service Worker＋IndexedDB）。
- **省電力・低通信**：外部ライブラリ最小、画像読み込みなし、常時通信なし。
- **大きく押しやすいUI**：歩行中は一時停止・再開を画面下の大きな主ボタンにし、終了は目立たない副ボタン。
- **がんばりが残る**：連続日数・最長記録・今月の距離とカレンダー。ストップ後にサマリ表示。

## 機能

| タブ | 内容 | 仕様書 |
|---|---|---|
| ダッシュボード | GPSで距離・時間を記録（歩き中は片手操作用に畳む）／一時停止は確認なし・ストップは確認あり／連続日数・月間カレンダー／歩数手入力／カロリー／100km進捗／7日グラフ | 3.1, 4.1 |
| 周辺を探す | グルメ（開店中の飲食店・半径500m）／トイレ／飲料自販機（足りなければコンビニ）。タブごとにカテゴリ分離。Overpass API | 3.2 |

### ネイティブ版（`../walking_app/`）との違い
- HealthKit はWeb非対応 → **アプリ内GPS記録＋歩数手入力**に変更。
- Google Places（要APIキー）→ **Overpass API（OpenStreetMap・キー不要）** に変更。
  公開リポジトリにAPIキーを置かずに済む。
- 仕様3.3「ワンタップ状況記録」は要望により**非搭載**（2タブ構成）。

## 技術構成

- HTML / CSS / バニラJavaScript（フレームワーク無し・**外部CDN依存ゼロ**）
- Service Worker（`sw.js`）＋ IndexedDB（`js/db.js`）
- 営業中判定は `js/gourmet.js` 内の軽量パーサで実装（OSMの主要な opening_hours 書式に対応。
  グルメは開店中を優先し、開店中が0件のときだけ「営業時間不明」を表示。営業時間外・自販機・トイレはグルメに出さない）

```
walking_app_pwa/
├─ index.html        画面（2タブ＋初回ヘルプ）
├─ manifest.webmanifest
├─ sw.js             オフライン用キャッシュ
├─ css/style.css
├─ js/{db,tracker,dashboard,gourmet,app}.js
├─ icons/            PWAアイコン各サイズ
├─ つかいかた.md     利用者向け説明書
└─ README.md
```

## ローカルで試す

```bash
cd walking_app_pwa
python3 -m http.server 8080
# ブラウザで http://localhost:8080 を開く
```

> 位置情報・Service Worker は `https` か `localhost` でのみ動作します。
> GitHub Pages は https のため本番では問題ありません。

## GitHub Pages で公開する手順

1. GitHubで新しいリポジトリを作成（例：`walking-app`）。
2. この `walking_app_pwa/` の中身をリポジトリ直下に push。
   ```bash
   git init
   git add .
   git commit -m "歩行練習サポートPWA"
   git branch -M main
   git remote add origin https://github.com/<ユーザー名>/walking-app.git
   git push -u origin main
   ```
3. リポジトリの **Settings → Pages** を開く。
4. **Build and deployment → Source** を「Deploy from a branch」、**Branch** を `main` / `(root)` に設定して Save。
5. 数十秒後に表示される **公開URL**（`https://<ユーザー名>.github.io/walking-app/`）を仲間に共有。

仲間はそのURLをスマホで開き、必要なら「ホーム画面に追加」するだけで使えます。

## 注意

- 営業時間はOpenStreetMapの提供データに基づく**目安**です（アプリ内にも注記)。
- Overpass APIは公共の無料サービスです。仲間内での利用なら十分ですが、過度な連続検索は控えめに。
