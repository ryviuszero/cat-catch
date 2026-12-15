# Progress Tracker

## Current phase and goal

Implementation — Executing Unit 05 (lazy `<2 KB` `video-float` bootstrap, `SubtleCrypto` precision AES key capture & module-safe Worker hook in `catch-script/search.js`, non-destructive `sandbox` iframe handling in `catch-script/catch.js`, and full HTML escaping + batched `500+` item rendering in `js/popup.js`).

## Active unit

[Unit 05: Lazy Video Float & Precision WebCrypto Key Capture](specs/05-lightweight-injection-and-webcrypto-key-hook.md)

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

Completed [Unit 04](specs/04-sw-storage-and-dnr-hardening.md): implemented `MediaData_<tabId>` per-tab session storage (`500` ring), `G.urlMap` cold-start rebuild, 4-namespace DNR rule isolation, static `webRequest` filtering + LRU pruning, and `HeartBeat` port removal (`tests/cases/sw-storage-and-dnr.js` 7/7 PASS, `service-worker.js` 6/6 PASS).
