# Planned Structure (React + Vite + Express + Supabase PostgreSQL)

pickle-court/
  .gitignore          recursive ignore for node_modules, dist, .env
  eslint.config.mjs   ESLint 9 flat config for client/ and server/
  package.json        npm workspaces + concurrently dev runner
  README.md           quickstart, env setup, and AI agent handoff guide
  PRD.md
  AGENTS.md
  WBS.md
  FILETREE.md
  LOG.md
  scripts/
    check-no-ai.mjs   branch guard failing on forbidden feature files, deps, or terms
  .agents/
    reference/        schema.md, ui-api.md, user-flows.md
    plans/            phase-1-auth.md, slice-1.md ... slice-6.md,
                      multi-owner.md, dashboard.md, ui-redesign.md,
                      split-hours.md, audit-trail.md
    skills/           frontend-design, grill-me, piv-slice
  client/             React + Vite + TypeScript + Tailwind CSS v4 (no Supabase keys or DB URL)
    vite.config.ts    dev proxy /api -> Express (same-origin in dev)
    src/
      context/        AuthContext (in-memory user + BroadcastChannel sync)
      routes/         React Router + ProtectedRoute role guards
      pages/
        public/       AvailabilityPage (/, slot pick), LoginPage, RegisterPage [P1, S2, S3]
        booker/       BookingConfirmPage (/book), BookingDetailPage (/bookings/:id),
                      MyBookingsPage (/my-bookings)          [S3]
        owner/        OwnerBookingsPage (/owner/bookings) [S5],
                      OwnerPaymentsPage (/owner/payments) [S4],
                      OwnerCourtsPage (/owner/courts),
                      OwnerSettingsPage (/owner/settings)    [S2] [OWNER, ADMIN]
        admin/        AdminOwnersPage (/admin/owners — create,
                      disable, re-enable OWNER accounts)     [S5] [ADMIN]
      components/     Alert.tsx, BookingHistoryPanel.tsx, CancelBookingModal.tsx,
                      Icons.tsx, Modal.tsx, PortalLayout.tsx, StatusBadge.tsx
      lib/            api-client.ts (same-origin credentials: include,
                      Web Locks single-flight refresh)       [P1],
                      ui.ts (Tailwind tokens, status/slot maps, button/control classes),
                      venue-api.ts (courts, settings, availability) [S2],
                      booking-api.ts (book, mine, detail, proof FormData,
                      cancel, owner bookings/payments, walk-ins, blocks,
                      no-show, proof blob)                   [S3-S5],
                      admin-api.ts (owner account CRUD)      [S5]
  server/             Express + TypeScript REST API
    .env.example
    vitest.config.ts
    db/
      migrate.ts      TLS-aware node-pg-migrate runner (also locks pgmigrations RLS)
      migrations/     0001_phase1_auth.sql (users, refresh_tokens, RLS),
                      0002_slice1_bookings.sql (btree_gist, venue_settings,
                      courts, bookings, exclusion constraint, RLS),
                      0003_court_owner_scoping.sql (courts.owner_id FK + idx),
                      0004_multi_owner_venues.sql (venues, courts.venue_id,
                      per-venue venue_settings, RLS),
                      0005_split_hour_bookings.sql (bookings.booking_group_id
                      UUID NULL + partial index),
                      0006_booking_audit_trail.sql (append-only
                      booking_audit_logs, immutability triggers, RLS)
      seed/           index.ts (insert-only 2 demo owners with venues,
                      ADMIN, per-venue settings, default courts)
    src/
      app.ts          Express app setup, cookie/CSRF/JSON middleware,
                      /api/health, /api/auth, /api/courts, /api/availability,
                      /api/bookings, /api/jobs, /api/owner/*, /api/admin/*
      server.ts       HTTP entrypoint, startup catch-up sweep, shutdown
      routes/         auth.ts (/api/auth/*), public.ts (/api/venues,
                      /api/courts, /api/availability), bookings.ts (/api/bookings/*),
                      jobs.ts (/api/jobs/sweep), owner.ts (/api/owner/*),
                      admin.ts (/api/admin/*)
      modules/
        auth/         types, password, tokens, cookies, validation,
                      csrf, rate-limit, sessions, guards, service [P1]
        owners/       validation.ts, service.ts
                      (create/disable/re-enable OWNER + venue) [S5, MO]
        venues/       validation.ts, service.ts [MO]
        courts/       validation.ts, service.ts (CRUD, deactivate warn,
                      reactivate)                            [S2]
        settings/     validation.ts, service.ts (per-venue)  [S2, MO]
        availability/ service.ts (venue tz grid, zero PII)   [S2]
        bookings/     types.ts, rules.ts, validation.ts, audit.ts
                      (transactional append-only history), service.ts
                      (online, walk-in, block, cancel, approve, reject,
                      no-show, sweep, owner list, user->court locks) [S1, S3-S5]
        payments/     service.ts (atomic one-time proof upload,
                      Express-only proof streaming, GET /api/owner/payments
                      tabbed queue & counts)                 [S3-S4]
        jobs/         sweep.ts (sleep/restart-safe sweep)    [S3, S5]
      lib/            db.ts, env.ts, time.ts (whole-hour venue tz helpers),
                      storage.ts (magic-byte check + private Supabase REST)
    tests/
      helpers/        reset-db.ts (privileged core migration & test reset helper)
      unit/           auth.test.ts, time.test.ts, slice2.test.ts,
                      slice3.test.ts, slice4.test.ts, slice5.test.ts,
                      split-hours.test.ts, audit-trail.test.ts,
                      owner-payments.test.ts
      integration/    auth/auth.integration.test.ts,
                      bookings/bookings.integration.test.ts,
                      slice2/slice2.integration.test.ts,
                      slice3/slice3.integration.test.ts,
                      slice4/slice4.integration.test.ts,
                      slice5/slice5.integration.test.ts,
                      slice6/slice6.integration.test.ts,
                      multi-owner/multi-owner.integration.test.ts,
                      split-hours/split-hours.integration.test.ts,
                      audit-trail/audit-trail.integration.test.ts,
                      owner-payments/owner-payments.integration.test.ts (pickle_test)
  tests/
    e2e/