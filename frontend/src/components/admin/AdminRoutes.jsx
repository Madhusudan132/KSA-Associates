import { Suspense, lazy } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AdminGuard from '../auth/AdminGuard'
import { AuthProvider } from '../auth/AuthProvider'
import { ADMIN_HOME_PATH } from '../../lib/adminPaths'
import { UnsavedChangesProvider, UnsavedPopStateGuard } from './UnsavedChangesProvider'

const AdminLoginPage = lazy(() => import('../../pages/admin/AdminLoginPage'))
const AdminLayout = lazy(() => import('./AdminLayout'))
const AdminDashboardPage = lazy(() => import('../../pages/admin/AdminDashboardPage'))
const AdminProjectsPage = lazy(() => import('../../pages/admin/AdminProjectsPage'))
const AdminProjectCreatePage = lazy(() => import('../../pages/admin/AdminProjectCreatePage'))
const AdminProjectEditPage = lazy(() => import('../../pages/admin/AdminProjectEditPage'))

function AdminLoadingShell({ label = 'Loading Workspace…', fullScreen = false }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`${fullScreen ? 'min-h-screen' : 'min-h-[75vh]'} bg-ksa-black flex items-center justify-center`}
    >
      <span className="font-display text-xs uppercase tracking-[0.24em] text-ksa-muted">
        {label}
      </span>
    </div>
  )
}

export default function AdminRoutes() {
  return (
    <AuthProvider>
      <UnsavedChangesProvider>
        <UnsavedPopStateGuard />
        <Routes>
          <Route
            path="login"
            element={
              <Suspense fallback={<AdminLoadingShell label="Loading Workspace…" fullScreen />}>
                <AdminLoginPage />
              </Suspense>
            }
          />
          <Route
            path=""
            element={
              <AdminGuard>
                <Suspense fallback={<AdminLoadingShell label="Loading Workspace…" fullScreen />}>
                  <AdminLayout />
                </Suspense>
              </AdminGuard>
            }
          >
            <Route
              index
              element={
                <Suspense fallback={<AdminLoadingShell label="Loading Dashboard…" />}>
                  <AdminDashboardPage />
                </Suspense>
              }
            />
            <Route
              path="projects"
              element={
                <Suspense fallback={<AdminLoadingShell label="Loading Projects…" />}>
                  <AdminProjectsPage />
                </Suspense>
              }
            />
            <Route
              path="projects/new"
              element={
                <Suspense fallback={<AdminLoadingShell label="Loading Editor…" />}>
                  <AdminProjectCreatePage />
                </Suspense>
              }
            />
            <Route
              path="projects/:id/edit"
              element={
                <Suspense fallback={<AdminLoadingShell label="Loading Editor…" />}>
                  <AdminProjectEditPage />
                </Suspense>
              }
            />
            <Route path="*" element={<Navigate to={ADMIN_HOME_PATH} replace />} />
          </Route>
        </Routes>
      </UnsavedChangesProvider>
    </AuthProvider>
  )
}
