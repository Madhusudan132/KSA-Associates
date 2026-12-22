# KSA Associates — Final Project Handover

- **Project:** Koushal Suthar & Associates (KSA) — Public Architectural Portfolio
- **Production URL (Primary):** `https://ksa-associates.pages.dev`
- **Temporary Backup URL:** `https://ksa-associates.netlify.app` *(retain temporarily until final sign-off)*
- **Repository:** `https://github.com/Madhusudan132/KSA-Associates`
- **Production Branch:** `release/ksa-static-website`
- **Current Release Commit:** `c366dc2` (`chore: add Google Search Console verification`)

---

## 1. Website Summary & Features
A permanently **public-only static architectural portfolio** (no admin dashboard, CMS, authentication, database, or media-upload backend).

- **Hero & 3D Exhibition:** Interactive Three.js villa model (`ksa-villa.glb`) with Draco compression, scroll-driven exploded animation, and eight architectural annotations.
- **Selected Work & Projects (`/projects`):** Four featured design visualizations (`The Tropical Residence`, `The Urban Residence`, `The Terracotta Residence`, `The Ivory & Timber Kitchen`), category filters (`All`, `Residential`, `Interior Design`), and two non-clickable `"More Projects Coming Soon"` architectural drafting placeholders.
- **Project Detail Pages (`/projects/:slug`):** Balanced responsive hero framing (portrait `<=560px / 75vh`, landscape `<=1200px / 70vh`, zero cropping), native-ratio multi-image kitchen gallery, and finite fullscreen lightbox (`1 → 2 → 3 → 4 → stop`, keyboard arrows, `Escape`, touch swipe, zoom, focus restoration).
- **Navigation & Motion:** Fixed responsive navbar with exact numeric Lenis scroll alignment, GSAP staggered scroll reveals, architectural divider draws, SVG drafting line motion, and full `prefers-reduced-motion` support.
- **Contact & Footer:** Active `tel:`, `mailto:`, WhatsApp (`wa.me`), and Instagram links, floating WhatsApp button, and compact four-column footer with `Back to Top`.

---

## 2. Technology Stack & Architecture
- **Frontend:** React 19, Vite 8, React Router 7, Tailwind CSS v4
- **3D & Motion:** Three.js, React Three Fiber, Drei, GSAP + ScrollTrigger, Lenis
- **Icons & Fonts:** Lucide React, Space Grotesk, Manrope
- **Assets:** Local optimized `.webp` images under `frontend/public/projects/`, GLB model & Draco decoders under `frontend/public/`
- **Runtime Dependencies:** 11 direct npm packages (`@supabase/supabase-js` and all admin/CMS code permanently removed from the active release branch)
- **Total Build Output:** ~`7.52 MB` (`frontend/dist/`)

---

## 3. Cloudflare Pages Hosting Configuration (Primary)
| Setting | Value |
|---|---|
| GitHub Repository | `Madhusudan132/KSA-Associates` |
| Production Branch | `release/ksa-static-website` |
| Root Directory | `frontend` |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Environment Variable | `NODE_VERSION=22` |
| Environment Variable | `VITE_SITE_URL=https://ksa-associates.pages.dev` |
| Headers & Caching | `frontend/public/_headers` (copied to `dist/_headers`) |
| SPA Fallback | Native Cloudflare Pages SPA fallback (no `404.html`) |

**Free Plan & Limitations:**
- Cloudflare Pages Free plan provides global CDN, automatic HTTPS, unlimited static bandwidth, and 500 builds/month.
- Set **Preview deployments** to **None** under **Settings → Builds & deployments → Branch control** so archived backend branches are never built.

**Temporary Backup (Netlify):**
- `netlify.toml` and `NETLIFY_DEPLOYMENT.md` are retained as temporary rollback references. Do not delete the Netlify site until you explicitly decide to retire it.

---

## 4. Local Development & Deployment
```powershell
Set-Location D:\KSA-Associates\frontend
npm install
npm run dev       # Local development server
npm run lint      # ESLint
npm run lint:ox   # Oxlint
npm run build     # Production build -> frontend/dist/
npm run preview   # Preview production build locally
```

To deploy updates:
1. Make changes locally and verify with `npm run lint`, `npm run lint:ox`, and `npm run build`.
2. Commit and push to `release/ksa-static-website`:
   ```powershell
   git push origin release/ksa-static-website
   ```
3. Cloudflare Pages builds and publishes automatically.

---

## 5. Contact Information Configuration
Configured centrally in `frontend/src/config/siteConfig.js` (no `.env` file required in production):
- **Firm:** Koushal Suthar & Associates
- **Phone:** `+91 9663818621` (`tel:+919663818621`)
- **WhatsApp:** `+91 9663818621` (`https://wa.me/919663818621`)
- **Email:** `koushalsutharandassociates@gmail.com`
- **Instagram:** `@koushalsutharandassociates` (`https://www.instagram.com/koushalsutharandassociates/`)
- **Location:** Hubli, Karnataka, India

Optional `VITE_*` overrides are documented in `frontend/.env.example`.

---

## 6. SEO & Google Search Console Status
- **Ownership Verification:** Verified via tracked file `frontend/public/google2ff860718132c946.html` *(do not delete or rename)*.
- **Sitemap:** `https://ksa-associates.pages.dev/sitemap.xml` (HTTP 200, 6 valid public URLs).
- **Robots:** `https://ksa-associates.pages.dev/robots.txt` (`Allow: /` + `Sitemap:` directive).
- **Structured Data:** Valid `Organization` JSON-LD in `frontend/index.html` using confirmed studio details only.
- **Invalid Routes:** Automatically emit `<meta name="robots" content="noindex, nofollow">`.
- **Current Google Status:** Ownership verified; sitemap returns HTTP 200 and awaits Google processing; live URL inspection confirms indexing eligibility, while manual indexing request quota was temporarily exceeded for the day.

---

## 7. Ownership, Backup & Rollback
- **Ownership:** Repository (`Madhusudan132/KSA-Associates`), Cloudflare Pages project, and Google Search Console property should remain under owner-controlled accounts.
- **Original Source Assets:** Stored privately outside Git in `D:\KSA-Associates\project-source-assets\` (Git-ignored). Keep a separate offline/cloud backup.
- **Archived Backend History:** Preserved locally on branch `fix/phase12-7-1-security` at commit `d4eede9` (not deployed, not deleted).
- **Legacy Root `src/` Archive:** Preserved locally in Git-ignored `backups/legacy-root-src/`.
- **Rollback:** In Cloudflare Dashboard → **Workers & Pages → ksa-associates → Deployments**, select a previous successful deploy and click **Rollback to this deploy**. Alternatively, revert the commit locally and push.

---

## 8. Future Custom Domain Setup
When a custom domain (e.g. `https://example.com`) is purchased later:
1. Add the custom domain inside Cloudflare Pages (**Custom domains**) and verify HTTPS activates.
2. Update `VITE_SITE_URL=https://example.com` in Cloudflare Pages environment variables.
3. Update `DEFAULT_SITE_URL` in `frontend/src/lib/seo.js`.
4. Replace `https://ksa-associates.pages.dev` with the new domain in `frontend/index.html`, `frontend/public/sitemap.xml`, and `frontend/public/robots.txt`.
5. Commit, push, and add/verify the new domain inside Google Search Console and resubmit `sitemap.xml`.

---

*Note: This document contains no passwords, API keys, or private tokens. Future project additions and edits are developer-managed — see [PROJECT_MAINTENANCE.md](PROJECT_MAINTENANCE.md).*
