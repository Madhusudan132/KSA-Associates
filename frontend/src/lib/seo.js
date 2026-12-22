import { useEffect } from 'react'
import { siteConfig } from '../config/siteConfig'

const DEFAULT_TITLE = `${siteConfig.brand.name} (${siteConfig.brand.shortName}) | ${siteConfig.brand.subtitle}`
const DEFAULT_DESCRIPTION = siteConfig.about.paragraphs[0]

const DEFAULT_SITE_URL = 'https://ksa-associates.pages.dev'

function getConfiguredOrigin() {
  const raw = import.meta.env.VITE_SITE_URL
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim().replace(/\/+$/, '')
  }
  return DEFAULT_SITE_URL
}

function upsertMetaTag(attrName, attrValue, content) {
  if (typeof document === 'undefined') return null
  let tag = document.head.querySelector(`meta[${attrName}="${attrValue}"]`)
  const created = !tag
  if (!tag) {
    tag = document.createElement('meta')
    tag.setAttribute(attrName, attrValue)
    document.head.appendChild(tag)
  }
  const previousContent = tag.getAttribute('content')
  if (content) {
    tag.setAttribute('content', content)
  } else {
    tag.removeAttribute('content')
  }
  return () => {
    if (created) {
      tag.remove()
    } else if (previousContent !== null) {
      tag.setAttribute('content', previousContent)
    } else {
      tag.removeAttribute('content')
    }
  }
}

function upsertCanonical(href) {
  if (typeof document === 'undefined' || !href) return () => {}
  let link = document.head.querySelector('link[rel="canonical"]')
  const created = !link
  if (!link) {
    link = document.createElement('link')
    link.setAttribute('rel', 'canonical')
    document.head.appendChild(link)
  }
  const previousHref = link.getAttribute('href')
  link.setAttribute('href', href)
  return () => {
    if (created) {
      link.remove()
    } else if (previousHref !== null) {
      link.setAttribute('href', previousHref)
    } else {
      link.removeAttribute('href')
    }
  }
}

export function useDocumentMetadata({
  title = DEFAULT_TITLE,
  description = DEFAULT_DESCRIPTION,
  path = '',
  image = '',
  robots = '',
} = {}) {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined

    const previousTitle = document.title
    document.title = title

    const cleanups = [
      upsertMetaTag('name', 'description', description),
      upsertMetaTag('property', 'og:title', title),
      upsertMetaTag('property', 'og:description', description),
      upsertMetaTag('name', 'twitter:title', title),
      upsertMetaTag('name', 'twitter:description', description),
    ]

    if (robots) {
      cleanups.push(upsertMetaTag('name', 'robots', robots))
    }

    const origin = getConfiguredOrigin()
    if (image) {
      const resolvedImage =
        /^https?:\/\//i.test(image) ? image : origin && image.startsWith('/') ? `${origin}${image}` : ''
      if (resolvedImage) {
        cleanups.push(upsertMetaTag('property', 'og:image', resolvedImage))
        cleanups.push(upsertMetaTag('name', 'twitter:image', resolvedImage))
      }
    }

    if (origin && path) {
      const normalizedPath = path.startsWith('/') ? path : `/${path}`
      const canonicalUrl = `${origin}${normalizedPath}`
      cleanups.push(upsertCanonical(canonicalUrl))
      cleanups.push(upsertMetaTag('property', 'og:url', canonicalUrl))
    }

    return () => {
      document.title = previousTitle
      cleanups.forEach((fn) => fn?.())
    }
  }, [description, image, path, robots, title])
}
