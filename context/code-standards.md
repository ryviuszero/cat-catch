# Code Standards

## General

- Keep changes scoped to the active spec unit.
- Prefer battle-tested open-source libraries in `lib/` and native Chromium Web APIs (`WebCrypto`, `OPFS`, `chrome.offscreen`, `WebCodecs`) over custom binary parsers or crypto implementations.
- Preserve Firefox compatibility guards (`G.isFirefox`) and existing user options in `G.OptionLists` (`js/init.js`).

## Language and Framework

- Plain modern JavaScript (`ecmaVersion: "latest"`, `sourceType: "script"` per `eslint.config.mjs`) with zero mandatory bundler step for extension source files under `js/` and `catch-script/`.
- Prebuilt third-party UMD/IIFE bundles go into `lib/` and must be recorded in `lib/third-party-libraries.md` with version, source URL, and license.
- Do not place non-extension helper `.js` scripts in the repository root (`justfile` copies `./*.{js,html}` into `build/`); put dev scripts in `tools/` or `tests/`.
- Guard all extension messaging in content scripts against invalidated runtime contexts (`chrome.runtime?.id` check + `chrome.runtime.lastError` handling).

## API and Data

- Treat all webpage-supplied fields (`title`, `url`, `mime`, M3U8 tags, `postMessage` payloads) as untrusted; sanitize filenames via `filterFileName` / `stringModify` and escape HTML attributes/text via `escapeHtml` or DOM APIs.
- Always clean up `URL.createObjectURL` handles, `declarativeNetRequest` session rules, and OPFS temporary files in `finally` / `chrome.downloads.onChanged` listeners.
- When adding user-facing UI strings, add keys to `_locales/zh_CN/messages.json` and `_locales/en/messages.json`, then run `node tools/sync-locales.js` to keep all 11 locale files valid.

## Styling

- Reuse CSS custom properties defined in `css/public.css` (and Shadow DOM equivalents in `js/video-float.js`) so light mode and `@media (prefers-color-scheme: dark)` work automatically.
- Isolate any UI injected into host webpages inside a `ShadowRoot` (`js/video-float.js`, `catch-script/catch.js`) to prevent host CSS bleed.

## File Organization

- `js/` - Background SW, offscreen worker, extension page scripts, and isolated content scripts.
- `catch-script/` - `MAIN` world page hooks injected via `chrome.scripting`.
- `lib/` - Third-party standalone libraries (`mediabunny`, `m3u8-parser`, `hls.min.js`, etc.).
- `css/` & `img/` - Stylesheets and light/`-dark` icon pairs.
- `tests/cases/` - Automated Chrome E2E regression tests.
- `context/` - Project memory, architecture invariants, progress tracker, and feature specs.

## Verification

- Version bump check: Increment `"version"` patch number in `manifest.json` and `manifest.firefox.json` on every extension runtime update so `chrome://extensions/` displays the new version upon reload.
- Static defect lint: `npx eslint@10 .`
- Manifest & required file check: `node -e "const m = require('./manifest.json'); if (!m.manifest_version || !m.version) throw new Error('Invalid manifest');"`
- Locale key sync check: `node tools/sync-locales.js`
- Browser E2E regression suite (run serially, requires local Google Chrome): `node tests/run.js` (or `node tests/run.js <case-name>`)
- Public-repo privacy & runtime safety check: Ensure zero third-party network telemetry in local remux paths, never expose captured `Cookie`/`Referer`/auth headers to page DOM, and verify `git diff` + `git config user.email` (`@users.noreply.github.com`) contain no local OS paths, personal emails, or real user URLs/titles from screenshots.
