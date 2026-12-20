import { ArrowUpRight } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { siteConfig } from '../../config/siteConfig'
import { useSmoothScroll } from '../../hooks/useSmoothScroll'

export default function ProjectEmptyState({
  context = 'home',
  activeSector = 'all',
  onResetFilter = null,
}) {
  const { scrollTo } = useSmoothScroll()
  const location = useLocation()
  const navigate = useNavigate()
  const { selectedWork } = siteConfig

  const isFilteredEmpty = activeSector && activeSector !== 'all'

  const handleInquiryClick = (event) => {
    event.preventDefault()
    if (location.pathname === '/') {
      scrollTo('#contact')
    } else {
      navigate('/#contact')
    }
  }

  return (
    <div
      data-reveal=""
      className="border border-ksa-border bg-ksa-black grid grid-cols-1 lg:grid-cols-12"
    >
      <div className="lg:col-span-5 p-8 sm:p-10 lg:p-12 border-b lg:border-b-0 lg:border-r border-ksa-border flex flex-col justify-between gap-10">
        <div>
          <p className="font-display text-[11px] uppercase tracking-[0.24em] text-ksa-orange">
            Portfolio Index · 00
          </p>
          <h3 className="mt-4 font-display text-2xl sm:text-3xl font-medium tracking-tight leading-[1.15] text-ksa-ivory">
            {isFilteredEmpty
              ? `No published ${activeSector} commissions are currently listed.`
              : selectedWork.emptyTitle}
          </h3>
        </div>

        <div className="pt-6 border-t border-ksa-border flex items-center justify-between gap-4 text-xs font-display uppercase tracking-[0.2em] text-ksa-muted">
          <span>Residential &amp; Commercial</span>
          <span className="text-ksa-orange">Archive Open</span>
        </div>
      </div>

      <div className="lg:col-span-7 p-8 sm:p-10 lg:p-12 flex flex-col justify-between gap-8">
        <div className="space-y-5 max-w-2xl">
          <p className="text-base sm:text-lg text-ksa-ivory/90 leading-relaxed">
            {isFilteredEmpty
              ? 'Published case studies in this sector will appear here once client documentation is released.'
              : selectedWork.emptyDescription}
          </p>
          {context === 'home' && !isFilteredEmpty && (
            <p className="text-sm text-ksa-muted leading-relaxed border-l border-ksa-border pl-4">
              {selectedWork.emptyNote}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-6 border-t border-ksa-border">
          {isFilteredEmpty && typeof onResetFilter === 'function' ? (
            <button type="button" onClick={onResetFilter} className="ksa-btn-outline cursor-pointer">
              <span>Show All Projects</span>
            </button>
          ) : (
            <a href="/#contact" onClick={handleInquiryClick} className="ksa-btn-outline">
              <span>{selectedWork.emptyCtaLabel}</span>
              <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
            </a>
          )}

          <span className="font-display text-[11px] uppercase tracking-[0.2em] text-ksa-muted">
            Curated Case Studies Upcoming
          </span>
        </div>
      </div>
    </div>
  )
}
