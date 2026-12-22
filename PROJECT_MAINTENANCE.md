# KSA Associates — Future Project Maintenance Guide

This website is a **developer-managed static React/Vite portfolio**. There is no admin dashboard, CMS, login, or database. All updates happen directly in code and images, then deploy automatically when pushed to GitHub.

- **Primary Production URL:** `https://ksa-associates.pages.dev`
- **Production Branch:** `release/ksa-static-website`
- **Project Data File:** `frontend/src/data/projects.js`
- **Public Image Folder:** `frontend/public/projects/`
- **Private Original Asset Archive (Git-ignored):** `D:\KSA-Associates\project-source-assets\`

---

## Step-by-Step: Adding a New Project

### 1. Receive Photographs from the Client
Collect the highest-resolution original `.jpg` or `.png` renders/photos and confirm the exact project title, category (`Residential` or `Interior Design`), architectural type, location, and short description. Do not invent completion dates, budgets, or construction claims.

### 2. Preserve Originals Outside `public/`
Save the untouched original files inside:
```text
D:\KSA-Associates\project-source-assets\<project-slug>\
```
This folder is Git-ignored so raw multi-megabyte files are never committed or published.

### 3. Optimize Images to WebP
Convert each image to `.webp` at native resolution (no upscaling, quality `80–86`):
- Cover image → `cover.webp`
- Extra gallery views (optional) → `view-02.webp`, `view-03.webp`, etc.

Example using Python Pillow:
```powershell
python -c "from PIL import Image, ImageOps; im = ImageOps.exif_transpose(Image.open('input.png')).convert('RGB'); im.save('cover.webp', 'WEBP', quality=86, method=6); print(im.size)"
```

### 4. Create the Public Project Folder
Create a lowercase, hyphenated folder matching the project `slug`:
```text
frontend/public/projects/<project-slug>/
├── cover.webp
├── view-02.webp   # optional
└── view-03.webp   # optional
```

### 5. Register the Project in `frontend/src/data/projects.js`
Append a new object to `STATIC_PROJECTS`. Keep `media: []` for single-image projects (so no duplicate gallery renders below the hero), or list every unique image in `media` for multi-image galleries.

**Accurate Example:**
```js
{
  id: 'ksa-proj-05-courtyard-home',
  slug: 'courtyard-home',
  title: 'The Courtyard Home',
  category: 'Residential',            // 'Residential' or 'Interior Design'
  sector: 'Residential',
  type: 'Modern Courtyard Architecture',
  location: 'Hubli, Karnataka',
  featured: true,
  sortOrder: 5,
  shortDescription:
    'A serene courtyard residence balancing daylight, natural stone, and timber screens.',
  description:
    'A serene courtyard residence balancing daylight, natural stone, and timber screens.',
  coverImage: {
    url: '/projects/courtyard-home/cover.webp',
    alt: 'The Courtyard Home — exterior architectural visualization',
    width: 1600,
    height: 1000,
    objectPosition: 'center center',  // Use e.g. 'center 52%' for portrait covers
  },
  media: [
    // Leave empty ([]) for single-image projects.
    // For multi-image projects, list all unique gallery items (including cover.webp):
    {
      id: 'courtyard-home-01',
      type: '3D Render',
      url: '/projects/courtyard-home/cover.webp',
      alt: 'Main courtyard elevation',
      caption: 'Courtyard Elevation',
      width: 1600,
      height: 1000,
      order: 1,
    },
    {
      id: 'courtyard-home-02',
      type: '3D Render',
      url: '/projects/courtyard-home/view-02.webp',
      alt: 'Living space overlooking the courtyard',
      caption: 'Interior Courtyard View',
      width: 1600,
      height: 1000,
      order: 2,
    },
  ],
}
```

### 6. Update `sitemap.xml` and `_headers`
1. Add the new page URL to `frontend/public/sitemap.xml`:
   ```xml
   <url>
     <loc>https://ksa-associates.pages.dev/projects/courtyard-home</loc>
   </url>
   ```
2. Add a cache rule to `frontend/public/_headers` (matching the existing project folders):
   ```text
   /projects/courtyard-home/*
     Cache-Control: public, max-age=86400, must-revalidate
   ```

### 7. Manage "More Projects Coming Soon" Placeholders
Placeholder cards are stored in `COMING_SOON_PLACEHOLDERS` inside `frontend/src/data/projects.js`. They are intentionally non-clickable. As real projects are added, you can keep, edit, or remove entries from that array — no UI component changes are needed.

---

## Updating Contact Details
Edit `contactConfig` inside `frontend/src/config/siteConfig.js`:
- `phone`
- `whatsappNumber` (digits only with country code, e.g. `919663818621`)
- `whatsappDisplay`
- `email`
- `instagramUsername` / `instagramUrl`
- `location`

Keep `isPlaceholder: false` so all links remain active in production.

---

## Testing, Deploying & Rolling Back

### 1. Test Locally
```powershell
Set-Location D:\KSA-Associates\frontend
npm run lint
npm run lint:ox
npm run build
npm run preview
```
Open the preview URL and check `/`, `/projects`, `/projects/<new-slug>`, image framing, lightbox navigation, and footer spacing.

### 2. Commit & Push to GitHub
```powershell
Set-Location D:\KSA-Associates
git status
git add frontend/public/projects/<slug> frontend/src/data/projects.js frontend/public/sitemap.xml frontend/public/_headers
git commit -m "feat: add <Project Title> portfolio entry"
git push origin release/ksa-static-website
```

### 3. Verify Cloudflare Automatic Deployment
Open Cloudflare Dashboard → **Workers & Pages → ksa-associates → Deployments**. Confirm the latest commit builds and publishes cleanly, then verify `https://ksa-associates.pages.dev/projects/<slug>`.

*(Never remove `frontend/public/google2ff860718132c946.html` — Google Search Console uses it to keep ownership verified.)*

### 4. Roll Back a Failed Deployment
In Cloudflare Dashboard → **Deployments**, locate the previous successful deployment, click the menu (`...`), and select **Rollback to this deploy**. To fix permanently in Git, revert the offending commit and push to `release/ksa-static-website`.
