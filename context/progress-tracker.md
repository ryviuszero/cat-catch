# Progress Tracker

## Current phase and goal

Verified & Ready — All 5 architecture upgrade units (`Unit 01` through `Unit 05`) are implemented, lint-verified (`npx eslint@10 .`), and E2E-tested (`node tests/run.js`: 9/9 active suites, 67/67 assertions PASS) on branch `feat/local-mp4-pipeline`.

## Active unit

None.

<!-- When work starts, replace None with a link to the governing brief for that task. -->
[Spec index: planned, in progress, and completed](specs/00-build-plan.md)

## Immediate next step

Load the repository root directory as an unpacked extension in `chrome://extensions/` for manual verification and daily use.

## Blockers or open questions

- **Optional cold-codec fallback**: `Vanilagy/mediabunny` (~300 KB pure JS) handles H.264/H.265/AV1/AAC/MP3/Opus single- and dual-track MP4/MKV muxing offline. Decide later whether an optional local `@ffmpeg/core` (~31 MB) fallback bundle is ever needed for legacy AC-3/MPEG-2 broadcast streams.

## Context routing

- Scope: [project overview](project-overview.md)
- System boundaries & invariants: [architecture](architecture.md)
- Coding & test verification rules: [code standards](code-standards.md)
- Visual tokens & dark mode rules: [UI context](ui-context.md)

## Last meaningful outcome

Completed [Unit 05](specs/05-lightweight-injection-and-webcrypto-key-hook.md): delivered `<2 KB` `js/video-float-loader.js` on-demand float injection, `SubtleCrypto.prototype.importKey`/`decrypt` precision AES key capture + ES Module Worker compatibility in `catch-script/search.js`, non-destructive `sandbox` iframe handling in `catch-script/catch.js`, and escaped chunked `500+` item rendering in `js/popup.js` (`lazy-float-and-webcrypto.js` 7/7 PASS; full suite 9/9 PASS).
