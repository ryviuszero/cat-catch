# Build Plan

Link each unit's brief from one section. Keep planned units in dependency order; include the result each should deliver and any prerequisite. Move the entry when its status changes. The brief holds the details.

## In progress

<!-- Include units with status: active, verifying, or blocked. -->
None.

## Planned

None.

## Completed

1. [Unit 01: Local Streaming MP4 Remux & WebCrypto Decryption](01-local-remux-and-webcrypto.md) — Vendored `Vanilagy/mediabunny@1.66.7`, built `js/remuxer.js` (OPFS disk-backed `fastStart` MP4/M4A/MKV streaming remux + composable dual-track merge + automatic OPFS cleanup), added `WebCrypto` `AES-CBC` hardware decryption + 64-bit sequence IVs and sliding-window backpressure, wired `m3u8.js` & `downloader.js`, and verified with `tests/cases/local-mp4-remux.js` (14/14 PASS).
2. [Unit 02: Offscreen Background One-Click MP4 Save](02-offscreen-one-click-save.md) — Added `offscreen.html` + `js/offscreen.js` + `js/offscreen.background.js` + `lib/m3u8-parser.min.js` (`v7.2.1`), auto-selecting highest-quality Master M3U8 variant & pairing separate audio tracks, running silent background MP4 muxing with live progress & cancel in `popup.html` and `video-float.js`, verified with `tests/cases/offscreen-one-click.js` (9/9 PASS).
3. [Unit 03: M3U8 Topology Folding, Duration Denoising, and Video Thumbnails](03-hls-topology-and-thumbnails.md) — Built `js/hls-topology.js` for Master/Media M3U8 variant & audio folding, zero-traffic `#EXTINF` duration badges, `<20s` short-clip drawer, and zero-request `<video>` JPEG cover thumbnails across `popup.html` and `video-float.js`, verified with `tests/cases/hls-topology-and-thumbnails.js` (7/7 PASS).
4. [Unit 04: Service Worker Storage, DNR Rule Isolation, and Header Filtering](04-sw-storage-and-dnr-hardening.md) — Replaced `<=99` `MediaData` cutoff with per-tab `MediaData_<tabId>` session ring persistence (`500` items/tab) + `G.urlMap` dedup rebuild, partitioned DNR rule IDs across 4 non-overlapping ranges (with 31-bit `tabId` bucketing and IP-host safety), filtered static `webRequest` types with LRU eviction, and removed idle `all_frames` `HeartBeat` ports (`tests/cases/sw-storage-and-dnr.js` 7/7 PASS).
5. [Unit 05: Lazy Video Float & Precision WebCrypto Key Capture](05-lightweight-injection-and-webcrypto-key-hook.md) — Added `<2 KB` `js/video-float-loader.js` on-demand float injection, hooked `SubtleCrypto.prototype.importKey`/`decrypt` in `catch-script/search.js` with sync-XHR-free ES Module Worker support, preserved mounted `sandbox` iframes in `catch-script/catch.js`, and added full HTML escaping + chunked `DocumentFragment` rendering (`500+` items) in `js/popup.js` (`tests/cases/lazy-float-and-webcrypto.js` 7/7 PASS).
