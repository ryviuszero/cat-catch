# Architecture

## Stack

| Layer | Technology | Role |
| --- | --- | --- |
| Extension Runtime | Manifest V3 (Chrome 109+ / Edge) + MV2 compat (`manifest.firefox.json`) | Unpacked vanilla JS extension (`sourceType: "script"`) |
| Background Service Worker | `js/background.js`, `js/init.js`, `js/function.js`, `js/hls-topology.js`, `js/offscreen.background.js`, `js/video-float.background.js`, `js/ump.background.js` | `webRequest` sniffing, M3U8 topology folding, `declarativeNetRequest` 4-namespace header rules, `MediaData_<tabId>` session state |
| Offscreen Media Worker | `offscreen.html` + `js/offscreen.js` + `js/remuxer.js` (`chrome.offscreen`) | Silent 1-click background Master/Media M3U8 & dual-track downloading, WebCrypto AES-128 decryption, Mediabunny MP4 muxing, OPFS staging |
| Page Scripts | `js/content-script.js`, `js/video-float-loader.js` + lazy `js/video-float.js` (`ISOLATED`), `catch-script/*.js` (`MAIN`) | DOM `<video>` binding, zero-request thumbnail capture, on-demand floating UI, XHR/Fetch/SubtleCrypto/MSE/UMP hooks |
| UI Pages | `popup.html`, `preview.html`, `m3u8.html`, `mpd.html`, `downloader.html`, `options.html` | Vanilla HTML/CSS + jQuery (`lib/jquery.min.js`) + `lib/hls.min.js` |
| Media & Muxing Libraries | `lib/` (`mediabunny.min.js`, `m3u8-parser.min.js`, `hls.min.js`, `mpd-parser.min.js`) | Lossless MPEG-TS / fMP4 / WebM demuxing & fast-start MP4/M4A/MKV muxing offline |
| Test Harness | `tests/run.js` + `tests/lib/harness.js` (Node 18+ & local Chrome via CDP) | End-to-end browser extension regression suite |

## System Boundaries

- `js/` - Extension privileged scripts (Service Worker, Offscreen worker, popup/parser page controllers, isolated content scripts).
- `catch-script/` - Untrusted `MAIN` world page-injected scripts (`search.js`, `catch.js`, `ump.js`, `recorder.js`, `webrtc.js`). Must communicate with `js/content-script.js` strictly via validated `window.postMessage`.
- `lib/` - Third-party prebuilt UMD/CJS browser libraries (excluded from ESLint; documented in `lib/third-party-libraries.md`).
- `css/` & `img/` - Shared theme tokens (`css/public.css`), page styles, and light/dark icon assets.
- `_locales/` & `tools/sync-locales.js` - Chrome i18n message catalogs across 11 locales.
- `tests/` - Local HTTP fixture server and Chrome E2E test cases.

## Storage Model

- **`chrome.storage.sync`**: User settings and filter rules defined in `G.OptionLists` (`js/init.js`). Keep payloads compact (`< 8 KB` per item).
- **`chrome.storage.session`** (fallback `chrome.storage.local` on Firefox): Ephemeral per-tab sniffed resource catalogs, M3U8 topology maps, and tab feature flags (`featMobileTabId`, `featAutoDownTabId`).
- **`chrome.storage.local`**: Parser preferences (`thread`, `M3u8HideDownloadedSegments`) and resumable segment metadata.
- **OPFS (`navigator.storage.getDirectory()`)**: Temporary disk-backed staging files for streaming MP4 muxing; files must be deleted immediately after `chrome.downloads` completes or aborts.

## Auth and Access Model

- Captured `Referer`, `Origin`, `Cookie`, and custom auth headers (`Authorization`, `X-*`, tokens) remain inside extension privileged contexts (`background.js`, `offscreen.js`, `m3u8.js`, `downloader.js`) and are **never** exposed back to page DOM (`videoFloatGetData` strips headers/cookies before replying to content scripts).
- Header injection for protected streams uses `chrome.declarativeNetRequest.updateSessionRules` scoped to specific `tabIds` or `initiatorDomains` (`chrome.runtime.id`).

## Background Work

- `js/background.js` runs as an event-driven MV3 Service Worker using `chrome.alarms` (`clear`, `nowClear`, `save`) for cleanup and debounced persistence.
- Long-running background downloads and MP4 transmuxing run inside a singleton `chrome.offscreen` document that auto-closes after idle timeout when its task queue empties.

## Invariants

1. **Zero external service dependency for core muxing/saving**: Downloading or muxing `.ts` / `fMP4` to `.mp4` must never require network access to `ffmpeg.bmmmd.com`, `stream.bmmmd.com`, or `94cat.com`.
2. **Sequential muxing order**: Multi-threaded segment downloads may finish out of order, but packets/segments fed into any stateful transmuxer or stream writer must strictly follow segment index order (`0, 1, 2, ...`) with bounded in-memory lookahead.
3. **Partitioned DNR rule IDs**: `declarativeNetRequest` session rules must use non-overlapping ID ranges per subsystem (Mobile UA, Preview headers, Downloader/Offscreen headers) so concurrent operations never overwrite or delete another feature's rules.
4. **No unescaped page data in HTML**: Page titles, URLs, MIME types, and manifest strings are untrusted input and must be escaped (`escapeHtml` / DOM `textContent`) before rendering in extension pages or Shadow DOM.
5. **Unpacked buildless compatibility**: Repository root must remain directly loadable in `chrome://extensions/` ("Load unpacked") without requiring a compile step after `git clone`.
