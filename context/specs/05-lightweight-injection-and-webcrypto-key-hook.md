# Unit 05: Lazy Video Float & Precision WebCrypto Key Capture Brief

## Purpose

Eliminate host-page CPU overhead and false-positive AES key noise while hardening popup rendering performance and HTML safety.

## Scope

- **In**:
  - **Lazy `video-float` Loading**:
    - Replace the `73 KB` eager `document_start` `all_frames` execution of `js/video-float.js` with a lightweight `< 2 KB` media-presence detector (`loadedmetadata` / `play` / `MutationObserver` on `<video>` & `<audio>`), initializing the Shadow DOM float UI and requesting the 38 Base64 icons from `background.js` only in frames that actually contain qualifying media.
  - **Precision WebCrypto Key Hook & Module-Safe Worker Hook (`catch-script/search.js`)**:
    - Hook `SubtleCrypto.prototype.importKey` and `SubtleCrypto.prototype.decrypt` (`AES-CBC` / `AES-CTR`, 16-byte raw keys) to capture 100%-verified decryption keys with zero hot-path overhead.
    - Gate the expensive `Uint8Array` / `DataView` / `Array.prototype.slice` / `JSON.parse` deep-walk hooks so `JSON.parse` skips huge payloads (`> 1 MB`) or shallow-filters strings via fast regex check before recursive object traversal, and TypedArray constructor proxies activate only as an optional "Aggressive Key Search" mode when WebCrypto yields no key.
    - Fix `self.Worker` hook in `catch-script/search.js` to avoid main-thread synchronous `xhr.open(..., false)` and properly handle `{ type: "module" }` ES Module Workers without syntax errors.
  - **Non-Destructive `sandbox` Iframe Handling (`catch-script/catch.js`)**:
    - Avoid cloning and replacing already-mounted `<iframe>` elements in `catch.js` when doing so breaks parent `contentWindow` messaging; rely on `chrome.scripting.executeScript({ allFrames: true })` frame injection instead.
  - **Popup HTML Escaping & Large-List Smoothness (`js/popup.js`)**:
    - Escape all untrusted fields (`data.title`, `trimName`, `data.url`, `key`) before HTML construction to prevent broken attributes or DOM injection.
    - Add batched / virtualized DOM rendering (`Clusterize.js` or `DocumentFragment` chunked rendering) so opening `popup.html` on tabs with `500+` sniffed items remains instant (`< 50 ms`).
- **Out or deferred**:
  - Visual redesign of `options.html`.

## Constraints

- Guard all `chrome.runtime.sendMessage` calls in `js/content-script.js` and `js/video-float.js` against `Extension context invalidated` synchronous throws when the extension reloads.
- Keep `Function.prototype.toString` native-string cloaking intact in `catch-script/*` so anti-tamper player checks do not trip.

## Status

completed

## Dependencies

- [Unit 04: Service Worker Storage, DNR Rule Isolation, and Header Filtering](04-sw-storage-and-dnr-hardening.md)

## Acceptance

1. Browsing text/SPA pages without `<video>`/`<audio>` elements mounts zero Shadow DOM float roots and incurs no synchronous XHR or `Extension context invalidated` errors on extension reload.
2. Playing an `hls.js` / `video.js` AES-128 encrypted stream with Deep Search enabled captures the exact 16-byte AES key via `SubtleCrypto` without flooding the Keys tab with false-positive 16-byte buffers, and pages using `{ type: "module" }` Web Workers load without syntax errors.
3. Rendering `500` items including titles/URLs with `< > " ' &` characters in `popup.html` completes cleanly with zero broken DOM attributes; `npx eslint@10 .` and `node tests/run.js` pass.
