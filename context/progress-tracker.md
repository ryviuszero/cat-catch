# Progress Tracker

## Current phase and goal

Implementation — Executing Unit 03 (Master/Media M3U8 topology folding, `#EXTINF` zero-traffic duration badges, `<20s` short-clip drawer, and DOM `<video>` cover thumbnails in `popup.html` and `video-float.js`).

## Active unit

[Unit 03: M3U8 Topology Folding, Duration Denoising, and Video Thumbnails](specs/03-hls-topology-and-thumbnails.md)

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

Completed [Unit 02](specs/02-offscreen-one-click-save.md): built singleton `chrome.offscreen` media worker (`offscreen.html` + `js/offscreen.js` + `js/offscreen.background.js`) with Master M3U8 highest-quality auto-selection, split audio pairing, isolated DNR header rules, and live progress/cancel in `popup.html` & `video-float.js` (`tests/cases/offscreen-one-click.js` 9/9 PASS).
