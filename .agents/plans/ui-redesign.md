# UI Redesign: Pickle Court Portal Layout & Navigation
Status: Paused (waiting for `.agents/plans/multi-owner.md` to be approved and implemented first; `My Venue` will reflect each owner's own venue).
Reference layout: `.agents/reference/owner-portal.png` (structure and navigation hierarchy only — strictly Pickle Court name, custom emblem, colors, and local SVG court artwork; zero FREAC branding or external assets).

## 1. Goal(s)

Unify all React pages in `client/` under a clean, responsive portal layout inspired by `.agents/reference/owner-portal.png` while preserving 100% of Pickle Court's identity, business rules, database schema, and existing Express REST APIs:

- **Shared Portal Shell (`client/src/components/PortalLayout.tsx`, `client/src/components/Icons.tsx`):**
  - **Top bar** (deep Pickle Court forest green `#0b3d2b`, sticky):
    - Left: mobile menu toggle (`< 900px`) + custom Pickle Court inline SVG emblem + `"Pickle Court"` wordmark + subtle role subtitle (`"Owner Portal"` / `"Admin Portal"` / `"Booker Portal"` / `"Court Booking"`).
    - Right: **notification-free** profile area (no notification bell) displaying circular initials avatar (pickle-lime `#d4ee7c` with dark forest text), user full name, and email (or `Sign in` / `Register` buttons when logged out).
  - **Left sidebar** (evergreen `#0f4733`, fixed width `240px` on desktop; collapsible slide-over drawer with backdrop and Esc/navigation auto-close on mobile `< 900px`):
    - Shown for authenticated users (`OWNER`, `ADMIN`, `BOOKER`), with crisp inline SVG icons and a soft highlighted active pill (`NavLink`).
    - **Logout** button with icon pinned to the bottom of the sidebar.
    - Unauthenticated visitors on `/`, `/login`, `/register` see the clean top bar without an empty sidebar.
  - **Main content canvas** (`#f4f7f5`):
    - Consistent page header with bold title (`h1`), concise subtitle, and contextual primary action button (never a dead button).
    - Clean white cards (`#ffffff`, soft shadow, subtle sage border) with loading, empty, and error states on every page.
- **Role-Based Navigation & Pages (showing ONLY pages backed by existing Express endpoints):**
  - **`OWNER` sidebar:**
    1. **Dashboard** (`/owner/dashboard`) — `OwnerDashboardPage.tsx` (NEW): today's bookings count & schedule, pending payment reviews count & preview, active courts count — all fetched from existing `GET /api/owner/bookings`, `GET /api/owner/courts`, and `GET /api/owner/settings` (real data only).
    2. **Bookings** (`/owner/bookings`) — `OwnerBookingsPage.tsx`: filters, pagination, walk-in form, maintenance block form, cancel, no-show.
    3. **My Venue** (`/owner/venue`) — `OwnerVenuePage.tsx` (NEW): single Pickle Court venue card with local Pickle Court SVG court header artwork, active status pill, operating hours & timezone from `GET /api/owner/settings`, real court count & hourly rate range from `GET /api/owner/courts`, and 4 working action buttons: **Edit** (`/owner/settings`), **Courts** (`/owner/courts`), **Availability** (`/`), and **Bookings** (`/owner/bookings`). Single venue only — no `Add Venue`, no `Delete Venue`, no dead promo/pricing button.
    4. **Courts** (`/owner/courts`) — `OwnerCourtsPage.tsx`: add, edit, rate, deactivate, reactivate (scoped to own courts for `OWNER`, all courts + owner assignment for `ADMIN`).
    5. **Payments** (`/owner/payments`) — `OwnerPaymentsPage.tsx`: proof review queue, Express-streamed proof preview, approve, reject with required reason.
    6. **Settings** (`/owner/settings`) — `OwnerSettingsPage.tsx`: venue rules (read-only for `OWNER`, editable for `ADMIN`).
    - Bottom: **Logout**.
  - **`ADMIN` sidebar:**
    - Same 6 pages above, plus **Users** (`/admin/owners`) — `AdminOwnersPage.tsx` (owner accounts create, disable, re-enable) under an `ADMINISTRATION` section divider, and **Logout** at the bottom.
  - **`BOOKER` sidebar:**
    - Simpler navigation in the exact same visual shell: **Book a Court** (`/`), **My Bookings** (`/my-bookings`), and **Logout** at the bottom.
  - **Smart post-login routing (`LoginPage.tsx`):**
    - Explicit `?next=...` redirect always wins; otherwise `OWNER`/`ADMIN` land on `/owner/dashboard` and `BOOKER` lands on `/`. `/owner` redirects to `/owner/dashboard`; `/admin` redirects to `/admin/owners`.

## 2. Success Criteria

- [ ] **Brand & reference fidelity:**
  - Uses Pickle Court's name, custom inline SVG logo, forest-green/emerald/pickle-lime palette, and local SVG court banner artwork; zero occurrences of `FREAC`, external stock URLs, or notification bells anywhere in `client/`.
  - Top bar shows notification-free profile area (initials avatar, name, email); left sidebar shows icons, highlighted active item, and bottom-pinned Logout; sidebar collapses into an accessible mobile drawer (`< 900px`).
- [ ] **Role-scoped navigation & protected routes (Express remains the real enforcement):**
  - `OWNER` sees Dashboard, Bookings, My Venue, Courts, Payments, Settings, Logout (no `Users` link).
  - `ADMIN` sees all 6 Owner items plus `Users` (`/admin/owners`) and Logout.
  - `BOOKER` sees Book a Court (`/`), My Bookings (`/my-bookings`), and Logout.
  - Direct URL visits enforce `<ProtectedRoute>` (guest -> `/login?next=...`, wrong role -> `"Not authorized"`, loading state with no protected-content flash) while Express continues enforcing JWT cookies, `is_active`, roles, and `courts.owner_id` ownership on every API call.
- [ ] **Real data only & zero dead buttons:**
  - `OwnerDashboardPage` renders real today's bookings, real pending payment reviews, and real active court counts from existing endpoints (no hardcoded/mock numbers or charts).
  - `OwnerVenuePage` renders one single-venue card with real court count, real rate range (handling 0 courts, single rate, and min–max range cleanly), and 4 working links (`Edit`, `Courts`, `Availability`, `Bookings`), with NO `Add Venue`, `Delete Venue`, or dead buttons.
  - Every page includes clear loading, empty, and error states.
- [ ] **Zero backend/schema/rule changes:**
  - No changes to `server/` source code, SQL migrations, or API contracts.
- [ ] **Checks pass:**
  - `npm run lint`, `npm run typecheck`, `npm run build`, and `npm test` all exit `0`.
  - `client/src` and `client/dist` contain zero `FREAC` strings and zero secret/storage matches (`supabase|DATABASE_URL|service_role|postgresql://|localStorage|sessionStorage|Authorization`).

## 3. Documentation to Reference

- [.agents/reference/owner-portal.png](../reference/owner-portal.png) — Layout, sidebar, top bar, and venue-card composition reference
- [ui-api.md](../reference/ui-api.md) — Views, routes, role visibility, and existing Express endpoints
- [user-flows.md](../reference/user-flows.md) — Updated Visitor, Booker, Owner, and Admin navigation & screen flows
- [PRD.md](../../PRD.md) — Single-venue scope, role privileges, and Out-of-Scope Phase 2 guardrails
- [AGENTS.md](../../AGENTS.md) — Security, no-backend-bypass, and verification rules
- [FILETREE.md](../../FILETREE.md) & [LOG.md](../../LOG.md) — Client component/page structure and project log

## 4. Task List

1. **Shared layout & icon components (`client/src/components/`):**
   - Create `client/src/components/Icons.tsx`: lightweight inline SVG icons (`Dashboard`, `Calendar`, `Venue`, `Courts`, `Payments`, `Settings`, `Users`, `Logout`, `Menu`, `Close`, `Edit`, `Availability`, `Clock`, `PickleLogo`) — zero external dependencies.
   - Create `client/src/components/PortalLayout.tsx`: sticky dark-green top bar (brand + portal label, mobile drawer button, notification-free profile chip with initials avatar/name/email or Sign in/Register for guests), role-scoped dark-evergreen left sidebar with `NavLink` active highlight and bottom-pinned Logout, mobile slide-over drawer with backdrop + Escape/route-change close, and main content canvas.
2. **New Owner/Admin pages (`client/src/pages/owner/`):**
   - Create `client/src/pages/owner/OwnerDashboardPage.tsx` (`/owner/dashboard`): loads `fetchOwnerSettings()`, `fetchOwnerCourts()`, today's bookings (`fetchOwnerBookings({ date_from: today, date_to: today, limit: 50 })`), and pending payment proofs (`fetchOwnerBookings({ status: 'PENDING', proof_submitted: true, limit: 50 })`) in parallel; displays 3 KPI cards (`Today's Bookings`, `Pending Payment Reviews`, `Active Courts`) + `Today's Schedule` table + `Payments Awaiting Review` list with links to `/owner/bookings` and `/owner/payments`, plus Refresh primary action and loading/empty/error states.
   - Create `client/src/pages/owner/OwnerVenuePage.tsx` (`/owner/venue`): loads `fetchOwnerCourts()` and `fetchOwnerSettings()` in parallel; renders the single Pickle Court venue card with local SVG court banner artwork, active status pill, operating hours + timezone + proof rule summary, computed court count and hourly rate range (`PHP min–max/hr` / single rate / `No rates yet`), and the 4 working action buttons (`Edit` -> `/owner/settings`, `Courts` -> `/owner/courts`, `Availability` -> `/`, `Bookings` -> `/owner/bookings`), plus loading/empty/error states.
3. **Update routing & page headers (`client/src/`):**
   - Update `client/src/App.tsx`: wrap routes in `<PortalLayout>`, register `/owner/dashboard` (`OwnerDashboardPage`), `/owner/venue` (`OwnerVenuePage`), redirect `/owner` -> `/owner/dashboard`, keep `/owner/bookings`, `/owner/courts`, `/owner/payments`, `/owner/settings`, `/admin/owners`, `/admin` -> `/admin/owners`, `/`, `/book`, `/my-bookings`, `/bookings/:id`, `/login`, `/register` with exact `ProtectedRoute` role lists.
   - Update `client/src/pages/public/LoginPage.tsx`: default post-login destination is `/owner/dashboard` for `OWNER`/`ADMIN` and `/` for `BOOKER` when no `?next=` query parameter is present.
   - Polish page headers & empty/loading/error states on existing pages (`AvailabilityPage`, `MyBookingsPage`, `OwnerBookingsPage`, `OwnerCourtsPage`, `OwnerPaymentsPage`, `OwnerSettingsPage`, `AdminOwnersPage`, `ProtectedRoute`) so every screen fits the new white-card + page-header layout cleanly (no dead buttons, no behavior or API changes).
4. **Styles (`client/src/styles.css`):**
   - Implement the Pickle Court portal theme (dark forest `#0b3d2b` top bar, evergreen `#0f4733` sidebar, pickle-lime `#d4ee7c` avatar & active accents, light sage `#f4f7f5` canvas, crisp white cards, KPI stat grid, single-venue card with SVG court banner & pill action buttons, responsive mobile drawer `< 900px`).
5. **Verification & docs:**
   - Run `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, FREAC-string scan, and client secret/storage scan.
   - Confirm `server/` files and migrations are untouched (`git diff -- server/`).
   - Update `FILETREE.md`, `LOG.md`, and `.agents/plans/ui-redesign.md` (do not commit until approved).

### Out of Scope
- Any backend, database schema, migration, or API contract change.
- Multi-venue features (`Add Venue`, `Delete Venue`), pricing/promotions, Open Play, Step Dance, Customer CRM, Financial/Revenue reports, Payouts, or notification bells.

## 5. Validation Strategy

1. `npm run lint`, `npm run typecheck`, `npm run build` — exit `0`.
2. `Select-String` scan on `client/src` and `client/dist`:
   - Zero matches for `FREAC|freac|Serve First|Toledo|Ibarra`.
   - Zero matches for `supabase|DATABASE_URL|service_role|postgresql://|localStorage|sessionStorage|Authorization`.
3. `git status -s` confirms zero unintended changes under `server/` (only Slice 6 changes if not yet committed, and zero UI-redesign server changes).
4. `npm test` — all existing unit & real-PostgreSQL integration tests continue passing (`72/72`).
5. Manual browser walkthrough across `BOOKER`, `OWNER` (with courts and with 0 courts), `ADMIN`, and desktop + mobile widths (`< 900px` collapsible drawer).

## 6. Desired Codebase Structure

**Client (`client/src/`)**
- `[NEW]` `client/src/components/Icons.tsx` — Pickle Court emblem + crisp inline SVG navigation/action icons
- `[NEW]` `client/src/components/PortalLayout.tsx` — Shared top bar, collapsible role-scoped left sidebar, bottom Logout, and main canvas
- `[NEW]` `client/src/pages/owner/OwnerDashboardPage.tsx` — `/owner/dashboard` real-data KPI cards + today's bookings + pending payment reviews
- `[NEW]` `client/src/pages/owner/OwnerVenuePage.tsx` — `/owner/venue` single-venue card with SVG court banner, court count, rate range, and 4 action buttons (`Edit`, `Courts`, `Availability`, `Bookings`)
- `[MOD]` `client/src/App.tsx` — Mount `PortalLayout` and wire `/owner/dashboard`, `/owner/venue`, `/owner` redirect
- `[MOD]` `client/src/pages/public/LoginPage.tsx` — Role-aware default redirect (`/owner/dashboard` for staff, `/` for booker) when `?next=` is absent
- `[MOD]` `client/src/pages/owner/OwnerCourtsPage.tsx`, `OwnerBookingsPage.tsx`, `OwnerPaymentsPage.tsx`, `OwnerSettingsPage.tsx`, `client/src/pages/admin/AdminOwnersPage.tsx`, `client/src/pages/booker/MyBookingsPage.tsx`, `client/src/pages/public/AvailabilityPage.tsx` — Align headers, white cards, and responsive states with the shared portal shell
- `[MOD]` `client/src/styles.css` — Pickle Court portal shell, sidebar/drawer, KPI cards, and single-venue card styles

**Docs**
- `[NEW]` `.agents/plans/ui-redesign.md` — This redesign plan
- `[MOD]` `.agents/reference/ui-api.md`, `.agents/reference/user-flows.md` — Updated views, portal navigation, and role flows
- `[MOD]` `FILETREE.md`, `LOG.md` — Updated after implementation and verification
