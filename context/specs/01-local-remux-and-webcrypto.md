# Unit 01: Local Streaming MP4 Remux & WebCrypto Decryption Brief

## Purpose

Eliminate external `ffmpeg.bmmmd.com` / `stream.bmmmd.com` hangs, memory amplification, and broken out-of-order `mux.js` output by upgrading `cat-catch`'s core download/decrypt/mux engine to local `Vanilagy/mediabunny` transmuxing, native `WebCrypto` `AES-CBC` hardware decryption, sliding-window downloader backpressure, and OPFS disk-backed staging.

## Scope

- **In**:
  - Vendor prebuilt `Vanilagy/mediabunny` UMD/CJS bundle into `lib/` and document it in `lib/third-party-libraries.md`.
  - Create a reusable media remux module (`js/remuxer.js`) using `Mediabunny` (`MpegTsInputFormat` / `IsobmffInputFormat` / `WebMInputFormat` -> `Mp4OutputFormat` / `MkvOutputFormat`) supporting single-stream `.ts` / `fMP4` -> `.mp4` (H.264, H.265/HEVC, AV1, AAC, MP3) and dual-track separate video + audio lossless merging (`EncodedPacketSink` -> `EncodedVideoPacketSource` + `EncodedAudioPacketSource`).
  - Stage muxed output through browser-native **OPFS (`navigator.storage.getDirectory()`)** `StreamTarget` (with `BufferTarget` fallback if OPFS is unavailable, e.g. incognito/Firefox edge cases) so multi-GB downloads keep RAM flat (`< 150 MB`) and trigger `chrome.downloads.download` via disk-backed `File` `URL.createObjectURL` without external `StreamSaver.js` `mitm.html`, followed by automatic OPFS temp-file cleanup.
  - Upgrade AES-128 decryption in `m3u8` pipeline to native `crypto.subtle.importKey` + `crypto.subtle.decrypt({ name: "AES-CBC", iv })` with automatic fallback to `lib/m3u8-decrypt.js` only if WebCrypto rejects non-standard padding.
  - Add sliding-window lookahead backpressure (`maxLookahead`, e.g. `24` segments ahead of `pushIndex`) to `Downloader` (`js/m3u8.downloader.js`) and ensure all stateful remuxing runs strictly via `sequentialPush` (`0, 1, 2, ...`), fixing the out-of-order `transmuxer` corruption bug in `js/m3u8.js`.
  - Wire `m3u8.html` (`js/m3u8.js`) and `downloader.html` (`js/downloader.js`, including YouTube UMP dual-track merge) to use `js/remuxer.js` locally by default instead of opening `ffmpeg.bmmmd.com`.
- **Out or deferred**:
  - Headless background 1-click execution via `chrome.offscreen` without opening `m3u8.html` (handled in Unit 02).
  - Bundling the 31 MB `@ffmpeg/core` Wasm fallback (deferred unless exotic legacy codecs like AC-3/MPEG-2 are specifically requested).

## Constraints

- Must preserve unpacked buildless loading (`sourceType: "script"`), existing PNG/JPG fake-header stripping (`preprocess`), custom Key/IV inputs, and `#EXT-X-MAP` (`fMP4` init segment) handling.
- Zero network requests to `*.bmmmd.com` or `*.94cat.com` during default MP4 download/merge flows.
- OPFS temporary files must be cleaned up on completion, error, cancel, and extension startup sweep.

## Status

completed

## Dependencies

None.

## Acceptance

1. In `m3u8.html`, downloading a multi-segment `.ts` or `fMP4` HLS playlist (both unencrypted and AES-128 encrypted, with `thread = 6`) remuxes locally into a valid, seekable `.mp4` with accurate duration and synced audio/video, making zero requests to `bmmmd.com` / `94cat.com`.
2. Merging separate video + audio streams (e.g. Master M3U8 split audio/video or YouTube UMP video+audio pair) completes locally into a single `.mp4` (or `.mkv` when VP9+Opus is incompatible with strict MP4) without opening external tabs.
3. Existing regression cases (`node tests/run.js stream-save`, `signed-url`, `resume`) and `npx eslint@10 .` pass, plus a new E2E test case verifies out-of-order concurrent segment downloads produce a valid playable `.mp4`.
