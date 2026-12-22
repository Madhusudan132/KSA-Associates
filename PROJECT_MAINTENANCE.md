# KSA Associates — Static Portfolio Maintenance Guide

This website is a **public-only static React + Vite portfolio**. There is no CMS, database, admin dashboard, or external media upload service.

## Current Project Folders

```text
frontend/public/projects/
├── tropical-residence/
│   └── cover.webp
├── urban-residence/
│   └── cover.webp
├── terracotta-residence/
│   └── cover.webp
└── ivory-timber-kitchen/
    ├── cover.webp
    ├── view-02.webp
    ├── view-03.webp
    └── view-04.webp
```

## How to Add a Future Project

1. **Store original high-resolution images privately** (Git-ignored):
   `D:\KSA-Associates\project-source-assets\<project-slug>\`
   Never place raw `.png` / `.jpg` source files inside `frontend/public/`.
2. **Optimize images to WebP** (native resolution, quality ~80–86, no upscaling):
   - Cover image → `cover.webp`
   - Additional views → `view-02.webp`, `view-03.webp`, etc.
3. **Place public WebP assets** under:
   `frontend/public/projects/<project-slug>/`
4. **Register the project** in `frontend/src/data/projects.js` by appending a new object to `STATIC_PROJECTS`.
5. **Configure fields**:
   - `id`: unique stable string (e.g. `'ksa-proj-05-villa'`)
   - `slug`: URL-safe slug matching the folder name
   - `title`: display title
   - `category` / `sector`: `'Residential'` or `'Interior Design'`
   - `type`: architectural type label (e.g. `'Contemporary Residential Architecture'`)
   - `location`: city/state (e.g. `'Hubli, Karnataka'`)
   - `featured`: `true` or `false`
   - `sortOrder`: numeric display order
   - `shortDescription` / `description`: design summary (do not invent dates, budgets, or unconfirmed construction claims)
   - `coverImage`: `{ url: '/projects/<slug>/cover.webp', alt, width, height, objectPosition }`
   - `media`: leave `[]` for single-image projects; list all unique gallery items for multi-image projects
6. **Verify locally**:
   Run `npm run lint`, `npm run lint:ox`, `npm run build`, and inspect `/`, `/projects`, and `/projects/<slug>` via `npm run preview`.
7. **Rebuild and redeploy**:
   Deploy the updated `frontend/dist` folder to your static host.

## Static Hosting & Domain Notes

- **Build output directory:** `frontend/dist`
- **SPA route fallback required:** configure your host to serve `index.html` for all unknown paths so direct refreshes on `/projects` and `/projects/:slug` work cleanly.
- **Canonical URLs & social images:** once the final production domain is chosen, set `VITE_SITE_URL=https://your-domain.com` at build time and add a `Sitemap:` line to `frontend/public/robots.txt` alongside a generated `sitemap.xml`.
