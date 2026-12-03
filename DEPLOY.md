# Deploying Vinxa Live

## Recommended Architecture

Vinxa Live consists of two runtime services:

1. **API & WebSocket Server (`@vinxa/server`)** — stateful Node.js HTTP + WebSocket server with an embedded SQLite database (`better-sqlite3`).
   - **Recommended host:** A single small VM (e.g. Hetzner, DigitalOcean Droplet, AWS Lightsail) or persistent-disk container host (e.g. Railway, Render, Fly.io) using [`server/Dockerfile`](server/Dockerfile) or [`docker-compose.yml`](docker-compose.yml).
   - **Why:** SQLite requires a persistent local disk volume (`/data`), and long-lived WebSocket connections (`wss://`) require a non-serverless Node process.
2. **Web Frontend (`@vinxa/web`)** — Next.js 15 App Router frontend.
   - **Recommended host:** A Node/Next.js host such as **Vercel**, **Render**, **Railway**, or a second process on the same VM.

---

## 1. Security & Secrets Rules

- **Never commit `.env` or API keys** to git or bake them into Docker images (`.dockerignore` excludes `.env`, `data/`, and `*.db*`).
- Inject all secrets via your host's environment variable / secret manager.
- **Database seeding is manual only:** `server/src/db/seed.ts` is never executed on server startup and refuses to run when `NODE_ENV=production` unless `--force` is explicitly passed.

---

## 2. Environment Variables

### Server (`@vinxa/server`)

| Variable | Example / Required | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Enables `SameSite=None; Secure` cross-origin cookies and strict CORS. |
| `HOST` | `0.0.0.0` | Listen address inside container/VM. |
| `PORT` | `3001` | HTTP + WebSocket port. |
| `DATABASE_PATH` | `/data/vinxa.db` | Must point to a **persistent volume** mount. |
| `APP_PASSCODE` | *(secret)* | Required. Workspace passcode used to sign auth tokens. |
| `AUTH_TOKEN_TTL_SECONDS` | `14400` | Optional. Lifetime of short-lived HMAC auth tokens in seconds (default: `14400` = 4 hours). |
| `ALLOWED_ORIGIN` | `https://app.yourdomain.com` | Comma-separated allowed browser origins for CORS (`Access-Control-Allow-Credentials: true`). |
| `DEEPGRAM_API_KEY` | *(secret)* | Required unless `STT_MOCK=true`. |
| `DEEPGRAM_MODEL` | `nova-3` | Deepgram model name. |
| `STT_MOCK` | `false` | Must be `false` in production. |
| `LLM_PROVIDER` | `gemini` (or `openai`) | Primary LLM provider. |
| `GEMINI_API_KEY` | *(secret)* | Required when `LLM_PROVIDER=gemini` and `LLM_MOCK=false`. |
| `GEMINI_MODELS` | `gemini-3.8-flash,gemini-3.5-flash-lite,gemini-flash-lite-latest` | Ordered comma-separated list of Gemini models tried with retry/backoff in order. |
| `OPENAI_API_KEY` | *(secret)* | Optional fallback or primary if `LLM_PROVIDER=openai`. |
| `LLM_MOCK` | `false` | Must be `false` in production. |

### Web Frontend (`@vinxa/web`)

| Variable | Example | Notes |
|---|---|---|
| `NEXT_PUBLIC_WS_URL` | `wss://api.yourdomain.com` | Public `wss://` WebSocket endpoint for the server. |
| `NEXT_PUBLIC_API_URL` | `https://api.yourdomain.com` | Public `https://` HTTP endpoint for the server (falls back to `NEXT_PUBLIC_WS_URL` with `https://` if omitted). |
| `APP_PASSCODE` | *(same secret as server)* | Checked in `next.config.ts` at runtime (pass `SKIP_ENV_VALIDATION=true` only during CI/Docker image build if secrets aren't mounted at build time). |

---

## 3. HTTPS, `wss://`, and Cross-Domain Cookies

### Reverse Proxy (Caddy example for a VM)

Place Caddy (or Nginx / Cloudflare / host TLS) in front of the server so browsers connect over `https://` and `wss://`. Caddy automatically provisions Let's Encrypt TLS and proxies WebSockets:

```caddyfile
api.yourdomain.com {
    reverse_proxy 127.0.0.1:3001
}
```

If using Nginx, ensure `Upgrade` and `Connection "upgrade"` headers and `X-Forwarded-Proto $scheme` are forwarded:

```nginx
location / {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 3600s;
}
```

### Cross-Domain Authentication (Token-First, No Cross-Site Cookie Dependency)

When the web app (`https://app.yourdomain.com`) and API server (`https://api.yourdomain.com`) are on different domains/subdomains:
1. Set `ALLOWED_ORIGIN=https://app.yourdomain.com` on the server.
2. Both services must be served over **HTTPS** (`https://` and `wss://`).
3. **REST API (`/api/*`):** `loginAndGetToken()` exchanges the workspace passcode at `POST /api/auth/login` for a 24-hour HMAC-signed short-lived token (stored in `sessionStorage`) and `fetchWithAuth()` sends `Authorization: Bearer <token>` on every protected request. Because `Authorization: Bearer` is used, **REST calls work across completely different domains even when browsers block third-party `SameSite=None` cookies** (e.g. Safari ITP or private windows).
4. **WebSocket (`wss://`):** Connects with `?token=<short-lived-token>` (no cookies required).
5. **Cookie (`vinxa_auth`):** `/api/auth/login` also sets `vinxa_auth` (`SameSite=None; Secure` over HTTPS, `SameSite=Lax` in local HTTP dev) as a secondary fallback, and `/health` returns only `{"status":"ok"}` to unauthenticated callers (detailed `sttMode`/`llmMode` only when authenticated).

---

## 4. Deploying the Server (Docker / VM)

```bash
# Build & start with persistent SQLite volume (/data)
docker compose up -d --build
```

Verify health and active modes (no secrets printed):

```bash
curl -s https://api.yourdomain.com/health
# Expected: {"status":"ok","time":"...","sttMode":"deepgram","llmMode":"gemini"}
```

Check startup logs:

```bash
docker compose logs server | grep "Provider Modes"
# Expected: 🧠 Provider Modes: STT=deepgram (...), LLM=gemini (...)
```

---

## 5. Deploying the Web App

1. Build workspace dependencies and Next.js app:
   ```bash
   npm run build --workspace=@vinxa/shared
   npm run build --workspace=@vinxa/web
   ```
2. Start with:
   ```bash
   npm run start --workspace=@vinxa/web
   ```
   (On Vercel, set the Root Directory to `web` or configure monorepo build command `npm run build --workspace=@vinxa/shared && npm run build --workspace=@vinxa/web`, and set `NEXT_PUBLIC_WS_URL` + `NEXT_PUBLIC_API_URL` + `APP_PASSCODE` in Project Environment Variables.)
