import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AdminOwnersPage } from './pages/admin/AdminOwnersPage';
import { BookingConfirmPage } from './pages/booker/BookingConfirmPage';
import { BookingDetailPage } from './pages/booker/BookingDetailPage';
import { MyBookingsPage } from './pages/booker/MyBookingsPage';
import { OwnerBookingsPage } from './pages/owner/OwnerBookingsPage';
import { OwnerCourtsPage } from './pages/owner/OwnerCourtsPage';
import { OwnerPaymentsPage } from './pages/owner/OwnerPaymentsPage';
import { OwnerSettingsPage } from './pages/owner/OwnerSettingsPage';
import { AvailabilityPage } from './pages/public/AvailabilityPage';
import { LoginPage } from './pages/public/LoginPage';
import { RegisterPage } from './pages/public/RegisterPage';
import { ProtectedRoute } from './routes/ProtectedRoute';

function AppShell() {
  const { user, loading, logout } = useAuth();
  const isStaff = user?.role === 'OWNER' || user?.role === 'ADMIN';

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="header-left">
          <Link to="/" className="brand">
            Pickle Court
          </Link>
          <nav className="primary-links" aria-label="Venue navigation">
            <Link to="/" className="nav-link">
              Availability
            </Link>
            {user?.role === 'BOOKER' && (
              <Link to="/my-bookings" className="nav-link">
                My Bookings
              </Link>
            )}
            {isStaff && (
              <>
                <Link to="/owner/bookings" className="nav-link">
                  Bookings
                </Link>
                <Link to="/owner/payments" className="nav-link">
                  Payments
                </Link>
                <Link to="/owner/courts" className="nav-link">
                  Courts
                </Link>
                <Link to="/owner/settings" className="nav-link">
                  Settings
                </Link>
              </>
            )}
            {user?.role === 'ADMIN' && (
              <Link to="/admin/owners" className="nav-link">
                Owner Accounts
              </Link>
            )}
          </nav>
        </div>

        <nav className="site-nav" aria-label="Account navigation">
          {loading ? null : user ? (
            <>
              <span className="nav-user">
                {user.name} <span className="badge">{user.role}</span>
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void logout()}
              >
                Sign out
              </button>
            </>
          ) : (
            <>
              <Link to="/login" className="nav-link">
                Sign in
              </Link>
              <Link to="/register" className="btn btn-primary btn-sm">
                Register
              </Link>
            </>
          )}
        </nav>
      </header>

      <main className="main-content">
        <Routes>
          <Route path="/" element={<AvailabilityPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route
            path="/book"
            element={
              <ProtectedRoute allowedRoles={['BOOKER']}>
                <BookingConfirmPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/my-bookings"
            element={
              <ProtectedRoute allowedRoles={['BOOKER']}>
                <MyBookingsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/bookings/:id"
            element={
              <ProtectedRoute allowedRoles={['BOOKER', 'OWNER', 'ADMIN']}>
                <BookingDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/owner"
            element={
              <ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}>
                <Navigate to="/owner/bookings" replace />
              </ProtectedRoute>
            }
          />
          <Route
            path="/owner/bookings"
            element={
              <ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}>
                <OwnerBookingsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/owner/payments"
            element={
              <ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}>
                <OwnerPaymentsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/owner/courts"
            element={
              <ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}>
                <OwnerCourtsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/owner/settings"
            element={
              <ProtectedRoute allowedRoles={['OWNER', 'ADMIN']}>
                <OwnerSettingsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute allowedRoles={['ADMIN']}>
                <Navigate to="/admin/owners" replace />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/owners"
            element={
              <ProtectedRoute allowedRoles={['ADMIN']}>
                <AdminOwnersPage />
              </ProtectedRoute>
            }
          />
        </Routes>
      </main>
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
