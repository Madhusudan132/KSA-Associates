-- ============================================================================
-- Koushal Suthar & Associates (KSA) — Phase 10.1 Hardened Schema & Security
-- Target: PostgreSQL 15+ / Supabase (South Asia - Mumbai)
-- Note: Apply manually in Supabase SQL Editor or via `supabase db push` after review.
--       Do not execute against production until approved.
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Timestamp Trigger Helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Tables (Fresh Schema Definitions)
-- ----------------------------------------------------------------------------

-- 2a. Explicit studio admin allowlist (managed only via SQL Editor / service_role)
CREATE TABLE public.admin_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE CHECK (char_length(btrim(email)) BETWEEN 5 AND 254),
  role text NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2b. Portfolio projects
-- cover_image JSONB supports: url, thumbnail_url, alt, width, height,
-- cloudinary_public_id, cloudinary_resource_type
CREATE TABLE public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 180),
  short_description text NOT NULL DEFAULT '' CHECK (char_length(short_description) <= 400),
  description text NOT NULL DEFAULT '',
  sector text NOT NULL DEFAULT 'Residential' CHECK (sector IN ('Residential', 'Commercial')),
  services text[] NOT NULL DEFAULT '{}',
  location text NOT NULL DEFAULT '' CHECK (char_length(location) <= 160),
  year text NOT NULL DEFAULT '' CHECK (year = '' OR year ~ '^[0-9]{4}$'),
  project_status text NOT NULL DEFAULT 'Concept'
    CHECK (project_status IN ('Concept', 'Design Development', 'Under Construction', 'Completed')),
  cover_image jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (
      jsonb_typeof(cover_image) = 'object'
      AND (
        NOT (cover_image ? 'cloudinary_resource_type')
        OR cover_image->>'cloudinary_resource_type' IS NULL
        OR cover_image->>'cloudinary_resource_type' IN ('image', 'video', 'raw')
      )
    ),
  featured boolean NOT NULL DEFAULT false,
  publication_status text NOT NULL DEFAULT 'Draft'
    CHECK (publication_status IN ('Draft', 'Published')),
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2c. Ordered mixed-media gallery plates attached to projects
-- Note: Database RLS hides unpublished metadata rows, while direct public CDN
--       URL protection for Draft media must be enforced in the upload phase.
CREATE TABLE public.project_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  type text NOT NULL DEFAULT 'Image'
    CHECK (type IN ('Image', 'Video', 'Architectural Drawing', 'Floor Plan', '3D Render')),
  url text NOT NULL CHECK (char_length(btrim(url)) > 0),
  thumbnail_url text NOT NULL DEFAULT '',
  poster_url text NOT NULL DEFAULT '',
  cloudinary_public_id text
    CHECK (cloudinary_public_id IS NULL OR char_length(btrim(cloudinary_public_id)) > 0),
  cloudinary_resource_type text
    CHECK (cloudinary_resource_type IS NULL OR cloudinary_resource_type IN ('image', 'video', 'raw')),
  alt text NOT NULL DEFAULT '' CHECK (char_length(alt) <= 300),
  caption text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 500),
  width integer CHECK (width IS NULL OR width > 0),
  height integer CHECK (height IS NULL OR height > 0),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2d. Client project collaboration inquiries (public INSERT deferred to enquiry phase)
CREATE TABLE public.inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 160),
  email text NOT NULL CHECK (char_length(btrim(email)) BETWEEN 5 AND 254 AND position('@' IN email) > 1),
  phone text NOT NULL DEFAULT '' CHECK (char_length(phone) <= 40),
  sector text NOT NULL DEFAULT '' CHECK (sector IN ('', 'Residential', 'Commercial')),
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  project_title text NOT NULL DEFAULT '' CHECK (char_length(project_title) <= 180),
  message text NOT NULL CHECK (char_length(btrim(message)) BETWEEN 10 AND 4000),
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Reviewed', 'Archived')),
  source text NOT NULL DEFAULT 'website' CHECK (char_length(source) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 3. Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX idx_projects_published_sort
  ON public.projects (publication_status, sort_order, created_at DESC);

CREATE INDEX idx_projects_sector_published
  ON public.projects (sector, sort_order)
  WHERE publication_status = 'Published';

CREATE INDEX idx_projects_featured_published
  ON public.projects (sort_order, created_at DESC)
  WHERE publication_status = 'Published' AND featured = true;

CREATE INDEX idx_project_media_project_sort
  ON public.project_media (project_id, sort_order, created_at);

CREATE INDEX idx_inquiries_status_created
  ON public.inquiries (status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. Updated-At Triggers
-- ----------------------------------------------------------------------------
CREATE TRIGGER trg_admin_users_updated_at
  BEFORE UPDATE ON public.admin_users
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_project_media_updated_at
  BEFORE UPDATE ON public.project_media
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_inquiries_updated_at
  BEFORE UPDATE ON public.inquiries
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Hardened Security-Definer Admin Check (Parameterless, No Overload)
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.admin_users AS au
      WHERE au.user_id = auth.uid()
        AND au.is_active = true
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Explicit Role Grants (Least Privilege)
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated;

REVOKE ALL ON public.admin_users, public.projects, public.project_media, public.inquiries
  FROM PUBLIC, anon, authenticated;

-- Admin allowlist: authenticated read-only via RLS (writes only via postgres / service_role)
GRANT SELECT ON public.admin_users TO authenticated;

-- Projects & Media: public read on Published rows; active admins manage CRUD via RLS
GRANT SELECT ON public.projects TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.projects TO authenticated;

GRANT SELECT ON public.project_media TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.project_media TO authenticated;

-- Inquiries: NO public or authenticated INSERT grants yet; admin read/update/delete only
GRANT SELECT, UPDATE, DELETE ON public.inquiries TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Row Level Security Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inquiries ENABLE ROW LEVEL SECURITY;

-- admin_users policies (no client insert/update/delete; prevents role self-assignment)
CREATE POLICY admin_users_select_self_or_admin
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_admin());

-- projects policies
CREATE POLICY projects_anon_select_published
  ON public.projects
  FOR SELECT
  TO anon
  USING (publication_status = 'Published');

CREATE POLICY projects_auth_select_published_or_admin
  ON public.projects
  FOR SELECT
  TO authenticated
  USING (publication_status = 'Published' OR public.is_admin());

CREATE POLICY projects_admin_insert
  ON public.projects
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY projects_admin_update
  ON public.projects
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY projects_admin_delete
  ON public.projects
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- project_media policies (inherits visibility strictly from parent Published project)
CREATE POLICY project_media_anon_select_published
  ON public.project_media
  FOR SELECT
  TO anon
  USING (
    EXISTS (
      SELECT 1
      FROM public.projects AS p
      WHERE p.id = project_media.project_id
        AND p.publication_status = 'Published'
    )
  );

CREATE POLICY project_media_auth_select_published_or_admin
  ON public.project_media
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.projects AS p
      WHERE p.id = project_media.project_id
        AND p.publication_status = 'Published'
    )
  );

CREATE POLICY project_media_admin_insert
  ON public.project_media
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY project_media_admin_update
  ON public.project_media
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY project_media_admin_delete
  ON public.project_media
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- inquiries policies (admin-only management; public INSERT deferred to enquiry phase)
CREATE POLICY inquiries_admin_select
  ON public.inquiries
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

CREATE POLICY inquiries_admin_update
  ON public.inquiries
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY inquiries_admin_delete
  ON public.inquiries
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

COMMIT;
