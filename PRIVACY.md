# Privacy & Data Handling Policy — Vinxa Live

Vinxa Live is designed with **Privacy by Design** principles for confidential and enterprise meeting workflows.

---

## 1. Explicit Consent Gate
- No audio stream is opened or captured until the user explicitly agrees through the **Consent Gate Modal**.
- The consent dialog clearly discloses that both local microphone speech and remote tab audio will be captured and transcribed.
- A prominent hint advises users to wear headphones for audio isolation and acoustic echo prevention.

---

## 2. Unambiguous Recording Indicators
- While recording is active, a persistent, floating indicator displays:
  - A flashing, high-contrast red recording badge (`REC`).
  - An elapsed real-time timer in `MM:SS`.
  - Indicators showing active sources (`Mic` and `Tab`).
  - An immediate `Stop` button.
- Recording state is never hidden from the user.

---

## 3. Local-First SQLite Storage
- All meeting summaries, decisions, action items, and text transcript segments are stored locally in a SQLite database with **Write-Ahead Logging (WAL)** mode.
- Raw audio streams are processed in memory and are **never** persisted to disk or saved to third-party file storage.

---

## 4. Hard Deletion & Full Index Purging
- When a user deletes a meeting:
  - The meeting record is deleted.
  - Foreign key cascades immediately delete all transcript segments, highlights, and share tokens.
  - SQLite database triggers execute on delete to remove all entries from the `meetings_fts` Full-Text Search index.
  - No shadow copies, trash states, or remnants are retained.

---

## 5. Protected Sharing & Access Control
- Meeting archives and administrative APIs are protected by a configurable application passcode (`APP_PASSCODE`).
- Public shareable links use cryptographically random 24-byte tokens (`/n/<token>`).
- Public viewers are strictly read-only and have no ability to edit, export with modification, or delete meetings.
- Meeting hosts can instantly **Revoke** a share link, causing any future access to return a 404 response.
