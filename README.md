# Apex.InstaDownloader

A classic, fast-response Instagram downloader for **Reels**, **Videos**, **Photos**, **Carousels**, and **HD Profile Pictures** built with zero external runtime dependencies on Node.js.

## Key Performance Features

- **Parallel Multi-Strategy Extraction** (`src/lib/instagram.js`): Concurrently queries Instagram embed GraphQL (`contextJSON`), high-res `srcset` DOM fallback, crawler OpenGraph metadata, and optional session APIs so metadata and media URLs resolve in a single round-trip.
- **In-Memory LRU Cache + Request Coalescing** (`src/lib/cache.js`): Repeat requests resolve in `< 2 ms` (`X-Cache: HIT`), and concurrent duplicate requests share one upstream fetch (`COALESCED`).
- **Zero-Buffer Streaming Proxy** (`src/lib/proxy.js`): Streams media bytes directly from Instagram/Meta CDNs with HTTP `206` byte-range seeking and SSRF domain allowlisting (`*.cdninstagram.com`, `*.fbcdn.net`, `*.instagram.com`).
- **One-Click Carousel `.zip` Archive** (`src/lib/zip.js`): Packs multi-slide carousels concurrently using zero-overhead `STORE` PKZIP streaming.
- **Instant Frontend** (`public/`): Brotli/Gzip pre-compressed static assets, auto-fetch on paste, keyboard shortcuts (`/` to focus, `Esc` to clear), local history, and adaptive light/dark theme.

## Quick Start

```bash
npm start
```

Then open [http://127.0.0.1:3000](http://127.0.0.1:3000).

### Development Mode (auto-reloads server & static assets)

```bash
npm run dev
```

### Run Tests (Unit + Live Integration)

```bash
npm test
```

### Optional Environment Variables

- `PORT`: Server port (default `3000`)
- `HOST`: Bind address (default `127.0.0.1`)
- `IG_SESSION_ID`: Optional Instagram `sessionid` cookie for Stories, Highlights, and higher-resolution authenticated API access. Users can also supply a tab-scoped session cookie in the UI **Settings** dialog.
