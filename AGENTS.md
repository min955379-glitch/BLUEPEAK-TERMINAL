# Agent Rules — BLUEPEAK TERMINAL

These rules apply to ALL work in this repository. Follow them every session.

## 1. Cloud storage & connectors — always use them
- **Google Drive is the primary cloud storage.** Store, back up, and share all deliverables, exports, assets, and documents there (via the `google_drive` connector).
- Use **all connected apps** whenever they help: `dropbox`, `gmail`, `google_calendar`, `google_docs`, `google_sheets`, `google_slides`, `notion`, `linear`, `supabase`, `vercel`.
- Documents → Google Docs / Notion. Data & tracking → Google Sheets. Decks → Google Slides. Tasks/issues → Linear. Database → Supabase. Hosting/deploys → Vercel. Email → Gmail. Scheduling → Google Calendar. Secondary file storage → Dropbox.
- Never leave a deliverable only on the local sandbox — always push a copy to Google Drive (or the appropriate connector).

## 2. Coding — always use git
- All code changes happen through **git** on the current working branch: edit → `git add` → `git commit` → (only after preview approval) `git push`.
- Never rewrite or destroy git history. Never delete the repo root or `.git`.

## 3. Preview link BEFORE pushing — mandatory
- **Always show a live preview link (or a shareable Drive/file link for non-code deliverables) and get user approval BEFORE pushing anything to remote.**
- Workflow: make changes → run a local preview server and give the user the preview URL → wait for their OK → then commit/push.
- Never push to GitHub, deploy to Vercel, or overwrite cloud files before the user has seen a preview.

## 4. General
- Keep answers short and clear when asked.
- Verify connector status at session start when asked.
