# Progress Tracker

## Current phase and goal

Implementation — Completed Unit 01 (local `Mediabunny` + `OPFS` streaming MP4 remuxing, dual-track audio/video merging, `WebCrypto` AES-128 decryption, and sliding-window downloader backpressure) on branch `feat/local-mp4-pipeline`. Ready for Unit 02.

## Active unit

None.

<!-- When work starts, replace None with a link to the governing brief for that task. -->
[Spec index: planned, in progress, and completed](specs/00-build-plan.md)

## Immediate next step

Proceed to [Unit 02: Offscreen Background One-Click MP4 Save](specs/02-offscreen-one-click-save.md) so clicking Download on M3U8 or dual-track items in `popup.html` / `video-float.js` runs `CatCatchRemuxer` silently in a singleton `chrome.offscreen` worker without opening foreground tabs.

## Blockers or open questions

- **Optional cold-codec fallback**: Unit 01 uses `Vanilagy/mediabunny` (~300 KB pure JS) to handle 99% of H.264/H.265/AV1/AAC/MP3/Opus single- and dual-track MP4/MKV muxing offline. Decide later whether an optional local `@ffmpeg/core` (~31 MB) fallback bundle is ever needed for legacy AC-3/MPEG-2 streams (deferred out of Unit 01 by default to keep the repo light).

## Context routing

- Scope: [project overview](project-overview.md)
- System boundaries & invariants: [architecture](architecture.md)
- Coding & test verification rules: [code standards](code-standards.md)
- Visual tokens & dark mode rules: [UI context](ui-context.md)

## Last meaningful outcome

Completed [Unit 01](specs/01-local-remux-and-webcrypto.md) on `feat/local-mp4-pipeline`: vendored `lib/mediabunny.min.js` (`v1.66.7`), implemented OPFS + `Mediabunny` streaming remux & dual-track merge in `js/remuxer.js`, upgraded `lib/m3u8-decrypt.js` to `WebCrypto` `AES-CBC`, added sliding-window backpressure in `js/m3u8.downloader.js`, wired `m3u8.js` and `downloader.js`, and passed `npx eslint@10 .` + all 5 active Chrome E2E suites (`local-mp4-remux` 14/14, `multi-video` 8/8, `service-worker` 6/6, `signed-url` 2/2, `stream-save` 7/7).
