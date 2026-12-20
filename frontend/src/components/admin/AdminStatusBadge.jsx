export function PublicationBadge({ status }) {
  const isPublished = status === 'Published'
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 border font-display text-[10px] uppercase tracking-[0.16em] whitespace-nowrap ${
        isPublished
          ? 'border-ksa-orange/70 bg-ksa-orange/15 text-ksa-orange'
          : 'border-ksa-border bg-ksa-black/60 text-ksa-muted'
      }`}
    >
      {isPublished ? 'Published' : 'Draft'}
    </span>
  )
}

export function FeaturedBadge({ featured }) {
  if (!featured) return null
  return (
    <span className="inline-flex items-center px-2 py-0.5 border border-ksa-ivory/30 font-display text-[10px] uppercase tracking-[0.16em] text-ksa-ivory whitespace-nowrap">
      Featured
    </span>
  )
}
