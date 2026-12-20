const cleanEnv = (value) => (typeof value === 'string' ? value.trim() : '')

const sanitizePhoneDigits = (value) => {
  const cleaned = cleanEnv(value)
  if (!cleaned || /[xX]/.test(cleaned)) return ''
  const digits = cleaned.replace(/\D/g, '')
  return digits.length >= 10 ? digits : ''
}

const DEFAULT_WHATSAPP_MESSAGE =
  "Hello Koushal Suthar & Associates, I'd like to discuss an architectural or interior project."

const envEmail = cleanEnv(import.meta.env.VITE_CONTACT_EMAIL)
const envPhone = cleanEnv(import.meta.env.VITE_CONTACT_PHONE)
const envWhatsApp = cleanEnv(import.meta.env.VITE_WHATSAPP_NUMBER)
const envInstagram = cleanEnv(import.meta.env.VITE_INSTAGRAM_URL)
const envInstagramUsername = cleanEnv(import.meta.env.VITE_INSTAGRAM_USERNAME)
const envAddress = cleanEnv(import.meta.env.VITE_OFFICE_ADDRESS)

const hasEnvOverrides = Boolean(
  envEmail || envPhone || envWhatsApp || envInstagram || envInstagramUsername || envAddress
)

/**
 * Centralized temporary/production contact configuration.
 * Keep `isPlaceholder: true` while displaying demo/placeholder channels.
 * See `CONTACT_SETUP.md` before activating live studio channels.
 */
export const contactConfig = {
  firmName: 'Koushal Suthar & Associates',
  phone: envPhone || '+91 9663818621',
  whatsappNumber: sanitizePhoneDigits(envWhatsApp),
  whatsappDisplay: sanitizePhoneDigits(envWhatsApp) ? envWhatsApp : '+91 9663818621',
  whatsappPrefilledMessage: DEFAULT_WHATSAPP_MESSAGE,
  email: envEmail || 'koushalsutharandassociates@gmail.com',
  instagramUsername: envInstagramUsername || '@koushalsutharandassociates',
  instagramUrl: envInstagram || 'https://www.instagram.com/koushalsutharandassociates/',
  location: envAddress || 'Hubli, Karnataka, India',
  isPlaceholder: !hasEnvOverrides,
  futureIntegration: {
    databaseTable: 'public.inquiries',
    provider: 'supabase',
    emailNotification: 'gmail-backend',
    scheduledPhase: 'Phase 15',
    enabled: false,
  },
}

export function buildTelUrl(phone = contactConfig.phone, isPlaceholder = contactConfig.isPlaceholder) {
  if (isPlaceholder) return null
  const digits = sanitizePhoneDigits(phone)
  if (!digits) return null
  const hasPlus = cleanEnv(phone).startsWith('+')
  return `tel:${hasPlus ? '+' : ''}${digits}`
}

export function buildMailtoUrl(
  email = contactConfig.email,
  subject = '',
  isPlaceholder = contactConfig.isPlaceholder
) {
  if (isPlaceholder) return null
  const cleanEmail = cleanEnv(email)
  if (!cleanEmail || cleanEmail.toLowerCase().endsWith('@example.com')) return null
  const query = subject ? `?subject=${encodeURIComponent(subject)}` : ''
  return `mailto:${cleanEmail}${query}`
}

export function buildWhatsAppUrl(
  number = contactConfig.whatsappNumber,
  message = contactConfig.whatsappPrefilledMessage,
  isPlaceholder = contactConfig.isPlaceholder
) {
  if (isPlaceholder) return null
  const digits = sanitizePhoneDigits(number)
  if (!digits) return null
  const query = message ? `?text=${encodeURIComponent(message)}` : ''
  return `https://wa.me/${digits}${query}`
}

export function buildInstagramUrl(
  instagramUrl = contactConfig.instagramUrl,
  instagramUsername = contactConfig.instagramUsername,
  isPlaceholder = contactConfig.isPlaceholder
) {
  if (isPlaceholder) return null
  const cleanUrl = cleanEnv(instagramUrl)
  if (cleanUrl && /^https?:\/\//i.test(cleanUrl)) {
    return cleanUrl
  }
  const cleanHandle = cleanEnv(instagramUsername).replace(/^@/, '')
  if (!cleanHandle || cleanHandle.toLowerCase().includes('demo')) return null
  return `https://www.instagram.com/${encodeURIComponent(cleanHandle)}/`
}

contactConfig.whatsappHref = buildWhatsAppUrl()

export const siteConfig = {
  brand: {
    name: 'Koushal Suthar & Associates',
    shortName: 'KSA',
    headline: 'Designing Beyond Boundaries.',
    subtitle: 'Architecture · Interiors · Visualization',
    primaryCta: 'Explore Our Work',
    logoSrc: '/logo/ksa-logo-sm.png',
    logoHighResSrc: '/logo/ksa-logo.png',
    logoAlt: 'Koushal Suthar & Associates',
    copyrightYear: new Date().getFullYear(),
  },

  navigation: {
    items: [
      { id: 'hero', label: 'Home', href: '#hero' },
      { id: 'work', label: 'Work', href: '#work' },
      { id: 'about', label: 'About', href: '#about' },
      { id: 'services', label: 'Services', href: '#services', hasDropdown: true },
      { id: 'contact', label: 'Contact', href: '#contact' },
    ],
    ctaLabel: "Let's Talk",
  },

  selectedWork: {
    eyebrow: '01 — Selected Work',
    title: 'Selected Work',
    subtitle:
      'A curated index of residential and commercial commissions across architecture, interiors and visualization.',
    emptyTitle: 'Selected architectural commissions are currently being documented.',
    emptyDescription:
      'As a newly established studio, published residential and commercial case studies will be added here as client approvals and site photography are finalized.',
    emptyNote: 'Conceptual hero visualization shown above is an interactive spatial study created for this digital experience.',
    emptyCtaLabel: 'Inquire About a Commission',
    viewProjectLabel: 'View Project',
    viewAllLabel: 'View All Projects',
  },

  services: [
    {
      index: '01',
      slug: 'architectural-design',
      title: 'Architectural Design',
      description:
        'Concept-driven architectural solutions that balance form, functionality, context and individual aspirations.',
      image: {
        src: '/images/services/architectural-design.webp',
        alt: 'Illustrative contemporary two-storey architectural pavilion exterior with cantilevered board-formed concrete slabs, walnut louvers, and warm interior lighting',
        width: 960,
        height: 640,
      },
    },
    {
      index: '02',
      slug: 'interior-design',
      title: 'Interior Design',
      description:
        'Thoughtfully curated interiors that reflect individuality, enhance functionality and elevate everyday living.',
      image: {
        src: '/images/services/interior-design.webp',
        alt: 'Illustrative minimalist contemporary living room interior featuring a honed basalt hearth, matte walnut joinery, sand linen seating, and courtyard glazing',
        width: 960,
        height: 640,
      },
    },
    {
      index: '03',
      slug: '3d-visualization-rendering',
      title: '3D Visualization & Rendering',
      description:
        'Immersive, photorealistic visualizations that bring design concepts to life before construction begins.',
      image: {
        src: '/images/services/3d-visualization.webp',
        alt: 'Illustrative photorealistic 3D architectural visualization of a cantilevered hillside concrete and walnut residence over a twilight reflecting pool',
        width: 960,
        height: 640,
      },
    },
    {
      index: '04',
      slug: 'planning-working-drawings',
      title: 'Planning & Working Drawings',
      description:
        'Detailed spatial planning and technical documentation that help translate design concepts into practical execution.',
      image: {
        src: '/images/services/working-drawings.webp',
        alt: 'Illustrative studio still life of precision architectural floor plan and cross-section working drawings on tracing vellum with brass scale ruler',
        width: 960,
        height: 640,
      },
    },
  ],

  sectors: [
    {
      id: 'residential',
      label: 'Residential',
      description: 'Homes, villas and apartments.',
      image: {
        src: '/images/sectors/residential.webp',
        alt: 'Illustrative contemporary private courtyard villa at twilight with cantilevered concrete volumes, walnut timber screens, and reflective stone plinth',
        width: 1200,
        height: 900,
      },
    },
    {
      id: 'commercial',
      label: 'Commercial',
      description: 'Offices, retail and commercial spaces.',
      image: {
        src: '/images/sectors/commercial.webp',
        alt: 'Illustrative contemporary commercial headquarters building featuring board-formed concrete, charcoal steel colonnade, walnut coffers, and granite forecourt',
        width: 1200,
        height: 900,
      },
    },
  ],

  about: {
    label: 'About Us',
    paragraphs: [
      'Koushal Suthar & Associates is a multidisciplinary design practice specializing in architecture, interior design and 3D visualization.',
      'Driven by curiosity, creativity and a passion for design, we explore the relationship between space, form, function and human experience.',
      'Our approach brings together contemporary aesthetics, practical functionality and attention to detail. From architectural concepts and curated interiors to immersive visualizations, we translate ideas into purposeful and distinctive spaces that reflect the aspirations of our clients.',
      'We approach every project as an opportunity to explore new possibilities, challenge conventions and create meaningful environments with a lasting identity.',
    ],
    quote:
      'We believe great design is not just about how a space looks, but how it feels, functions and is experienced.',
  },

  vision: {
    title: 'Our Vision',
    content:
      'To create meaningful spaces that go beyond aesthetics, enrich everyday experiences and establish a lasting connection between people and their surroundings.',
    highlight: 'Transforming spaces into experiences.',
  },

  philosophy: {
    label: 'Our Design Philosophy',
    headline: 'Every space begins with a possibility.',
    description:
      'We believe architecture is more than creating structures. It is about shaping experiences, responding to context and finding beauty in the balance between simplicity and innovation.',
    principles: [
      { index: '01', title: 'Purpose Before Form' },
      { index: '02', title: 'Creativity Without Boundaries' },
      { index: '03', title: 'Attention to Detail' },
      { index: '04', title: 'Human-Centered Design' },
    ],
  },

  contactSection: {
    label: "Let's Collaborate",
    headline: "Let's create something meaningful.",
    description:
      "Have a space in mind? Whether you're starting with an idea or a detailed vision, we'd love to explore the possibilities with you.",
    ctaLabel: 'Start a Project',
  },

  contact: contactConfig,
}

export function hasConfiguredContact() {
  if (contactConfig.isPlaceholder) return false
  return Boolean(
    buildMailtoUrl() ||
      buildTelUrl() ||
      buildWhatsAppUrl() ||
      buildInstagramUrl()
  )
}
