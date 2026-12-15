# Unit 02: Offscreen Background One-Click MP4 Save Brief

## Purpose

Deliver a seamless "see video -> click once -> `.mp4` saved to Downloads" experience by executing M3U8 parsing, variant selection, segment downloading, and `Mediabunny` + OPFS MP4 muxing inside a hidden MV3 `chrome.offscreen` document—never stealing tab focus or littering the browser with `m3u8.html` / FFmpeg tabs.

## Scope

- **In**:
  - Add `"offscreen"` permission to `manifest.json` (with graceful background-tab fallback on Firefox where `chrome.offscreen` is unsupported).
  - Create `offscreen.html` + `js/offscreen.js` hosting a background task manager that reuses `Downloader` (`js/m3u8.downloader.js`), WebCrypto AES-128 decryption, and `js/remuxer.js` (from Unit 01).
  - Automatically resolve **Master M3U8 playlists** during 1-click download: pick the highest-resolution / highest-bandwidth `#EXT-X-STREAM-INF` video variant by default (or a caller-specified variant URL) and automatically pair its `#EXT-X-MEDIA:TYPE=AUDIO` rendition when audio is demuxed, muxing both tracks locally into one `.mp4`.
  - Apply captured `requestHeaders` / `cookie` via `declarativeNetRequest` session rules scoped to the Offscreen document's requests, and trigger final file save from `background.js` via `chrome.downloads.download`.
  - Update the primary Download action on `.m3u8` (and UMP dual-track) items in `popup.js` and `js/video-float.js` to dispatch a silent background job with live progress (`%`, downloaded bytes, state, cancel button) displayed directly on the row / floating video panel.
  - Keep the existing **Parser (`parsing.png`)** button intact to open `m3u8.html` when the user wants manual segment-range selection, live-stream recording, or custom key debugging.
  - Auto-close the Offscreen document after 30 seconds of idle queue inactivity to keep idle RAM at zero.
- **Out or deferred**:
  - Visual folding of Master/child `.m3u8` rows and video cover thumbnails in the popup list (handled in Unit 03).

## Constraints

- Respect user overrides when `G.m3u8dl` (external `m3u8dl:` CLI protocol) or `G.enableAria2Rpc` is explicitly enabled in settings.
- Offscreen lifecycle creation must guard against concurrent `chrome.offscreen.createDocument` race errors using a singleton creation Promise (`chrome.runtime.getContexts` check).

## Status

completed

## Dependencies

- [Unit 01: Local Streaming MP4 Remux & WebCrypto Decryption](01-local-remux-and-webcrypto.md)

## Acceptance

1. Clicking the Download icon on either a Media `.m3u8` or a Master `.m3u8` (including split audio+video renditions) in `popup.html` or the in-page `video-float` saves a playable `.mp4` into Chrome's Downloads folder without opening or switching to any new browser tab.
2. Live download percentage and cancellation work in real time from both `popup.html` and the in-page `video-float` panel.
3. Clicking the Parser icon still opens `m3u8.html` normally; `npx eslint@10 .` and `node tests/run.js` pass with a new E2E test covering 1-click Offscreen Master M3U8 -> MP4 save.
