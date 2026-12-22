/**
 * Centralized static portfolio data for Koushal Suthar & Associates (KSA).
 *
 * All images are local root-relative paths served from `frontend/public/projects/`.
 * To add future projects:
 *   1. Place optimized images in `frontend/public/projects/<project-slug>/`
 *      (e.g. `cover.webp`, `view-02.webp`, `view-03.webp`).
 *   2. Add a new object to `STATIC_PROJECTS` below.
 *   3. Rebuild (`npm run build`) — no UI component edits are required.
 *
 * Note: These entries represent architectural design visualizations.
 * Do not invent completion dates, client names, floor areas, budgets, or
 * construction statuses unless explicitly confirmed by the studio.
 */

export const STATIC_PROJECTS = [
  {
    id: 'ksa-proj-01-tropical-residence',
    slug: 'tropical-residence',
    title: 'The Tropical Residence',
    category: 'Residential',
    sector: 'Residential',
    type: 'Tropical Residential Architecture',
    location: 'Hubli, Karnataka',
    featured: true,
    sortOrder: 1,
    shortDescription:
      'A tropical-inspired residence combining pitched roof forms, exposed brick textures, timber detailing, expansive glazing and lush landscape integration.',
    description:
      'A tropical-inspired residence combining pitched roof forms, exposed brick textures, timber detailing, expansive glazing and lush landscape integration.',
    coverImage: {
      url: '/projects/tropical-residence/cover.webp',
      alt: 'The Tropical Residence — portrait architectural visualization showing sloping pitched roofs, exposed red brick, large gable glazing, and a covered car porch framed by tropical palms',
      width: 1536,
      height: 2752,
      objectPosition: 'center 52%',
    },
    media: [],
  },
  {
    id: 'ksa-proj-02-urban-residence',
    slug: 'urban-residence',
    title: 'The Urban Residence',
    category: 'Residential',
    sector: 'Residential',
    type: 'Contemporary Residential Architecture',
    location: 'Hubli, Karnataka',
    featured: true,
    sortOrder: 2,
    shortDescription:
      'A contemporary urban residence defined by geometric volumes, layered balconies, warm earthy finishes and integrated greenery.',
    description:
      'A contemporary urban residence defined by geometric volumes, layered balconies, warm earthy finishes and integrated greenery.',
    coverImage: {
      url: '/projects/urban-residence/cover.webp',
      alt: 'The Urban Residence — multi-level rectangular facade visualization with a warm brown cantilevered frame, planted terrace balconies, and flat roof geometry',
      width: 1376,
      height: 768,
      objectPosition: 'center center',
    },
    media: [],
  },
  {
    id: 'ksa-proj-03-terracotta-residence',
    slug: 'terracotta-residence',
    title: 'The Terracotta Residence',
    category: 'Residential',
    sector: 'Residential',
    type: 'Modern Residential Architecture',
    location: 'Hubli, Karnataka',
    featured: true,
    sortOrder: 3,
    shortDescription:
      'A modern residential composition featuring terracotta lattice screens, clean white architectural frames, textured surfaces and a restrained material palette.',
    description:
      'A modern residential composition featuring terracotta lattice screens, clean white architectural frames, textured surfaces and a restrained material palette.',
    coverImage: {
      url: '/projects/terracotta-residence/cover.webp',
      alt: 'The Terracotta Residence — white geometric residence visualization featuring an exposed brick lattice screen facade and recessed upper balcony',
      width: 1600,
      height: 1194,
      objectPosition: 'center center',
    },
    media: [],
  },
  {
    id: 'ksa-proj-04-ivory-timber-kitchen',
    slug: 'ivory-timber-kitchen',
    title: 'The Ivory & Timber Kitchen',
    category: 'Interior Design',
    sector: 'Interior Design',
    type: 'Luxury Kitchen Interior',
    location: 'Hubli, Karnataka',
    featured: true,
    sortOrder: 4,
    shortDescription:
      'A refined kitchen interior combining ivory-toned surfaces, warm timber finishes, integrated lighting, elegant cabinetry and a sculptural central island.',
    description:
      'A refined kitchen interior combining ivory-toned surfaces, warm timber finishes, integrated lighting, elegant cabinetry and a sculptural central island.',
    coverImage: {
      url: '/projects/ivory-timber-kitchen/cover.webp',
      alt: 'The Ivory & Timber Kitchen — symmetrical frontal view of the fluted-timber central island, sculptural ceiling feature, pendant lighting, and backlit cabinetry',
      width: 2262,
      height: 1512,
      objectPosition: 'center center',
    },
    media: [
      {
        id: 'ivory-timber-kitchen-01',
        type: '3D Render',
        url: '/projects/ivory-timber-kitchen/cover.webp',
        alt: 'Symmetrical frontal view of the fluted-timber central island and backlit shelving',
        caption: 'Central Island & Backlit Cabinetry — Frontal View',
        width: 2262,
        height: 1512,
        order: 1,
      },
      {
        id: 'ivory-timber-kitchen-02',
        type: '3D Render',
        url: '/projects/ivory-timber-kitchen/view-02.webp',
        alt: 'Wide perspective showing the main preparation counter, sink wall, timber windows, and central island',
        caption: 'Wide Interior Perspective — Preparation & Window Wall',
        width: 2688,
        height: 1512,
        order: 2,
      },
      {
        id: 'ivory-timber-kitchen-03',
        type: '3D Render',
        url: '/projects/ivory-timber-kitchen/view-03.webp',
        alt: 'Axial symmetrical view along the central island looking toward the rear timber-framed glazing',
        caption: 'Axial View — Symmetry & Daylight Framing',
        width: 2688,
        height: 1512,
        order: 3,
      },
      {
        id: 'ivory-timber-kitchen-04',
        type: '3D Render',
        url: '/projects/ivory-timber-kitchen/view-04.webp',
        alt: 'Angled view highlighting the arched illuminated display niches, marble island, and cooking zone',
        caption: 'Arched Display Niches & Cooking Elevation',
        width: 2688,
        height: 1512,
        order: 4,
      },
    ],
  },
]

/**
 * Non-interactive architectural placeholder cards displayed alongside
 * published commissions in the `All` view. These entries never navigate
 * to project detail routes and do not count as completed projects.
 */
export const COMING_SOON_PLACEHOLDERS = [
  {
    id: 'coming-soon-01',
    slot: '01',
    label: 'More Projects Coming Soon',
    note: 'Additional architectural visualizations and spatial studies will be added here.',
  },
  {
    id: 'coming-soon-02',
    slot: '02',
    label: 'More Projects Coming Soon',
    note: 'Upcoming residential and interior design documentation is being curated.',
  },
]
