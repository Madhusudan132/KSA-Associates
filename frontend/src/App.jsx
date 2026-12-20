import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './components/auth/AuthProvider'
import AdminGuard from './components/auth/AdminGuard'
import {
  UnsavedChangesProvider,
  UnsavedPopStateGuard,
} from './components/admin/UnsavedChangesProvider'
import { SmoothScrollProvider } from './components/common/SmoothScrollProvider'
import PublicLayout from './components/layout/PublicLayout'
import { ADMIN_HOME_PATH, ADMIN_LOGIN_PATH } from './lib/adminPaths'
import HomePage from './pages/HomePage'

const ProjectsPage = lazy(() => import('./pages/ProjectsPage'))
const ProjectDetailPage = lazy(() => import('./pages/ProjectDetailPage'))
const AdminLoginPage = lazy(() => import('./pages/admin/AdminLoginPage'))
const AdminLayout = lazy(() => import('./components/admin/AdminLayout'))
const AdminDashboardPage = lazy(() => import('./pages/admin/AdminDashboardPage'))
const AdminProjectsPage = lazy(() => import('./pages/admin/AdminProjectsPage'))
const AdminProjectCreatePage = lazy(() => import('./pages/admin/AdminProjectCreatePage'))
const AdminProjectEditPage = lazy(() => import('./pages/admin/AdminProjectEditPage'))

function RouteLoadingShell({ label = 'Loading Portfolio…', fullScreen = false }) {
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

export default function App() {
  return (
    <AuthProvider>
      <UnsavedChangesProvider>
        <UnsavedPopStateGuard />
        <BrowserRouter>
          <Routes>
            {/* Private Studio Admin Routes (isolated from Lenis / public scroll animations) */}
            <Route
              path={ADMIN_LOGIN_PATH}
              element={
                <Suspense fallback={<RouteLoadingShell label="Loading Workspace…" fullScreen />}>
                  <AdminLoginPage />
                </Suspense>
              }
            />

            <Route
              path={ADMIN_HOME_PATH}
              element={
                <AdminGuard>
                  <Suspense fallback={<RouteLoadingShell label="Loading Workspace…" fullScreen />}>
                    <AdminLayout />
                  </Suspense>
                </AdminGuard>
              }
            >
              <Route index element={<AdminDashboardPage />} />
              <Route
                path="projects"
                element={
                  <Suspense fallback={<RouteLoadingShell label="Loading Projects…" />}>
                    <AdminProjectsPage />
                  </Suspense>
                }
              />
              <Route
                path="projects/new"
                element={
                  <Suspense fallback={<RouteLoadingShell label="Loading Editor…" />}>
                    <AdminProjectCreatePage />
                  </Suspense>
                }
              />
              <Route
                path="projects/:id/edit"
                element={
                  <Suspense fallback={<RouteLoadingShell label="Loading Editor…" />}>
                    <AdminProjectEditPage />
                  </Suspense>
                }
              />
              <Route path="*" element={<Navigate to={ADMIN_HOME_PATH} replace />} />
            </Route>

            {/* Public Studio Website Routes */}
            <Route
              element={
                <SmoothScrollProvider>
                  <PublicLayout />
                </SmoothScrollProvider>
              }
            >
              <Route path="/" element={<HomePage />} />
              <Route
                path="/projects"
                element={
                  <Suspense fallback={<RouteLoadingShell />}>
                    <ProjectsPage />
                  </Suspense>
                }
              />
              <Route
                path="/projects/:slug"
                element={
                  <Suspense fallback={<RouteLoadingShell />}>
                    <ProjectDetailPage />
                  </Suspense>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </UnsavedChangesProvider>
    </AuthProvider>
  )
}
