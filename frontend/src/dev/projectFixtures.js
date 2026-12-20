/**
 * DEVELOPMENT / TEST FIXTURES ONLY.
 * Dynamically imported solely when import.meta.env.DEV && demo query/flag is active.
 * Excluded from production Vite/Rolldown bundles.
 */

function svgPlate({ width, height, title, tag, bg = '#0C0C0C', accent = '#EC963D', lines = '' }) {
  const safeTitle = String(title).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const safeTag = String(tag).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="${bg}"/>
    <rect x="24" y="24" width="${width - 48}" height="${height - 48}" fill="none" stroke="#292929" stroke-width="1.5"/>
    <line x1="24" y1="84" x2="${width - 24}" y2="84" stroke="#292929" stroke-width="1"/>
    ${lines}
    <text x="48" y="60" fill="${accent}" font-family="monospace" font-size="16" letter-spacing="4">${safeTag}</text>
    <text x="48" y="${height - 48}" fill="#ECECE8" font-family="sans-serif" font-size="22" letter-spacing="1">${safeTitle}</text>
  </svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const architecturalDrawingLines = (w, h) => `
  <g stroke="#ECECE8" stroke-opacity="0.7" stroke-width="1.5" fill="none">
    <line x1="90" y1="${Math.round(h * 0.72)}" x2="${w - 90}" y2="${Math.round(h * 0.72)}"/>
    <rect x="140" y="${Math.round(h * 0.36)}" width="${w - 280}" height="${Math.round(h * 0.36)}"/>
    <rect x="180" y="${Math.round(h * 0.42)}" width="${Math.round((w - 360) * 0.6)}" height="${Math.round(h * 0.30)}"/>
    <line x1="120" y1="${Math.round(h * 0.34)}" x2="${w - 110}" y2="${Math.round(h * 0.34)}" stroke="#EC963D" stroke-width="2.5"/>
    <line x1="140" y1="${Math.round(h * 0.54)}" x2="${w - 140}" y2="${Math.round(h * 0.54)}" stroke="#EC963D" stroke-width="1.5" stroke-dasharray="8 6"/>
  </g>`

const floorPlanLines = (w, h) => `
  <g stroke="#ECECE8" stroke-width="2" fill="none">
    <rect x="120" y="130" width="${w - 240}" height="${h - 240}"/>
    <line x1="${Math.round(w * 0.45)}" y1="130" x2="${Math.round(w * 0.45)}" y2="${h - 110}"/>
    <line x1="120" y1="${Math.round(h * 0.52)}" x2="${Math.round(w * 0.72)}" y2="${Math.round(h * 0.52)}"/>
    <rect x="${Math.round(w * 0.54)}" y="${Math.round(h * 0.28)}" width="210" height="140" stroke="#EC963D" stroke-dasharray="6 4"/>
    <text x="150" y="180" fill="#969696" stroke="none" font-family="monospace" font-size="14">LIVING COURT +0.45</text>
    <text x="${Math.round(w * 0.48)}" y="180" fill="#969696" stroke="none" font-family="monospace" font-size="14">TIMBER GALLERY</text>
  </g>`

const facadeCompositionLines = (w, h) => `
  <g>
    <rect x="80" y="${Math.round(h * 0.25)}" width="${w - 160}" height="${Math.round(h * 0.52)}" fill="#151515" stroke="#292929" stroke-width="1.5"/>
    <rect x="${Math.round(w * 0.14)}" y="${Math.round(h * 0.34)}" width="${Math.round(w * 0.72)}" height="18" fill="#EC963D" fill-opacity="0.85"/>
    <line x1="${Math.round(w * 0.22)}" y1="${Math.round(h * 0.34)}" x2="${Math.round(w * 0.22)}" y2="${Math.round(h * 0.77)}" stroke="#ECECE8" stroke-opacity="0.35"/>
    <line x1="${Math.round(w * 0.52)}" y1="${Math.round(h * 0.34)}" x2="${Math.round(w * 0.52)}" y2="${Math.round(h * 0.77)}" stroke="#ECECE8" stroke-opacity="0.35"/>
    <line x1="${Math.round(w * 0.76)}" y1="${Math.round(h * 0.34)}" x2="${Math.round(w * 0.76)}" y2="${Math.round(h * 0.77)}" stroke="#ECECE8" stroke-opacity="0.35"/>
  </g>`

export const DEV_PROJECT_FIXTURES = [
  {
    id: 'dev-fixture-1',
    slug: 'dev-courtyard-residence-demo',
    title: 'Courtyard Horizon House [Dev Demo]',
    shortDescription:
      'Demonstration residential study exploring cantilevered concrete plates and inward courtyard daylighting.',
    description:
      'This isolated development fixture demonstrates mixed editorial aspect ratios, floor plans, architectural section drawings, and collaboration inquiry wiring for Phase 9 verification. Not an actual studio project.',
    sector: 'Residential',
    services: ['architectural-design', 'interior-design', '3d-visualization-rendering', 'planning-working-drawings'],
    location: 'Demo City (Test Fixture)',
    year: '2026',
    projectStatus: 'Completed',
    featured: true,
    publicationStatus: 'Published',
    sortOrder: 1,
    createdAt: '2026-01-15T00:00:00Z',
    updatedAt: '2026-02-01T00:00:00Z',
    coverImage: {
      url: svgPlate({
        width: 1600,
        height: 1000,
        title: 'DEV FIXTURE · LANDSCAPE COVER',
        tag: 'RESIDENTIAL STUDY · 16:10',
        lines: facadeCompositionLines(1600, 1000),
      }),
      alt: 'Development demonstration architectural cover plate',
      width: 1600,
      height: 1000,
    },
    media: [
      {
        id: 'm1',
        type: 'Image',
        url: svgPlate({
          width: 1600,
          height: 1000,
          title: 'DEV FIXTURE · EXTERIOR COURTYARD (LANDSCAPE)',
          tag: 'PLATE 01 · IMAGE 1600x1000',
          lines: facadeCompositionLines(1600, 1000),
        }),
        alt: 'Demonstration exterior landscape view',
        caption: 'West facade cantilever demonstration plate (Landscape 16:10)',
        width: 1600,
        height: 1000,
        sortOrder: 1,
      },
      {
        id: 'm2',
        type: 'Image',
        url: svgPlate({
          width: 900,
          height: 1200,
          title: 'DEV FIXTURE · ATRIUM STAIR (PORTRAIT)',
          tag: 'PLATE 02 · PORTRAIT 3:4',
          lines: facadeCompositionLines(900, 1200),
        }),
        alt: 'Demonstration interior portrait view',
        caption: 'Double-height stair hall study (Portrait 3:4)',
        width: 900,
        height: 1200,
        sortOrder: 2,
      },
      {
        id: 'm3',
        type: '3D Render',
        url: svgPlate({
          width: 1000,
          height: 1000,
          title: 'DEV FIXTURE · MATERIAL DETAIL (SQUARE)',
          tag: 'PLATE 03 · 3D RENDER 1:1',
          lines: facadeCompositionLines(1000, 1000),
        }),
        alt: 'Demonstration square 3D material study',
        caption: 'Basalt plinth & walnut slat study (Square 1:1)',
        width: 1000,
        height: 1000,
        sortOrder: 3,
      },
      {
        id: 'm4',
        type: '3D Render',
        url: svgPlate({
          width: 2100,
          height: 840,
          title: 'DEV FIXTURE · PANORAMIC HORIZON RENDER',
          tag: 'PLATE 04 · PANORAMA 21:8.4',
          lines: facadeCompositionLines(2100, 840),
        }),
        alt: 'Demonstration panoramic elevation render',
        caption: 'Full horizon panorama render showing roof overhang span',
        width: 2100,
        height: 840,
        sortOrder: 4,
      },
      {
        id: 'm5',
        type: 'Floor Plan',
        url: svgPlate({
          width: 1400,
          height: 960,
          title: 'DEV FIXTURE · GROUND LEVEL FLOOR PLAN',
          tag: 'DRAWING A-101 · FLOOR PLAN (CONTAINED)',
          bg: '#080808',
          lines: floorPlanLines(1400, 960),
        }),
        alt: 'Demonstration ground floor architectural plan',
        caption: 'Ground floor spatial zoning & Structural Grid (Contained Fit)',
        width: 1400,
        height: 960,
        sortOrder: 5,
      },
      {
        id: 'm6',
        type: 'Architectural Drawing',
        url: svgPlate({
          width: 1400,
          height: 880,
          title: 'DEV FIXTURE · LONGITUDINAL SECTION A-A',
          tag: 'DRAWING A-201 · ARCHITECTURAL SECTION',
          bg: '#080808',
          lines: architecturalDrawingLines(1400, 880),
        }),
        alt: 'Demonstration longitudinal architectural section drawing',
        caption: 'Longitudinal section illustrating slab heights and overhang',
        width: 1400,
        height: 880,
        sortOrder: 6,
      },
      {
        id: 'm7',
        type: 'Video',
        url: 'demo://unavailable-walkthrough',
        posterUrl: svgPlate({
          width: 1600,
          height: 900,
          title: 'DEV FIXTURE · WALKTHROUGH VIDEO POSTER',
          tag: 'PLATE 07 · VIDEO WALKTHROUGH',
          lines: facadeCompositionLines(1600, 900),
        }),
        alt: 'Walkthrough video placeholder poster',
        caption: 'Cloudinary walkthrough video slot (graceful unavailable stream test)',
        width: 1600,
        height: 900,
        sortOrder: 7,
      },
    ],
  },
  {
    id: 'dev-fixture-2',
    slug: 'dev-monolith-studio-office-demo',
    title: 'Monolith Workspace [Dev Demo]',
    shortDescription:
      'Demonstration commercial interior & lighting study for a collaborative creative office floorplate.',
    description:
      'Second isolated commercial demonstration record verifying sector filtering, related project cross-links, and layout consistency.',
    sector: 'Commercial',
    services: ['interior-design', 'planning-working-drawings'],
    location: 'Demo District (Test Fixture)',
    year: '2025',
    projectStatus: 'Design Development',
    featured: true,
    publicationStatus: 'Published',
    sortOrder: 2,
    createdAt: '2025-11-10T00:00:00Z',
    updatedAt: '2026-01-12T00:00:00Z',
    coverImage: {
      url: svgPlate({
        width: 1600,
        height: 1000,
        title: 'DEV FIXTURE · COMMERCIAL OFFICE COVER',
        tag: 'COMMERCIAL STUDY · 16:10',
        lines: facadeCompositionLines(1600, 1000),
      }),
      alt: 'Development demonstration commercial studio cover',
      width: 1600,
      height: 1000,
    },
    media: [
      {
        id: 'c1',
        type: 'Architectural Drawing',
        url: svgPlate({
          width: 1400,
          height: 920,
          title: 'DEV FIXTURE · OFFICE REFLECTED CEILING PLAN',
          tag: 'DRAWING ID-102 · ARCHITECTURAL DRAWING',
          bg: '#080808',
          lines: floorPlanLines(1400, 920),
        }),
        alt: 'Demonstration office layout drawing',
        caption: 'Commercial studio acoustic zoning & linear luminaire layout',
        width: 1400,
        height: 920,
        sortOrder: 1,
      },
    ],
  },
  {
    id: 'dev-fixture-3',
    slug: 'dev-retail-gallery-concept-demo',
    title: 'Linear Gallery Pavilion [Dev Demo]',
    shortDescription:
      'Demonstration commercial retail pavilion concept testing multi-item category grids.',
    description:
      'Third isolated demonstration fixture verifying commercial filtering and non-featured secondary ordering.',
    sector: 'Commercial',
    services: ['architectural-design', '3d-visualization-rendering'],
    location: 'Demo Plaza (Test Fixture)',
    year: '2025',
    projectStatus: 'Concept',
    featured: false,
    publicationStatus: 'Published',
    sortOrder: 3,
    createdAt: '2025-09-05T00:00:00Z',
    updatedAt: '2025-10-20T00:00:00Z',
    coverImage: {
      url: svgPlate({
        width: 1600,
        height: 1000,
        title: 'DEV FIXTURE · RETAIL PAVILION COVER',
        tag: 'COMMERCIAL CONCEPT · 16:10',
        lines: facadeCompositionLines(1600, 1000),
      }),
      alt: 'Development demonstration retail pavilion cover',
      width: 1600,
      height: 1000,
    },
    media: [],
  },
  {
    id: 'dev-fixture-draft',
    slug: 'dev-draft-internal-only',
    title: 'Confidential Draft Project [Never Public]',
    shortDescription: 'Draft fixture verifying unpublished records stay hidden from public queries.',
    description: 'Must never appear on public homepage or project routes.',
    sector: 'Residential',
    services: ['architectural-design'],
    featured: true,
    publicationStatus: 'Draft',
    sortOrder: 0,
    coverImage: {
      url: '',
      alt: 'Draft cover',
      width: 1600,
      height: 1000,
    },
    media: [],
  },
]
