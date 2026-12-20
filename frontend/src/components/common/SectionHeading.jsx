export default function SectionHeading({
  eyebrow,
  title,
  headingId,
  description = '',
  aside = null,
  headingAs: HeadingTag = 'h2',
  className = '',
}) {
  return (
    <div
      data-reveal=""
      className={`pb-10 sm:pb-12 border-b border-ksa-border grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-end ${className}`}
    >
      <div className={aside ? 'lg:col-span-7' : 'lg:col-span-8'}>
        {eyebrow && <p className="ksa-eyebrow mb-4">{eyebrow}</p>}
        <HeadingTag
          id={headingId}
          className="font-display text-3xl sm:text-4xl md:text-5xl font-medium tracking-[-0.025em] leading-[1.06] text-ksa-ivory"
        >
          {title}
        </HeadingTag>
      </div>

      {(description || aside) && (
        <div className={`${aside ? 'lg:col-span-5' : 'lg:col-span-4'} lg:justify-self-end w-full`}>
          {description && (
            <p className="text-sm sm:text-base text-ksa-muted leading-relaxed">{description}</p>
          )}
          {aside && <div className={description ? 'mt-5' : ''}>{aside}</div>}
        </div>
      )}
    </div>
  )
}
