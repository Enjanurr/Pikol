import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { BTN_GHOST_LIGHT, BTN_LIME, getUserInitials } from '../lib/ui';
import {
  BookingsIcon,
  CalendarIcon,
  CloseIcon,
  CourtsIcon,
  LogoutIcon,
  MenuIcon,
  PaymentsIcon,
  PickleLogo,
  SettingsIcon,
  UsersIcon,
} from './Icons';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
}

interface PortalLayoutProps {
  children: ReactNode;
}

function SidebarNav({
  items,
  adminItems,
  onNavigate,
  onLogout,
  showPublicLinks,
}: {
  items: NavItem[];
  adminItems: NavItem[];
  onNavigate?: () => void;
  onLogout: () => void;
  showPublicLinks: boolean;
}) {
  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `relative flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
      isActive
        ? 'bg-white/14 font-semibold text-white'
        : 'font-medium text-white/80 hover:bg-white/8 hover:text-white'
    }`;

  return (
    <div className="flex h-full flex-col">
      <nav aria-label="Primary navigation" className="flex-1 space-y-1 px-3 py-4">
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            onClick={onNavigate}
            className={linkClass}
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span
                    className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-lime"
                    aria-hidden="true"
                  />
                )}
                <span className={isActive ? 'text-lime' : 'text-white/70'}>{item.icon}</span>
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        ))}

        {adminItems.length > 0 && (
          <div className="pt-4">
            <div className="mb-1.5 border-t border-white/12 pt-3 px-3 text-xs font-medium text-white/60">
              Administration
            </div>
            <div className="space-y-1">
              {adminItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  className={linkClass}
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <span
                          className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-lime"
                          aria-hidden="true"
                        />
                      )}
                      <span className={isActive ? 'text-lime' : 'text-white/70'}>{item.icon}</span>
                      <span>{item.label}</span>
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        )}

        {showPublicLinks && (
          <div className="mt-4 border-t border-white/12 pt-3 space-y-1">
            <NavLink to="/" end onClick={onNavigate} className={linkClass}>
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span
                      className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-lime"
                      aria-hidden="true"
                    />
                  )}
                  <span className={isActive ? 'text-lime' : 'text-white/70'}>
                    <CalendarIcon />
                  </span>
                  <span>Availability</span>
                </>
              )}
            </NavLink>
          </div>
        )}
      </nav>

      <div className="border-t border-white/12 p-3">
        <button
          type="button"
          onClick={() => {
            onNavigate?.();
            onLogout();
          }}
          className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium text-white/85 transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <LogoutIcon className="h-5 w-5 text-white/75" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );
}

export function PortalLayout({ children }: PortalLayoutProps) {
  const { user, loading, logout } = useAuth();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [drawerOpen]);

  const roleSubtitle =
    user?.role === 'OWNER'
      ? 'Owner Portal'
      : user?.role === 'ADMIN'
        ? 'Admin Portal'
        : user?.role === 'BOOKER'
          ? 'Player Portal'
          : 'Court Booking';

  const bookerItems: NavItem[] = [
    { to: '/', label: 'Book a court', icon: <CalendarIcon />, end: true },
    { to: '/my-bookings', label: 'My bookings', icon: <BookingsIcon /> },
  ];

  const staffItems: NavItem[] = [
    { to: '/owner/bookings', label: 'Bookings', icon: <BookingsIcon /> },
    { to: '/owner/payments', label: 'Payments', icon: <PaymentsIcon /> },
    { to: '/owner/courts', label: 'Courts', icon: <CourtsIcon /> },
    { to: '/owner/settings', label: 'Settings', icon: <SettingsIcon /> },
  ];

  const adminItems: NavItem[] =
    user?.role === 'ADMIN'
      ? [{ to: '/admin/owners', label: 'Owner accounts', icon: <UsersIcon /> }]
      : [];

  const isStaff = user?.role === 'OWNER' || user?.role === 'ADMIN';
  const navItems = isStaff ? staffItems : user?.role === 'BOOKER' ? bookerItems : [];

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <header className="sticky top-0 z-30 h-16 border-b border-white/10 bg-shell-top text-white">
        <div className="flex h-full items-center justify-between gap-3 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setDrawerOpen((prev) => !prev)}
              aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={drawerOpen}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/90 transition-colors hover:bg-white/10 md:hidden cursor-pointer"
            >
              {drawerOpen ? <CloseIcon /> : <MenuIcon />}
            </button>

            <Link
              to="/"
              className="flex min-w-0 items-center gap-2.5 text-white no-underline focus-visible:outline-lime"
            >
              <PickleLogo className="h-9 w-9 shrink-0" />
              <div className="min-w-0 leading-tight">
                <div className="font-display truncate text-base font-bold tracking-tight sm:text-lg">
                  Pickle Court
                </div>
                <div className="hidden text-xs text-white/70 sm:block">{roleSubtitle}</div>
              </div>
            </Link>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {loading ? null : user ? (
              <div className="flex items-center gap-2.5 rounded-full bg-white/8 py-1 pl-1 pr-1 sm:pr-3.5">
                <span
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-lime text-xs font-bold text-shell-top"
                  aria-hidden="true"
                >
                  {getUserInitials(user.name)}
                </span>
                <div className="hidden min-w-0 text-left leading-tight sm:block">
                  <div className="max-w-[160px] truncate text-sm font-semibold text-white">
                    {user.name}
                  </div>
                  <div className="max-w-[160px] truncate text-xs text-white/70">{user.email}</div>
                </div>
              </div>
            ) : (
              <nav aria-label="Account navigation" className="hidden items-center gap-2 sm:flex">
                <Link to="/login" className={BTN_GHOST_LIGHT}>
                  Sign in
                </Link>
                <Link to="/register" className={BTN_LIME}>
                  Register
                </Link>
              </nav>
            )}
          </div>
        </div>
      </header>

      <div className="flex flex-1 min-w-0">
        {user && (
          <aside
            aria-label="Workspace sidebar"
            className="hidden w-60 shrink-0 border-r border-shell-top/40 bg-shell-nav text-white md:block"
          >
            <div className="sticky top-16 h-[calc(100dvh-4rem)]">
              <SidebarNav
                items={navItems}
                adminItems={adminItems}
                showPublicLinks={isStaff}
                onLogout={() => void logout()}
              />
            </div>
          </aside>
        )}

        <main className="min-w-0 flex-1 overflow-x-clip">
          <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 lg:px-8">{children}</div>
        </main>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-[#14211b]/60 backdrop-blur-[2px]"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-shell-nav text-white shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-white/12 px-4">
              <div className="flex items-center gap-2.5">
                <PickleLogo className="h-8 w-8 shrink-0" />
                <div className="leading-tight">
                  <div className="font-display text-base font-bold">Pickle Court</div>
                  <div className="text-xs text-white/70">{roleSubtitle}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-white/85 hover:bg-white/10 cursor-pointer"
              >
                <CloseIcon />
              </button>
            </div>

            {user ? (
              <>
                <div className="flex items-center gap-3 border-b border-white/12 px-4 py-3.5">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-lime text-xs font-bold text-shell-top">
                    {getUserInitials(user.name)}
                  </span>
                  <div className="min-w-0 leading-tight">
                    <div className="truncate text-sm font-semibold text-white">{user.name}</div>
                    <div className="truncate text-xs text-white/70">{user.email}</div>
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto">
                  <SidebarNav
                    items={navItems}
                    adminItems={adminItems}
                    showPublicLinks={isStaff}
                    onNavigate={() => setDrawerOpen(false)}
                    onLogout={() => void logout()}
                  />
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col gap-3 p-4">
                <NavLink
                  to="/"
                  end
                  onClick={() => setDrawerOpen(false)}
                  className={({ isActive }) =>
                    `flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${
                      isActive ? 'bg-white/14 text-white' : 'text-white/85 hover:bg-white/8'
                    }`
                  }
                >
                  <CalendarIcon />
                  <span>Court availability</span>
                </NavLink>
                <div className="mt-2 border-t border-white/12 pt-4 flex flex-col gap-2.5">
                  <Link
                    to="/login"
                    onClick={() => setDrawerOpen(false)}
                    className={`${BTN_GHOST_LIGHT} w-full`}
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/register"
                    onClick={() => setDrawerOpen(false)}
                    className={`${BTN_LIME} w-full`}
                  >
                    Register
                  </Link>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
