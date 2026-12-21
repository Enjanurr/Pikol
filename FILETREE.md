# Planned Structure (React + Vite + Express + Supabase PostgreSQL)

pickle-court/
  .gitignore          recursive ignore for node_modules, dist, .env
  eslint.config.mjs   ESLint 9 flat config for client/ and server/
  package.json        npm workspaces + concurrently dev runner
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
      context/        AuthContext (in-memory user + BroadcastChannel sync)
      routes/         React Router + ProtectedRoute role guards
      pages/
        public/       AvailabilityPage (/, slot pick), LoginPage, RegisterPage [P1, S2, S3]
        booker/       BookingConfirmPage (/book), BookingDetailPage (/bookings/:id),
                      MyBookingsPage (/my-bookings)          [S3]
        owner/        OwnerPaymentsPage (/owner/payments) [S4],
                      OwnerCourtsPage (/owner/courts),
                      OwnerSettingsPage (/owner/settings) [S2];
                      bookings, walk-ins, blocks (S5)        [OWNER, ADMIN]
        admin/        owners (create, disable, re-enable)
                      (S5)                                   [ADMIN]
      components/
      lib/            api-client.ts (same-origin credentials: include,
                      Web Locks single-flight refresh)       [P1],
                      venue-api.ts (courts, settings, availability) [S2],
                      booking-api.ts (book, mine, detail, proof FormData,
                      cancel, owner payments & proof blob)   [S3, S4]
  server/             Express + TypeScript REST API
    .env.example
    vitest.config.ts
    db/
      migrate.ts      TLS-aware node-pg-migrate runner (also locks pgmigrations RLS)
      migrations/     0001_phase1_auth.sql (users, refresh_tokens, RLS),
                      0002_slice1_bookings.sql (btree_gist, venue_settings,
                      courts, bookings, exclusion constraint, RLS)
      seed/           index.ts (insert-only OWNER/ADMIN, venue_settings, 3 courts)
    src/
      app.ts          Express app setup, cookie/CSRF/JSON middleware,
                      /api/health, /api/auth, /api/courts, /api/availability,
                      /api/bookings, /api/jobs, /api/owner/*, /api/admin/ping
      server.ts       HTTP entrypoint + graceful shutdown
      routes/         auth.ts (/api/auth/*), public.ts (/api/courts,
                      /api/availability), bookings.ts (/api/bookings/*),
                      jobs.ts (/api/jobs/sweep), owner.ts (/api/owner/*)
      modules/
        auth/         types, password, tokens, cookies, validation,
                      csrf, rate-limit, sessions, guards, service [P1]
        owners/       owner account management (ADMIN only)  [S5]
        courts/       validation.ts, service.ts (CRUD, deactivate warn,
                      reactivate)                            [S2]
        settings/     validation.ts, service.ts (singleton)  [S2]
        availability/ service.ts (venue tz grid, zero PII)   [S2]
        bookings/     types.ts, rules.ts, validation.ts, service.ts
                      (createOnlineBooking, listMyBookings, getBookingById,
                      listOwnerBookings, approveBooking, rejectBooking,
                      cancelBooking, user->court locks, DB-time expiry) [S1, S3-S4]
        payments/     service.ts (atomic one-time proof upload,
                      Express-only proof streaming)          [S3-S4]
        jobs/         sweep.ts (sleep/restart-safe sweep)    [S3, S5]
      lib/            db.ts, env.ts, time.ts (whole-hour venue tz helpers),
                      storage.ts (magic-byte check + private Supabase REST)
    tests/
      unit/           auth.test.ts, time.test.ts, slice2.test.ts,
                      slice3.test.ts, slice4.test.ts
      integration/    auth/auth.integration.test.ts,
                      bookings/bookings.integration.test.ts,
                      slice2/slice2.integration.test.ts,
                      slice3/slice3.integration.test.ts,
                      slice4/slice4.integration.test.ts (pickle_test)
  tests/
    e2e/