# AI Workflow Rules

## Scope and decisions

- Work incrementally on one authorized spec unit at a time. Split work into a new spec unit when a task crosses system boundaries or grows beyond one focused session.
- Prioritize reusing mature open-source packages (placed in `lib/` with license attribution) and native browser APIs over writing low-level protocols from scratch.
- Keep reference research separate from approved requirements. Edit the governing spec brief when a requirement changes; a planning or context-setup request does not authorize code implementation.
- Record unresolved product decisions in `context/progress-tracker.md`. Ask the user when an ambiguity changes UX or architecture and cannot be safely inferred.
- Protected files or paths: `LICENSE` (GPLv3 must remain intact) and `tests/fixtures/*` (binary regression fixtures; add new fixtures rather than mutating existing ones).

## Keep project records in sync

- Update `context/project-overview.md` for product scope changes, `context/architecture.md` for system boundary or invariant changes, and `context/code-standards.md` for build/lint/test conventions.
- When a spec unit changes lifecycle state (`planned` -> `active` -> `verifying` -> `completed`), update its brief, `context/specs/00-build-plan.md`, and `context/progress-tracker.md` in the same turn.
- Keep `context/progress-tracker.md` concise and resumption-focused; link to spec briefs and test results rather than pasting transcripts.

## Close or hand off work

- **Bump patch version on every extension code update**: Whenever shipping any functional change, UI adjustment, or bug fix to extension runtime files (`js/`, `catch-script/`, `css/`, `*.html`, `_locales/`, `manifest*.json`), increment the patch version in both `manifest.json` and `manifest.firefox.json` (e.g., `2.7.5` -> `2.7.6`) so reloading in `chrome://extensions/` visibly confirms the latest build is active.
- Before marking any spec unit `completed`, run `npx eslint@10 .`, verify `manifest.json` validity, and run applicable `node tests/run.js` cases (adding a new regression case under `tests/cases/` when introducing new pipeline behavior).
- Record any environment-blocked or manual browser verification steps explicitly alongside the outcome in `context/progress-tracker.md`.

## Public repository privacy & commit hygiene

- **Sanitize bug-report reproductions**: Never copy real user browsing URLs, site names, video titles/codes from user screenshots, cookies/tokens, or names of private local extensions into source comments, `tests/cases/*`, `context/` docs, or commit messages. Always abstract real-world cases into neutral synthetic fixtures (e.g., `/noref-redirect`, `Course-Lecture-01`).
- **No host paths or usernames**: Never commit machine-specific absolute paths or OS usernames (such as `C:\Users\<name>\...` or `/home/<name>/...`) into tracked files; use repository-relative paths only.
- **Git identity & pre-push diff scan**: Keep `git config user.email` set to the GitHub `@users.noreply.github.com` address (never expose personal email addresses), and audit `git diff` before every commit/push to confirm zero personal identifiers, secrets, or scratch artifacts enter public history.
