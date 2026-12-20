# KSA Associates — Contact Configuration Setup Guide

This website uses a single centralized configuration object (`contactConfig`, also exposed as `siteConfig.contact`) so studio contact details are updated in one place across the Contact section, Footer, Project Inquiry banner, and floating WhatsApp button.

## Configuration File Path

- **Primary configuration module:** `D:\KSA-Associates\frontend\src\config\siteConfig.js`
- **Optional environment overrides (build-time):** `D:\KSA-Associates\frontend\.env` (documented in `D:\KSA-Associates\frontend\.env.example`)

---

## Current Temporary / Placeholder Values

While `isPlaceholder: true`, the site displays temporary demo details and **disables all external contact links** (`tel:`, `mailto:`, `wa.me`, and Instagram profile links):

| Field | Placeholder Value |
| :--- | :--- |
| `firmName` | `Koushal Suthar & Associates` |
| `phone` | `+91 XXXXX XXXXX` |
| `whatsappNumber` | `''` (`whatsappDisplay: 'Not configured'`) |
| `email` | `studio@example.com` |
| `instagramUsername` | `@ksa_architects_demo` |
| `instagramUrl` | `''` |
| `location` | `Hubli, Karnataka, India (temporary)` |
| `isPlaceholder` | `true` |

---

## How to Activate Live Studio Contact Links

You can activate live details in **either** of two ways:

### Option A — Update `contactConfig` directly in `frontend/src/config/siteConfig.js`

Edit `contactConfig` in `D:\KSA-Associates\frontend\src\config\siteConfig.js`:

```js
export const contactConfig = {
  firmName: 'Koushal Suthar & Associates',
  phone: '+91 98765 43210',
  whatsappNumber: '919876543210', // Country code + number, digits only for wa.me
  whatsappDisplay: '+91 98765 43210',
  whatsappPrefilledMessage:
    "Hello Koushal Suthar & Associates, I'd like to discuss an architectural or interior project.",
  email: 'real-studio-email@example-domain.com',
  instagramUsername: '@ksa_architects',
  instagramUrl: 'https://www.instagram.com/ksa_architects/',
  location: 'Your Verified Office Address, Hubli, Karnataka, India',
  isPlaceholder: false, // <-- Flip from `!hasEnvOverrides` / `true` to `false`
  // ...
}
```

### Option B — Supply Public Vite Environment Variables (`frontend/.env`)

Set public `VITE_*` variables in `frontend/.env` (automatically sets `isPlaceholder` to `false` via `hasEnvOverrides`):

- `VITE_CONTACT_EMAIL` — studio email used for `mailto:` links
- `VITE_CONTACT_PHONE` — display telephone number used for `tel:` links
- `VITE_WHATSAPP_NUMBER` — WhatsApp number with country code (`wa.me/<digits>`)
- `VITE_INSTAGRAM_USERNAME` — display handle (e.g. `@ksa_architects`)
- `VITE_INSTAGRAM_URL` — full `https://www.instagram.com/...` profile URL
- `VITE_OFFICE_ADDRESS` — verified office address string

> **Rule:** Never place API secrets, SMTP/Gmail passwords, or `service_role` keys in `VITE_*` environment variables or `siteConfig.js`.

---

## Enabled Link Behaviors (Once `isPlaceholder` is `false`)

- **Phone (`tel:`):** `buildTelUrl()` strips whitespace and activates click-to-call in `ContactSection`, `Footer`, and `ProjectInquiry`.
- **WhatsApp (`https://wa.me/...`):** `buildWhatsAppUrl()` appends URL-encoded `whatsappPrefilledMessage` cleanly to the Contact card, Footer, Project Inquiry, and floating `WhatsAppButton`.
- **Email (`mailto:`):** `buildMailtoUrl()` activates studio email links (excluding `@example.com` addresses).
- **Instagram (`https://www.instagram.com/...`):** `buildInstagramUrl()` enables external profile navigation with `target="_blank" rel="noopener noreferrer"`.

---

## Future Contact Form & Notification Roadmap (Phase 15)

- `contactConfig.futureIntegration` documents the planned **Phase 15** backend integration (`public.inquiries` in Supabase + automated Gmail notifications sent from a secure server-side Edge Function using protected backend secrets).
- Public `inquiries` inserts, email transport, database migrations, and SMTP/API secrets remain intentionally disabled during this temporary configuration task.
