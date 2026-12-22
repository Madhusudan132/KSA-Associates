# SEO & Google Search Console Guide — KSA Associates

Current production URL: `https://ksa-associates.pages.dev`

## 1. Add Property in Google Search Console
1. Sign in to [Google Search Console](https://search.google.com/search-console).
2. Click **Add property** and choose **URL prefix**.
3. Enter: `https://ksa-associates.pages.dev/`

## 2. Verify Ownership (Choose One Method)
- **Option A — HTML Meta Tag (Recommended):**
  1. Copy the `<meta name="google-site-verification" content="..." />` tag provided by Google Search Console.
  2. Paste it inside `<head>` of `frontend/index.html`.
  3. Commit, push to `release/ksa-static-website`, wait for Cloudflare Pages to deploy, then click **Verify**.
- **Option B — HTML Verification File:**
  1. Download the `googleXXXX.html` file provided by Google Search Console.
  2. Place it inside `frontend/public/` (Vite copies it to the root of `dist/`).
  3. Commit, push, wait for deploy, then click **Verify**.

*(Keep the verification tag or file in place — Google re-checks periodically.)*

## 3. Submit Sitemap & Inspect Key URLs
1. Open **Sitemaps** → enter `sitemap.xml` → click **Submit**.
   Full URL: `https://ksa-associates.pages.dev/sitemap.xml` (six public pages):
   - `/`
   - `/projects`
   - `/projects/tropical-residence`
   - `/projects/urban-residence`
   - `/projects/terracotta-residence`
   - `/projects/ivory-timber-kitchen`
2. Use **URL Inspection** on `/` and `/projects` and request indexing if desired.

## 4. Ongoing SEO Maintenance
- Whenever a new project is added to `frontend/src/data/projects.js`, append its `<url><loc>...</loc></url>` entry to `frontend/public/sitemap.xml`.
- Invalid `/projects/:slug` routes automatically emit `<meta name="robots" content="noindex, nofollow">` via `ProjectDetailPage.jsx`.

## 5. Migrating to a Custom Domain Later
When your final domain (e.g. `https://example.com`) is connected on Cloudflare Pages:
1. Set environment variable `VITE_SITE_URL=https://example.com` (no trailing slash).
2. Update `DEFAULT_SITE_URL` in `frontend/src/lib/seo.js`.
3. Replace `https://ksa-associates.pages.dev` with your custom domain in `frontend/index.html`, `frontend/public/sitemap.xml`, and `frontend/public/robots.txt`.
4. Commit, push, and add the custom domain property in Google Search Console.
