# Unit 04: Service Worker Storage, DNR Rule Isolation, and Header Filtering Brief

## Purpose

Eliminate background data-loss bugs, rule ID collisions, and idle browser overhead in `js/background.js` and `js/function.js` so the MV3 Service Worker can sleep naturally when idle without losing sniffed media or corrupting active header rules.

## Scope

- **In**:
  - **Per-Tab Session Persistence & Dedup Rebuild**:
    - Fix the `cacheData[tabId]?.length <= 99` persistence cutoff bug in `js/background.js#save()` by storing per-tab catalogs under individual `chrome.storage.session` keys (`MediaData_${tabId}`, bounded to a configurable ring buffer e.g. latest `500` entries in session storage while keeping up to `G.maxLength` in memory) instead of serializing the entire browser's `cacheData` object on every write.
    - Rebuild `G.urlMap` (`Set` per `tabId`) automatically when hydrating `cacheData` from `chrome.storage.session` on Service Worker wakeup so duplicate URLs are never re-added after SW restarts.
  - **Partitioned `declarativeNetRequest` Session Rule IDs**:
    - Assign non-overlapping rule ID namespaces in `js/function.js` and `js/background.js`:
      - Mobile User-Agent simulation: `100_000 + tabId`
      - Inline Popup/Float Media Preview headers: `200_000 + tabId`
      - Downloader / Offscreen request headers: `300_000 + (seq % 500_000)` with deterministic cleanup when the download task finishes.
  - **Filtered `webRequest.onSendHeaders` & Bounded Header Map**:
    - Filter `chrome.webRequest.onSendHeaders` / `onResponseStarted` to exclude non-media static `types` (`stylesheet`, `font`, `script`, `image` unless image sniffing/regex requires, `ping`, `csp_report`), and add `onBeforeRedirect` + timestamped LRU pruning (`> 60s` or `> 2048` entries) on `G.requestHeaders` instead of wiping the entire Map at `10240`.
  - **Remove Idle Service Worker Keep-Alive Hacks**:
    - Remove `setInterval(chrome.runtime.getPlatformInfo, 25000)` in `js/background.js` and the unconditional `all_frames` `HeartBeat` Port loop in `js/content-script.js`, relying on native MV3 event wakeup + `chrome.storage.session` state (and Offscreen document lifetime during active downloads).
- **Out or deferred**:
  - Content-script lazy UI splitting and `search.js` hook refactoring (handled in Unit 05).

## Constraints

- Maintain Firefox MV2 fallback (`chrome.storage.session ?? chrome.storage.local`) where `storage.session` may differ.
- Keep `chrome.runtime.onMessageExternal` (`getData` / `getCurrentTabData`) response format backward-compatible.

## Status

completed

## Dependencies

None.

## Acceptance

1. Sniffing `> 150` media items in a single tab persists across forced Service Worker termination (`chrome://serviceworker-internals` -> Stop) without losing items `100..150` or duplicating items `1..99` on subsequent requests.
2. Enabling Mobile User-Agent on Tab A while previewing an M3U8 in `popup.html` and running a background download simultaneously creates three distinct DNR session rule IDs with zero collisions.
3. Opening webpages with dozens of iframes establishes zero permanent `HeartBeat` ports; `npx eslint@10 .` and all `node tests/run.js` cases (`service-worker.js`, etc.) pass.
