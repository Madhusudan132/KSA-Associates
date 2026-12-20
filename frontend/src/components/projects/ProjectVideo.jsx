import { useState } from 'react'
import { Film } from 'lucide-react'
import {
  buildCloudinaryVideoPosterUrl,
  buildCloudinaryVideoUrl,
} from '../../lib/cloudinaryMedia'

export default function ProjectVideo({ media }) {
  const [hasError, setHasError] = useState(false)
  if (!media) return null

  const ratio = media.width > 0 && media.height > 0 ? `${media.width} / ${media.height}` : '16 / 9'
  const isPlayableSource =
    Boolean(media.url) && !media.url.startsWith('demo://') && !hasError
  const resolvedStreamUrl = buildCloudinaryVideoUrl(media.url)
  const resolvedPosterUrl =
    media.posterUrl || buildCloudinaryVideoPosterUrl(media.url, { width: 1200 })

  return (
    <figure className="border border-ksa-border bg-ksa-black">
      <div
        style={{ aspectRatio: ratio }}
        className="w-full relative overflow-hidden bg-ksa-surface flex items-center justify-center"
      >
        {isPlayableSource ? (
          <video
            key={resolvedStreamUrl}
            controls
            playsInline
            preload="metadata"
            poster={resolvedPosterUrl || undefined}
            onError={() => setHasError(true)}
            className="w-full h-full object-contain bg-black"
          >
            <source src={resolvedStreamUrl} />
            Your browser does not support HTML5 video playback.
          </video>
        ) : (
          <div className="relative w-full h-full flex items-center justify-center">
            {resolvedPosterUrl && (
              <img
                src={resolvedPosterUrl}
                alt={media.alt || 'Walkthrough video preview'}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover opacity-40"
              />
            )}
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-black/65">
              <Film size={24} strokeWidth={1.5} className="text-ksa-orange mb-3" aria-hidden="true" />
              <p className="font-display text-xs uppercase tracking-[0.2em] text-ksa-ivory">
                Walkthrough Video Unavailable
              </p>
              <p className="mt-1.5 text-xs text-ksa-muted max-w-sm">
                This walkthrough slot is configured for future Cloudinary video streaming.
              </p>
            </div>
          </div>
        )}
      </div>

      {media.caption && (
        <figcaption className="px-4 py-3 border-t border-ksa-border flex flex-wrap items-center justify-between gap-2 text-xs text-ksa-muted">
          <span>{media.caption}</span>
          <span className="font-display text-[10px] uppercase tracking-[0.2em] text-ksa-orange">
            {media.type}
          </span>
        </figcaption>
      )}
    </figure>
  )
}
