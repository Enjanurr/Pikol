import { Navigate, Route, Routes } from 'react-router-dom';
import { PortalLayout } from './components/PortalLayout';
import { AuthProvider } from './context/AuthContext';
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

export function App() {
  return (
    <AuthProvider>
      <PortalLayout>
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
      </PortalLayout>
    </AuthProvider>
  );
}
