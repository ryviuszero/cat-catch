# Progress Tracker

## Current phase and goal

Implementation — Executing Unit 04 (per-tab `MediaData_${tabId}` session storage persistence, `G.urlMap` dedup hydration, partitioned DNR session rule IDs, filtered `onSendHeaders` with LRU pruning, and removal of idle `HeartBeat` ports).

## Active unit

[Unit 04: Service Worker Storage, DNR Rule Isolation, and Header Filtering](specs/04-sw-storage-and-dnr-hardening.md)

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

Completed [Unit 03](specs/03-hls-topology-and-thumbnails.md): added `js/hls-topology.js` + `<video>` cover capture + quality selector + `#EXTINF` zero-traffic duration badges + `<20s` short-clip drawer in `popup.html` and `video-float.js` (`tests/cases/hls-topology-and-thumbnails.js` 7/7 PASS, `multi-video.js` 8/8 PASS).
