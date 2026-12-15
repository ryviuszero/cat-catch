# Unit 03: M3U8 Topology Folding, Duration Denoising, and Video Thumbnails Brief

## Purpose

Replace the confusing flat list of scattered `index.m3u8` / sub-variant / ad-clip rows with clean, aggregated video cards displaying the real video cover thumbnail, exact total duration, a `[Resolution ▾]` quality selector, and a collapsed drawer for short ads/previews.

## Scope

- **In**:
  - Vendor `videojs/m3u8-parser` (or reuse a thin structured parser wrapper in `lib/`) and parse M3U8 manifest text passively captured from `catch-script` / cached GET (`cache: "force-cache"`).
  - **Topology Folding**:
    - When a Master M3U8 (`#EXT-X-STREAM-INF`) is parsed, index all child variant URLs (`1080p`, `720p`, `480p`) and `#EXT-X-MEDIA:TYPE=AUDIO` rendition URLs under one parent Media Group Card.
    - Subsequent or prior network detections matching those child URLs fold into the parent card's quality dropdown (defaulting to highest resolution) rather than rendering separate rows.
    - Deduplicate live/sliding-window M3U8 reloads sharing normalized pathnames without `#EXT-X-ENDLIST` into a single `[LIVE]` card.
  - **Zero-Traffic Duration & Short-Clip Denoising**:
    - Sum `#EXTINF` durations on Media M3U8 manifests (`< 1 ms`, zero `.ts` segment downloads) to display exact video duration (e.g. `42:18`) and estimated size when segment byte lengths or bitrates are declared.
    - Automatically fold short streams (`duration > 0 && duration < 20s`, unless currently playing in the active `<video>` or no longer video exists on the page) into a collapsed bottom `<details>` section (`Short clips / previews (N)`).
  - **Dual-Mode Smart Video Cover Thumbnails**:
    - **Primary (Zero Network Request)**: In `js/video-float.js` / `js/content-script.js`, capture a compact JPEG data-URL thumbnail (`~96x54`) from the matched `<video>` element's `poster` or decoded video frame (`canvas.drawImage(video)` on `loadeddata` / `timeupdate`) and attach it to the associated tab/frame media item.
    - **Fallback (On-Demand Non-Black Frame)**: For unbound primary cards when visible in `popup.html`, optionally probe a single early non-zero segment (2nd/3rd segment to skip `0.0s` black fade-ins) via `WebCodecs` (`VideoDecoder`) / offscreen `<video>` to extract a thumbnail, cached per group.
  - Render aggregated cards in `popup.html` and `js/video-float.js` with thumbnail, duration badge, quality `<select>`, and 1-click MP4 save button (wired to Unit 02), plus an expandable toggle to inspect raw underlying sub-URLs for power users.
- **Out or deferred**:
  - Site-specific scraper rules for non-HLS websites.

## Constraints

- Thumbnail extraction must never trigger bulk segment requests across dozens of folded ad/preview streams (zero network traffic for DOM-bound videos; lazy single-segment fallback strictly limited to visible primary cards if unbound).
- Preserve access to raw child playlist URLs inside an expandable details view so power users can still copy or inspect individual stream URLs.

## Status

completed

## Dependencies

- [Unit 02: Offscreen Background One-Click MP4 Save](02-offscreen-one-click-save.md)

## Acceptance

1. Opening a webpage with a Master M3U8 + multiple auto-switched child `.m3u8` variants + audio `.m3u8` renders **1 aggregated primary video card** in `popup.html` and `video-float.js` with a populated resolution dropdown (defaulting to highest quality) and exact `#EXTINF` duration.
2. Short `<20s` hover-preview or pre-roll `.m3u8` clips on the same page are automatically tucked into the collapsed short-clips drawer rather than cluttering the top of the list.
3. Playing videos display an accurate cover thumbnail captured from the page `<video>` with zero extra network requests; `npx eslint@10 .` and `node tests/run.js` (`multi-video` + new topology-folding test) pass.
