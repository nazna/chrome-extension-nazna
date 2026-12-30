# chrome-extension-nazna

> nazna's chrome extension

日常のブラウジング用ユーティリティを 1 つの Manifest V3 拡張機能（`nazna`、Chrome 123 以降対応）にまとめた個人用 Chrome 拡張機能です。

## 機能

1. **Amazon URL Shortener** (`rules/amazon-shortener.json`, `src/content/amazon-url-cleaner.js`)
   - `https://www.amazon.co.jp/.../dp/<ASIN>...`（パス接頭辞や末尾のパス・クエリを含む URL）を `https://www.amazon.co.jp/dp/<ASIN>` にリダイレクトします。
   - ページ読み込み後に Amazon のクライアント側 `history.replaceState` / `pushState` で付与される `?th=`・`?psc=` やトラッキング・`/ref=` パスも `https://www.amazon.co.jp/*` 上で自動的に除去します。
2. **X URL Shortener** (`rules/x-shortener.json`, `src/content/x-url-cleaner.js`)
   - X（旧 Twitter）のポスト URL（`https://x.com/<user>/status/<id>?Ob=...&s=09` など）からクエリパラメータや末尾のスラッシュを除去し、`https://x.com/<user>/status/<id>`（`/photo/1` などのサブパスがある場合はサブパスを保持）にリダイレクトします。
   - `twitter.com`・`mobile.x.com`・`www.x.com`・`http://` や `/statuses/`・`/i/web/status/` 形式も `https://x.com/.../status/<id>` に正規化します。
   - X の SPA 遷移（`history.replaceState` / `pushState`）で付与されたクエリパラメータや末尾スラッシュも `https://x.com/*` 上で自動的に除去します。
3. **URL Normalizer** (`rules/url-normalizer.json`)
   - メインフレーム遷移時にトラッキング用クエリパラメータ（`srsltid`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id`, `utm_source_platform`, `utm_creative_format`, `utm_marketing_tactic`, `fbclid`）を除去します。
   - `amazon.co.jp` のメインフレーム遷移時に Amazon 固有の `th`・`psc` クエリパラメータを除去します。
4. **Alt+Enter Send** (`src/content/alt-enter-send.js`)
   - Gemini・Muse・Discord で `Enter` を改行、`Alt+Enter` を送信に割り当てます。
5. **Copy Link (Title + Canonical)**（ポップアップ & コンテキストメニュー）
   - ページの `og:title`（未設定・空の場合はトリムした `document.title`、さらに空の場合は `location.href` にフォールバック）と `link[rel~="canonical"]`（ページ基準で相対 URL を解決し、未設定・不正・認証情報付き・非 HTTP(S) の場合は `location.href` にフォールバック）を以下の両形式でコピーします。
     - `text/html`: `<a href="...">...</a>`（HTML エスケープ済み）
     - `text/plain`: `[title](url)`（タイトル中の改行をスペースに畳み込み `\`・`[`・`]` をエスケープ、URL 中の `(`・`)`・`<`・`>` をパーセントエンコード済み）
6. **Replace URL with Canonical**（ポップアップ & コンテキストメニュー）
   - 同一オリジンの `link[rel~="canonical"]` を使って `history.replaceState` でアドレスバーの URL を置換します（非 HTTP(S) や認証情報を含む URL は拒否します）。
7. **Joho Todai Hide Login Prompt** (`src/content/joho-todai-hide-login.css`)
   - `https://joho-todai.com/*` で右上に表示されるログイン促進ダイアログ（`#auth-nudge`）を CSS で非表示にします。

## 権限と安全性

- `declarativeNetRequestWithHostAccess` + `host_permissions`（`https://*/*`, `http://*/*`）: `URL Normalizer`・`Amazon URL Shortener`・`X URL Shortener` のリダイレクトルールに必要です。`file://` などの非 HTTP(S) スキームは対象外です。
- `scripting` + `activeTab`: ポップアップまたはコンテキストメニューから実行したときのみ、正規 URL 関連のアクションを実行します。なお、全サイトでの URL 正規化のために `host_permissions`（`https://*/*`, `http://*/*`）を併せて宣言しているため、Chrome 上の権限境界としては `activeTab` 単体ではなく HTTP/HTTPS タブ全体に対して `chrome.scripting` によるスクリプト注入が許可されます。
- `contextMenus`: `http://` および `https://` ページの右クリックメニューに 2 つのオンデマンドアクションを追加します。
- `offscreen` + `clipboardWrite`: コンテキストメニューからの実行時（およびポップアップ実行時のフォールバック時）に、`text/html` と `text/plain` のクリップボード書き込みを確実に行うために使用します。
- `tabs`・`history`・`cookies`・`webRequest` 権限は使用しておらず、全サイト常駐の `<all_urls>` コンテンツスクリプトも持ちません。

## 使い方

### ローカルから読み込む（パッケージ化されていない拡張機能）

1. `chrome://extensions` を開く
2. **デベロッパー モード** を有効にする
3. **パッケージ化されていない拡張機能を読み込む** をクリックし、このリポジトリのディレクトリを選択する

### GitHub Releases から導入する

1. [GitHub Releases](https://github.com/nazna/chrome-extension-nazna/releases) から `chrome-extension-nazna.zip` をダウンロードする
2. ZIP アーカイブを展開する
3. `chrome://extensions` を開き、展開したディレクトリを読み込む

## 開発

Lint とフォーマットは TypeScript 設定ファイル（`oxlint.config.ts` と `oxfmt.config.ts`）で構成されています。GitHub Actions ワークフローは [arbitre](https://arbitre.jdx.dev/)（`.github/arbitre.yaml`、`mise.toml` で管理）で Lint およびセキュリティチェックを行います。

```sh
npm install
npm test
npm run lint
npm run lint:workflow
npm run format:check
npm run build
```

設定済みのクールダウンポリシーに従って、SHA ピン留めされた GitHub Actions を確認・更新するには以下を実行します。

```sh
arbitre update --diff
arbitre update --apply
```

## リリース

```sh
npm run release
```
