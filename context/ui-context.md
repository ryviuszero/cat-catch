# UI Context

## Theme

Compact, utility-first browser extension interface with automatic light/dark mode adaptation (`prefers-color-scheme: dark`). Prioritizes high information density for power users while elevating primary actions ("One-Click MP4 Save", resolution picker, video cover thumbnail) so casual users never need to open full-tab parser pages.

## Colors

Defined in `css/public.css` (extension pages) and mirrored in `js/video-float.js` (in-page Shadow DOM):

| Role | Token | Light Value | Dark Value |
| --- | --- | --- | --- |
| Page background | `--background-color` | `#ffffff` | `#0f172a` |
| Translucent surface | `--background-color-opacity` | `#ffffffea` | `#0f172aea` |
| Card / row surface | `--background-color-two` | `#f5f5f5` | `#1e293b` |
| Primary text | `--text-color` | `#000000` | `#ffffff` |
| Accent / brand text | `--text2-color` | `rgb(26, 115, 232)` | `#ffffff` |
| Link / muted meta | `--link-color` / `--size-color` | `#3079ed` / `#666666` | `#94a3b8` |
| Primary filled button | `--button2-color` | `rgb(26, 115, 232)` | `rgb(26 115 232 / 50%)` |
| Secondary button | `--button-color` | `#ffffff` | `#161b22` |
| Error text | `--text-error-color` | `#ff0000` | `#ff6b6b` |
| Border | `--border-color` / `--button-border` | `solid 1px #c7c7c780` | `solid 1px #c7c7c780` |

## Typography

- Font stack: `"Microsoft YaHei", "Helvetica", "Arial", sans-serif`.
- Base scale: `12px` compact rows and controls in `popup.html` and `video-float.js`; `tabular-nums` (`font-variant-numeric: tabular-nums`) for durations, byte sizes, and download progress percentages.

## Spacing and Radius

- Control border radius: `4px` (`6px` for media thumbnails and aggregated video cards).
- Tight row padding (`5px–8px`) to fit popup viewport width without horizontal scrolling.

## Layout Patterns

- **Popup / Side Panel (`popup.html`)**: Top tab bar (`Current Page` / `Other Pages` / `Keys`), scrollable media list (`#mediaList`) with aggregated primary video cards at top and collapsible short-clip/variant drawer below, sticky bottom batch toolbar (`#down`).
- **In-Page Video Float (`js/video-float.js`)**: Shadow-DOM badge anchored to `<video>` corner (`opacity: 0.6` idle, `1.0` on hover/open), expanding a `420px` max-width media & playback control panel.
- **Advanced Parser (`m3u8.html`)**: Two-column desktop layout with segment list, decryption controls, and progress status; reserved for manual inspection rather than forced on routine 1-click downloads.

## Responsive Behavior

- Popup adapts smoothly between toolbar popup width, Chrome `sidePanel` narrow width, standalone tab/window modes (`G.popupMode`), and mobile browsers (`css/mobile.css`, `G.isMobile`).

## Components

- Native HTML elements (`<details>`, `<summary>`, `<select>`, `<progress>`) styled with `css/public.css` variables; jQuery used in extension pages (`popup.js`, `m3u8.js`), pure DOM helpers (`h()`) inside `js/video-float.js` Shadow DOM.

## Icons

- `20x20px` action icons stored in `img/` with paired dark-mode variants (`<name>.svg` / `<name>-dark.svg` or `.png`). Whenever adding a new action icon in `img/`, include its `-dark` variant and register it in `VIDEO_FLOAT_ICONS` (`js/video-float.background.js`) if shown in the video float.
