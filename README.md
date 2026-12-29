# chrome-extension-nazna

> nazna's chrome extension

## Features

1. **Amazon URL Shortener** (`rules/amazon-shortener.json`)
   - Redirects `https://www.amazon.co.jp/.../dp/<ASIN>...` (with path prefixes or trailing path/query segments) to `https://www.amazon.co.jp/dp/<ASIN>`.
2. **URL Normalizer** (`rules/url-normalizer.json`)
   - Strips tracking query parameters (`srsltid`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id`, `utm_source_platform`, `utm_creative_format`, `utm_marketing_tactic`, `fbclid`) on main-frame navigations.
   - Strips Amazon's `th` query parameter on `amazon.co.jp` main-frame navigations.
3. **Alt+Enter Send** (`src/content/alt-enter-send.js`)
   - Uses `Enter` for newline and `Alt+Enter` to send on Gemini, Muse, and Discord.
4. **Copy Link (Title + Canonical)** (Popup & Context Menu)
   - Copies the page's `og:title` (falling back to trimmed `document.title`, then `location.href`) and `link[rel~="canonical"]` (resolved relative to the page and falling back to `location.href` for missing, invalid, credential-bearing, or non-HTTP(S) URLs) as both:
     - `text/html`: `<a href="...">...</a>` (HTML-escaped)
     - `text/plain`: `[title](url)` (newlines collapsed, Markdown `\`, `[`, `]` escaped in title, and `(`, `)`, `<`, `>` percent-encoded in URL)
5. **Replace URL with Canonical** (Popup & Context Menu)
   - Replaces the address bar URL with same-origin `link[rel~="canonical"]` via `history.replaceState` (rejecting non-HTTP(S) or credential-bearing URLs).

## How to Use

### From GitHub Releases

1. Download `chrome-extension-nazna.zip` from GitHub Releases
2. Unzip the archive
3. Open `chrome://extensions` and load the extracted directory

## Development

```sh
npm install
npm run test
npm run lint
npm run lint:workflow
npm run format:check
npm run build
```

To check or update SHA-pinned GitHub Actions with the configured cooldown policy:

```sh
arbitre update --diff
arbitre update --apply
```

## Release

```sh
npm run release
```
