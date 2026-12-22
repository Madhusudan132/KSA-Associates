# Cloudflare Pages Deployment Guide — KSA Associates Static Portfolio

Primary production URL: `https://ksa-associates.pages.dev`

## 1. Existing GitHub Integration Settings
| Setting | Value |
|---|---|
| GitHub repository | `Madhusudan132/KSA-Associates` |
| Production branch | `release/ksa-static-website` |
| Root directory | `frontend` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Environment variable | `NODE_VERSION=22` |
| Environment variable | `VITE_SITE_URL=https://ksa-associates.pages.dev` |

Do **not** add Supabase or Cloudinary environment variables — this site is permanently static and public-only.

## 2. Disable Non-Production Preview Builds
To avoid accidentally building or exposing archived backend branches (such as `fix/phase12-7-1-security` or `main`):
1. Open Cloudflare Dashboard → **Workers & Pages** → **ksa-associates** → **Settings** → **Builds & deployments**.
2. Under **Branch control**, set **Preview deployments** to **None** (deploy only `release/ksa-static-website`).

## 3. Headers, Caching & SPA Routing
- Security and cache headers are configured in `frontend/public/_headers` (copied automatically to `dist/_headers`).
- React SPA direct-route fallback (`/projects`, `/projects/:slug`) is handled natively by Cloudflare Pages (no `404.html` present).
- All seven project WebP assets, GLB models, Draco decoders, fonts, `robots.txt`, and `sitemap.xml` are served directly.

## 4. Rollback Reference
- `netlify.toml` and `NETLIFY_DEPLOYMENT.md` are retained temporarily as rollback references. Do not delete the existing Netlify site until Cloudflare Pages has been fully accepted.
- To roll back a Cloudflare Pages release, open **Deployments**, pick a previous successful deploy, and click **Rollback to this deploy**.
