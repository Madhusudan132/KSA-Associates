# Netlify Deployment Guide — KSA Associates Static Portfolio

## 1. Connect the Repository
1. Push the approved `release/ksa-static-website` branch to your GitHub repository.
2. In Netlify, choose **Add new site → Import an existing project → GitHub**.
3. Select the KSA Associates repository.

## 2. Build & Publish Settings
Netlify automatically detects `netlify.toml` at the repository root. Confirm these values match:

| Setting | Value |
|---|---|
| Branch to deploy | `release/ksa-static-website` |
| Base directory | `frontend` |
| Build command | `npm run build` |
| Publish directory | `dist` (relative to `frontend/`) |
| Node version | `22` (set via `NODE_VERSION = "22"`) |

Do **not** add any Supabase or Cloudinary environment variables — this site is permanently public-only and static.

## 3. SPA Routing, Security Headers & Caching
Configured in `netlify.toml`:
- **SPA fallback:** `/* → /index.html` (`200`, `force = false`) so direct visits and refreshes on `/projects` and `/projects/:slug` work while all static assets (images, GLB models, Draco decoders, favicons, `robots.txt`) serve directly.
- **Security headers:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and restrictive `Permissions-Policy`.
- **Caching:** immutable 1-year cache on Vite content-hashed `/assets/*`, `no-cache` on `/index.html`, 1-hour cache on `/robots.txt`, and 1-day `must-revalidate` cache on `/projects/*` so future image replacements refresh cleanly.

## 4. Custom Domain, HTTPS & SEO Activation
1. After purchasing your final domain, open **Site configuration → Domain management → Add custom domain** in Netlify.
2. Follow Netlify's DNS instructions (`A` / `CNAME` records) and enable **Automatic HTTPS (Let's Encrypt)**.
3. Once the live domain is active, add one build environment variable in Netlify:
   - Key: `VITE_SITE_URL`
   - Value: `https://your-final-domain.com` (no trailing slash)
4. Trigger a redeploy so canonical URLs and absolute `og:image` / `twitter:image` tags activate automatically.
5. Optionally add `frontend/public/sitemap.xml` and a `Sitemap:` line in `frontend/public/robots.txt`.

## 5. Updating Future Projects & Redeploying
1. Store original high-res files privately inside `D:\KSA-Associates\project-source-assets\<slug>\` (Git-ignored).
2. Convert optimized `.webp` images into `frontend/public/projects/<slug>/`.
3. Add the project entry to `frontend/src/data/projects.js` (see `PROJECT_MAINTENANCE.md`).
4. Verify locally with `npm run lint`, `npm run lint:ox`, and `npm run build` inside `frontend/`.
5. Commit and push to `release/ksa-static-website`. Netlify deploys automatically.

## 6. Rolling Back a Deployment
In Netlify, go to **Deploys**, select any previous successful deployment, and click **Publish deploy** to roll back immediately.
