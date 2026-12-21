# Pickle Court

Multi-owner pickleball court booking platform built with:

- **Frontend:** React + Vite + TypeScript (`client/`)
- **Backend:** Express + TypeScript REST API (`server/`)
- **Database:** Supabase PostgreSQL (accessed only by `server/`, using `pg` + `node-pg-migrate`)
- **Auth:** Custom JWT (HS256) in `HttpOnly`, `SameSite=Lax` cookies + Argon2id + Origin CSRF check (no Supabase Auth)
- **File storage:** Private Supabase Storage bucket for payment proofs, accessed only through Express

## Quickstart

1. **Install dependencies** (root, `client/`, and `server/` workspaces):
   ```bash
   npm install
   ```

2. **Create `server/.env` from the tracked example file:**
   ```bash
   cp server/.env.example server/.env
   ```
   (On Windows PowerShell: `Copy-Item server/.env.example server/.env`)

   Fill in:
   - `DATABASE_URL` — dev Supabase PostgreSQL connection string (Direct port `5432` or Supavisor Session Pooler port `5432`; avoid Transaction Pooler port `6543`).
   - `TEST_DATABASE_URL` — a **separate** PostgreSQL database for integration tests (never production or `DATABASE_URL`).
   - `ACCESS_TOKEN_SECRET` and `REFRESH_TOKEN_SECRET` — two distinct random secrets (minimum 32 bytes each, e.g. `openssl rand -base64 48`).
   - Optional: `OWNER_EMAIL` / `OWNER_PASSWORD`, `OWNER2_EMAIL` / `OWNER2_PASSWORD`, `ADMIN_EMAIL` / `ADMIN_PASSWORD` (used only by `npm run seed`).
   - Optional: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET`, `SWEEP_JOB_SECRET` (for private payment-proof uploads and `/api/jobs/sweep`).

   > Never commit `server/.env` or put server secrets, Supabase keys, or DB URLs in `client/`. Only `server/.env.example` is tracked in git.

3. **Run database migrations:**
   ```bash
   npm run migrate
   ```

4. **Seed demo accounts & venues (optional, insert-only):**
   ```bash
   npm run seed
   ```

5. **Start frontend and backend together:**
   ```bash
   npm run dev
   ```
   - Frontend (Vite): `http://localhost:5173` (proxies `/api` → Express same-origin)
   - Backend (Express): `http://localhost:3001`

## Core Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start `client/` and `server/` together |
| `npm run dev:client` | Start Vite frontend only |
| `npm run dev:server` | Start Express backend only |
| `npm run migrate` | Apply pending SQL migrations in `server/db/migrations/` |
| `npm run seed` | Run insert-only demo seed (`server/db/seed/index.ts`) |
| `npm run lint` | Run ESLint across workspaces |
| `npm run typecheck` | Run TypeScript checks in `server/` and `client/` |
| `npm test` | Run unit tests + real-PostgreSQL integration tests on `TEST_DATABASE_URL` |
| `npm run build` | Build `server/` and `client/` for production |

## Working With an AI Coding Agent

Tell your agent to read these files first before making changes:

- [`AGENTS.md`](AGENTS.md) — architecture, domain invariants, security rules, and workflow guardrails
- [`FILETREE.md`](FILETREE.md) — repository layout and module map
- [`WBS.md`](WBS.md) — completed and upcoming milestones
- [`LOG.md`](LOG.md) — current status, verification history, and key decisions

Additional references live in [`.agents/reference/`](.agents/reference/) (`schema.md`, `ui-api.md`, `user-flows.md`), [`PRD.md`](PRD.md), and [`.agents/plans/`](.agents/plans/) (next paused plans: `dashboard.md` and `ui-redesign.md`).
