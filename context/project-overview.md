# Project Overview

## Overview

This repository (`ryviuszero/cat-catch`, forked from `xifangczy/cat-catch` v2.7.4) is a Manifest V3 browser media sniffer and downloader extension for Chrome, Edge, and Firefox. While upstream `cat-catch` excels at multi-layer media sniffing, its download flow forces users across multiple tabs, stalls on external third-party `ffmpeg.wasm` / `StreamSaver` hosts (`bmmmd.com` / `94cat.com`), and floods the popup with ungrouped `.m3u8` variants. This fork preserves upstream sniffing strengths while upgrading the download, muxing, and resource-presentation pipeline to a local, zero-hang, one-click MP4 experience.

## Goals

1. **Zero-hang local MP4 output**: Remux HLS (`.ts` / `fMP4`, including H.264, H.265/HEVC, AAC) and dual-track audio+video streams locally into `.mp4` without connecting to `ffmpeg.bmmmd.com` or `stream.bmmmd.com`.
2. **True one-click save**: Allow saving a sniffed video or HLS stream directly to `.mp4` from the popup or in-page video float in the background (`chrome.offscreen`), without switching focus to `m3u8.html`.
3. **Zero-noise media cards**: Collapse Master/child `.m3u8` variants and audio tracks into a single video card with resolution selection, total duration, automatic short-ad/preview folding, and video cover thumbnails.
4. **Lightweight & resilient runtime**: Eliminate 99-item session storage cutoff bugs, DNR rule ID collisions, global TypedArray hot-path slowdowns, and idle `all_frames` heartbeat ports.

## Core User Flow

1. User plays or browses a webpage containing video/audio streams (direct files, HLS `.m3u8`, DASH `.mpd`, MSE buffers, or YouTube UMP).
2. Extension sniffs and aggregates streams into deduplicated media cards (showing thumbnail, duration, and quality options) in both the in-page `<video>` float badge and toolbar popup.
3. User clicks **One-Click MP4 Download** once; an Offscreen worker fetches/decrypts segments, streams transmuxed MP4 via OPFS, and saves the final `.mp4` via `chrome.downloads` without opening foreground tabs.
4. Power users who need custom segment ranges, custom keys, or live recording click **Parser** to open `m3u8.html` / `mpd.html`.

## Features

### Sniffing & Key Discovery
- Network-level `webRequest` sniffing with custom auth/referer header retention.
- Page-level `MAIN` world hooks (`catch-script/*`) for hidden manifests, WebCrypto AES-128 keys, MSE `SourceBuffer` capture, WebRTC, and YouTube UMP tracks.

### Local Download & Muxing Pipeline
- Mature open-source reuse (`Vanilagy/mediabunny`, `videojs/m3u8-parser`) + WebCrypto `AES-CBC` hardware decryption + OPFS disk-backed streaming for multi-GB files.
- Background `chrome.offscreen` task runner with live progress synced to `video-float.js` and `popup.html`.

### Aggregation & UI
- Master/child HLS topology folding, `#EXTINF` zero-traffic duration calculation, `<20s` ad/preview collapsible drawer, and zero-request `<video>` DOM frame/`poster` thumbnails.

## Scope

### In Scope
- Reuse-first integration of mature open-source libraries (`mediabunny`, `m3u8-parser`, optional local `@ffmpeg/core` fallback) and native Chromium APIs (`chrome.offscreen`, `OPFS`, `WebCrypto`).
- Backward compatibility with upstream `cat-catch` advanced features (`m3u8.html`, `m3u8dl:` external protocol, Aria2 RPC, `send2local`, i18n `_locales`, and regression tests in `tests/`).

### Out of Scope
- Circumventing Widevine/PlayReady/FairPlay EME DRM encryption (DRM streams remain flagged as non-downloadable per `tests/cases/drm-manifest.js`).
- Rewriting the extension into a React/Vue bundler SPA (keep direct vanilla JS loadable via `chrome://extensions/` Load Unpacked).
- Companion desktop installer requirement for core HLS-to-MP4 downloads.

## Success Criteria

1. Clicking download on a single-stream or Master `.m3u8` (H.264 or H.265) produces a playable `.mp4` locally with zero requests to `*.bmmmd.com` or `*.94cat.com` and zero foreground tab switches.
2. Multi-GB HLS downloads keep JS heap usage flat (`< 150 MB`) via OPFS disk-backed streaming without `ArrayBuffer` OOM crashes.
3. A multi-variant HLS page displays one aggregated primary card with thumbnail, duration, and quality selector rather than scattered raw `.m3u8` rows.
4. All existing and new automated regression tests (`node tests/run.js`) and ESLint checks (`npx eslint@10 .`) pass.
