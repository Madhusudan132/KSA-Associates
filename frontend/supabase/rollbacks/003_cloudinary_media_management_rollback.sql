-- ============================================================================
-- Rollback for Migration 003 — Phase 12.2 Cloudinary Media Management
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.reorder_project_media(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.set_project_cover_media(uuid, uuid);

DROP INDEX IF EXISTS public.uq_project_media_cloudinary_asset_id;
DROP INDEX IF EXISTS public.uq_project_media_cloudinary_public_id;

ALTER TABLE public.projects
  DROP CONSTRAINT IF EXISTS chk_projects_cover_delivery_type;

ALTER TABLE public.project_media
  DROP CONSTRAINT IF EXISTS chk_project_media_duration_seconds,
  DROP CONSTRAINT IF EXISTS chk_project_media_file_size_bytes,
  DROP CONSTRAINT IF EXISTS chk_project_media_cloudinary_format,
  DROP CONSTRAINT IF EXISTS chk_project_media_cloudinary_version,
  DROP CONSTRAINT IF EXISTS chk_project_media_delivery_type,
  DROP CONSTRAINT IF EXISTS chk_project_media_cloudinary_asset_id,
  DROP COLUMN IF EXISTS duration_seconds,
  DROP COLUMN IF EXISTS file_size_bytes,
  DROP COLUMN IF EXISTS cloudinary_format,
  DROP COLUMN IF EXISTS cloudinary_version,
  DROP COLUMN IF EXISTS cloudinary_delivery_type,
  DROP COLUMN IF EXISTS cloudinary_asset_id;

COMMIT;
