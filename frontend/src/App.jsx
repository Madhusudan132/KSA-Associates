import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { SmoothScrollProvider } from './components/common/SmoothScrollProvider'
import PublicLayout from './components/layout/PublicLayout'
import { ADMIN_HOME_PATH } from './lib/adminPaths'
import HomePage from './pages/HomePage'

const ProjectsPage = lazy(() => import('./pages/ProjectsPage'))
const ProjectDetailPage = lazy(() => import('./pages/ProjectDetailPage'))
const AdminRoutes = lazy(() => import('./components/admin/AdminRoutes'))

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
    <BrowserRouter>
      <Routes>
        {/* Private Studio Admin Routes (lazy-loaded & isolated from public critical bundle and Lenis) */}
        <Route
          path={`${ADMIN_HOME_PATH}/*`}
          element={
            <Suspense fallback={<RouteLoadingShell label="Loading Workspace…" fullScreen />}>
              <AdminRoutes />
            </Suspense>
          }
        />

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
  )
}
