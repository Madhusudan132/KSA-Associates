/**
 * Cloudinary Responsive Media Delivery Helper (Phase 12.4)
 *
 * - Passes through local, inline SVG, blob, signed `/s--...--/`, and already-transformed URLs safely.
 * - Preserves higher chroma/edge fidelity (`q_90`) for architectural drawings and floor plans.
 * - Provides fail-closed detection for un-signed `/authenticated/` CDN URLs so Draft assets
 *   never render broken or leaked references in public galleries.
 */

const CLOUDINARY_HOST = 'res.cloudinary.com'

export function isAuthenticatedCloudinaryUrl(url) {
  return (
    typeof url === 'string' &&
    url.includes(CLOUDINARY_HOST) &&
    url.includes('/authenticated/') &&
    !url.includes('/s--')
  )
}

export function isCloudinaryUrl(url) {
  return typeof url === 'string' && url.includes(CLOUDINARY_HOST) && url.includes('/upload/')
}

function hasExistingTransformation(url) {
  if (!isCloudinaryUrl(url)) return false
  const [, afterUpload = ''] = url.split('/upload/')
  const firstSegment = afterUpload.split('/')[0] || ''
  return Boolean(firstSegment) && !/^v\d+$/.test(firstSegment) && !firstSegment.startsWith('s--')
}

export function buildCloudinaryUrl(
  url,
  { width = null, quality = 'auto', format = 'auto', technical = false } = {}
) {
  if (!isCloudinaryUrl(url)) return url
  if (hasExistingTransformation(url)) return url

  const effectiveQuality = technical && quality === 'auto' ? '90' : quality
  const transforms = [`f_${format}`, `q_${effectiveQuality}`]
  if (Number(width) > 0) {
    transforms.push(`w_${Math.round(Number(width))}`, 'c_limit')
  }

  return url.replace('/upload/', `/upload/${transforms.join(',')}/`)
}

export function buildCloudinarySrcSet(
  url,
  widths = [640, 1024, 1600],
  { technical = false, quality = 'auto' } = {}
) {
  if (!isCloudinaryUrl(url) || hasExistingTransformation(url)) return undefined
  return widths
    .map((w) => `${buildCloudinaryUrl(url, { width: w, technical, quality })} ${w}w`)
    .join(', ')
}

export function buildCloudinaryVideoUrl(url, { quality = 'auto' } = {}) {
  if (typeof url !== 'string' || !url.includes(CLOUDINARY_HOST)) return url
  if (!url.includes('/video/upload/') || hasExistingTransformation(url)) return url
  return url.replace('/video/upload/', `/video/upload/f_auto,q_${quality}/`)
}

export function buildCloudinaryVideoPosterUrl(url, { width = 1200 } = {}) {
  if (typeof url !== 'string' || !url.includes(CLOUDINARY_HOST)) return ''
  if (url.includes('/authenticated/') && !url.includes('/s--')) return ''
  if (!url.includes('/video/upload/')) return ''
  if (hasExistingTransformation(url)) return url

  const cleanNoExt = url.replace(/\.(mp4|webm|mov)(\?.*)?$/i, '.jpg$2')
  return cleanNoExt.replace(
    '/video/upload/',
    `/video/upload/so_1,f_jpg,q_auto,w_${Math.round(Number(width))},c_limit/`
  )
}
