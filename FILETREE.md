# Planned Structure (React + Vite + Express + Supabase PostgreSQL)

pickle-court/
  PRD.md
  AGENTS.md
  WBS.md
  FILETREE.md
  LOG.md
  .agents/
    reference/        schema.md, ui-api.md, user-flows.md
    plans/            phase-1-auth.md, slice-1.md ... slice-5.md
    skills/           grill-me, piv-slice
  client/             React + Vite + TypeScript (no Supabase keys or DB URL)
    vite.config.ts    dev proxy /api -> Express (same-origin in dev)
    src/
      routes/         React Router + UI role guards
      pages/
        public/       availability grid [S2], login, register [P1]
        booker/       book, hold/status, my-bookings         [S3-S4]
        owner/        courts, settings (S2), payments (S4),
                      bookings, walk-ins, blocks (S5)        [OWNER, ADMIN]
        admin/        owners (create, disable, re-enable)
                      (S5)                                   [ADMIN]
      components/
      lib/            api-client (same-origin credentials: include,
                      single-flight refresh)                 [P1]
  server/             Express + TypeScript REST API
    .env.example
    db/
      migrations/     SQL migrations (btree_gist, tables, exclusion
                      constraint, RLS with no public policies)
      seed/           insert-only seed
    src/
      app.ts          Express app setup, JSON/cookie/CSRF middleware
      server.ts       HTTP entrypoint
      routes/         /api/auth, /api/courts, /api/availability,
                      /api/bookings, /api/owner, /api/admin, /api/jobs
      modules/
        auth/         custom JWT cookies, refresh rotation,
                      guards, CSRF, rate-limit               [P1]
        owners/       owner account management (ADMIN only)  [S5]
        courts/       [S2]
        settings/     [S2]
        availability/ [S2]
        bookings/     service, rules, transitions            [S1, S3-S5]
        payments/     private Supabase Storage upload/stream/review [S3-S4]
        jobs/         sleep/restart-safe sweep               [S3, S5]
      lib/            db, storage (Supabase private bucket),
                      time (venue timezone), env
    tests/
      integration/    auth, constraints, concurrency, expiry, RLS, permissions
  tests/
    e2e/