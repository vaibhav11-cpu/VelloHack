# Vinxa Live (Web) 🎙️⚡

> **AI Meeting Notetaker with Live Dual-Stream Transcription & Instant Intelligence**  
> Built for *Escape Velocity 2.0*. Optimized for reliability, live demo execution, and strict privacy by design.

---

## 🏗️ Architecture

```mermaid
flowchart TD
    subgraph Browser["Browser (Chrome / Edge)"]
        CG["Single Consent Gate (Modal)"]
        GM["getUserMedia (mic + echoCancellation)"]
        GD["getDisplayMedia (tab audio check)"]
        AW["AudioWorklet (PCM16 · 16 kHz · mono)"]
        WSC["WebSocket Client (ws:// or wss://)"]
        UI["Next.js App (Passcode protected)"]
        RI["Recording Indicator (pulsing dot + timer)"]
    end

    subgraph Server["Node.js WebSocket Server (:3001)"]
        WSS["WS Handler"]
        STT_MIC["Mic STT Stream (Deepgram nova-2, Diarize: OFF -> 'You')"]
        STT_TAB["Tab STT Stream (Deepgram nova-2, Diarize: ON -> 'Speaker N')"]
        DB[(SQLite WAL Mode + FTS5)]
        LLM["LlmProvider (gemini-2.0-flash / gpt-4o-mini)"]
    end

    subgraph Next["Next.js API & App (:3000)"]
        API["REST API (Passcode/cookie auth)"]
        SHARE["Public View (/n/:token)"]
        EXPORT["Print / PDF (window.print with CSS)"]
    end

    CG -- "User Accepts Consent" --> GM & GD
    GM --> AW
    GD --> AW
    AW -- "Audio chunks tagged source: mic | tab" --> WSC
    WSC -- "WebSocket stream" --> WSS
    WSS -- "mic audio" --> STT_MIC
    WSS -- "tab audio" --> STT_TAB
    STT_MIC -- "transcript (You)" --> WSS
    STT_TAB -- "transcript (Speaker N)" --> WSS
    WSS -- "live transcript events" --> WSC
    WSC --> UI
    UI --> RI

    WSS -- "on stop: full transcript" --> LLM
    LLM -- "strict JSON summary/decisions/tasks" --> WSS
    WSS -- "persist (final segments only)" --> DB

    API -- "read/write with WAL mode" --> DB
    UI -- "passcode cookie" --> API
    SHARE -- "public read-only token" --> API
    UI --> EXPORT
```

---

## ✨ Key Features

1. **Explicit Single Consent Gate:** Audio capture strictly begins only after the user accepts the consent modal.
2. **Persistent Visible Recording Indicator:** High-contrast pulsing red dot with a running `MM:SS` timer, source badges (Mic & Tab), and live stop button.
3. **Dual-Stream Diarization:**
   - **Microphone stream:** Echo cancellation enabled; labeled strictly as **"You"**.
   - **Tab stream:** Captured via `getDisplayMedia`; diarization enabled, labeled as **"Speaker 1, 2, ..."**.
   - **Tab Audio Detection:** Warns immediately if a user shares a tab without enabling "Share tab audio".
4. **Live Streaming Transcript:** Real-time partial (interim) text in muted style and finalized lines in solid color with timestamps under ~2 seconds lag.
5. **Strict Schema AI Meeting Intelligence:** Gemini 2.0 Flash (`gemini-2.0-flash`) produces executive summary, key decisions, and assigned action items validated with Zod.
6. **SQLite WAL Mode + Full-Text Search (FTS5):** Blazing fast keyword searches across titles, transcripts, and AI summaries.
7. **Hard Delete with Full Cascade:** Deleting a meeting purges segments, highlights, share tokens, and triggers clear the FTS5 search index completely.
8. **Public Share Links:** Cryptographically unguessable tokens (`/n/<token>`) allowing read-only viewing without edit/delete rights; can be revoked anytime.
9. **Export & Print:** One-click Markdown file download and native PDF output via `@media print` styling.
10. **Demo Fallback Mode:** Built-in seed script that loads rich meeting transcripts for venue demonstrations.

---

## 🚀 Quickstart & Setup

### 1. Prerequisites
- **Node.js** >= 18.x (tested on v22)
- **npm** >= 9.x
- Supported browsers: **Google Chrome** or **Microsoft Edge**

### 2. Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Configure your API keys in `.env`:
```env
# Speech-To-Text (Deepgram)
STT_PROVIDER=deepgram
DEEPGRAM_API_KEY=your_deepgram_api_key_here
DEEPGRAM_MODEL=nova-3

# Mock STT (OPT-IN ONLY)
# If DEEPGRAM_API_KEY is not set, the server refuses to start unless STT_MOCK=true is explicitly set.
STT_MOCK=false

# LLM for Summarization (Gemini 2.0 Flash)
LLM_PROVIDER=gemini
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.0-flash

# Alternative LLM (OpenAI)
# LLM_PROVIDER=openai
# OPENAI_API_KEY=your_openai_api_key_here
# OPENAI_MODEL=gpt-4o-mini

# Mock LLM Mode (OPT-IN ONLY — for demos without a real key)
# If GEMINI_API_KEY (or OPENAI_API_KEY) is not set, the server refuses to start
# unless LLM_MOCK=true is explicitly set. When active, every generated summary
# is labelled with a visible "MOCK SUMMARY" badge in the UI.
LLM_MOCK=false

# Optional: OpenAI Fallback
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4o-mini

# Server & Access Control
PORT=3001
WS_PORT=3001
DATABASE_PATH=./data/vinxa.db
APP_PASSCODE=your_secure_passcode_here

# Client
NEXT_PUBLIC_WS_URL=ws://localhost:3001
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

### 3. Install & Build
Install all workspace dependencies:
```bash
npm install
npm run build --workspace=@vinxa/shared
```

### 4. Run Live (One Command)
Start both the Next.js frontend and the WebSocket + API backend simultaneously:
```bash
npm run dev
```
- Web Application: [http://localhost:3000](http://localhost:3000)
- WebSocket & API: [http://localhost:3001](http://localhost:3001)

### 5. Seed Demo Data (Optional / Presentation Fallback)
To populate the database with a completed architecture meeting review:
```bash
npm run seed
```

---

## 🧪 Testing

Run the automated test suite verifying SQLite WAL mode, FTS5 prefix search, and hard deletion cascade:
```bash
npm test
```

---

## 🔒 Access Control & Security
- **Workspace Protection:** Accessing `/meetings` or management APIs requires the passcode configured in `APP_PASSCODE`.
- **Public Shares:** Share links at `/n/:token` are strictly read-only and require no authentication. Tokens can be revoked in one click from the meeting detail view.
- **API Keys:** All STT and LLM keys remain on the Node server and are never exposed to the client browser.

---

## ⚠️ Known Limitations
- Tab audio capture relies on Chromium's `getDisplayMedia` tab audio sharing feature (supported on Chrome & Edge on Desktop).
- Speaker diarization on tab audio works best when remote speakers take turns without overlapping speech.
- For optimal audio isolation, wearing headphones is recommended to prevent feedback into the microphone.
