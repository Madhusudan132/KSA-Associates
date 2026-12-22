import { Suspense, lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { SmoothScrollProvider } from './components/common/SmoothScrollProvider'
import PublicLayout from './components/layout/PublicLayout'
import HomePage from './pages/HomePage'

const ProjectsPage = lazy(() => import('./pages/ProjectsPage'))
const ProjectDetailPage = lazy(() => import('./pages/ProjectDetailPage'))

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
