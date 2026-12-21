import {
  UUID_REGEX,
  buildPublicCloudinaryUrl,
  buildSignedCloudinaryDeliveryUrl,
  getCloudinaryEnv,
  handleCors,
  jsonResponse,
  requireActiveAdmin,
  sanitizeDbError,
  type CloudinaryEnv,
} from '../_shared/cloudinary.ts'

type AssetDeliveryUrls = {
  url: string
  thumbnailUrl: string
  fullUrl: string
  posterUrl: string
  cardUrl?: string
}

type CoverDeliveryUrls = Omit<AssetDeliveryUrls, 'posterUrl'> & {
  posterUrl?: string
}

async function resolveAssetUrls(
  env: CloudinaryEnv,
  options: {
    publicId: string
    resourceType: 'image' | 'video'
    deliveryType: 'authenticated' | 'upload'
    format?: string
    version?: number | null
    mediaType?: string
  }
): Promise<AssetDeliveryUrls> {
  const isVideo = options.resourceType === 'video' || options.mediaType === 'Video'
  const isTechnical =
    options.mediaType === 'Architectural Drawing' || options.mediaType === 'Floor Plan'

  if (options.deliveryType === 'authenticated') {
    if (isVideo) {
      const [streamUrl, posterUrl] = await Promise.all([
        buildSignedCloudinaryDeliveryUrl(env, {
          publicId: options.publicId,
          resourceType: 'video',
          deliveryType: 'authenticated',
          format: options.format || 'mp4',
          version: options.version,
        }),
        buildSignedCloudinaryDeliveryUrl(env, {
          publicId: options.publicId,
          resourceType: 'video',
          deliveryType: 'authenticated',
          format: 'jpg',
          version: options.version,
          transformation: 'so_1,f_jpg,q_auto,w_1200,c_limit',
        }),
      ])
      return {
        url: streamUrl,
        thumbnailUrl: posterUrl,
        posterUrl,
        fullUrl: streamUrl,
      }
    }

    const imageQuality = isTechnical ? 'q_90' : 'q_auto'
    const [thumbUrl, cardUrl, fullUrl] = await Promise.all([
      buildSignedCloudinaryDeliveryUrl(env, {
        publicId: options.publicId,
        resourceType: 'image',
        deliveryType: 'authenticated',
        format: options.format || 'webp',
        version: options.version,
        transformation: `f_auto,${imageQuality},w_480,c_limit`,
      }),
      buildSignedCloudinaryDeliveryUrl(env, {
        publicId: options.publicId,
        resourceType: 'image',
        deliveryType: 'authenticated',
        format: options.format || 'webp',
        version: options.version,
        transformation: `f_auto,${imageQuality},w_960,c_limit`,
      }),
      buildSignedCloudinaryDeliveryUrl(env, {
        publicId: options.publicId,
        resourceType: 'image',
        deliveryType: 'authenticated',
        format: options.format || 'webp',
        version: options.version,
        transformation: `f_auto,${imageQuality},w_1600,c_limit`,
      }),
    ])

    return {
      url: fullUrl,
      thumbnailUrl: thumbUrl,
      cardUrl,
      fullUrl,
      posterUrl: '',
    }
  }

  // Public `upload` delivery
  if (isVideo) {
    const streamUrl = buildPublicCloudinaryUrl(env.cloudName, {
      publicId: options.publicId,
      resourceType: 'video',
      format: options.format || 'mp4',
      version: options.version,
    })
    const posterUrl = buildPublicCloudinaryUrl(env.cloudName, {
      publicId: options.publicId,
      resourceType: 'video',
      format: 'jpg',
      version: options.version,
      transformation: 'so_1,f_jpg,q_auto,w_1200,c_limit',
    })
    return { url: streamUrl, thumbnailUrl: posterUrl, posterUrl, fullUrl: streamUrl }
  }

  const imageQuality = isTechnical ? 'q_90' : 'q_auto'
  return {
    url: buildPublicCloudinaryUrl(env.cloudName, {
      publicId: options.publicId,
      resourceType: 'image',
      format: options.format || 'webp',
      version: options.version,
      transformation: `f_auto,${imageQuality},w_1600,c_limit`,
    }),
    thumbnailUrl: buildPublicCloudinaryUrl(env.cloudName, {
      publicId: options.publicId,
      resourceType: 'image',
      format: options.format || 'webp',
      version: options.version,
      transformation: `f_auto,${imageQuality},w_480,c_limit`,
    }),
    cardUrl: buildPublicCloudinaryUrl(env.cloudName, {
      publicId: options.publicId,
      resourceType: 'image',
      format: options.format || 'webp',
      version: options.version,
      transformation: `f_auto,${imageQuality},w_960,c_limit`,
    }),
    fullUrl: buildPublicCloudinaryUrl(env.cloudName, {
      publicId: options.publicId,
      resourceType: 'image',
      format: options.format || 'webp',
      version: options.version,
      transformation: `f_auto,${imageQuality},w_1600,c_limit`,
    }),
    posterUrl: '',
  }
}

Deno.serve(async (req: Request) => {
  const cors = handleCors(req)
  if (cors) return cors

  // Strict active admin gate: unsigned Draft / authenticated media URLs are never issued to anon/non-admin
  const { auth, errorResponse } = await requireActiveAdmin(req)
  if (errorResponse || !auth) return errorResponse!

  let env: CloudinaryEnv
  try {
    env = getCloudinaryEnv()
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Cloudinary config missing.' },
      500
    )
  }

  let body: Record<string, unknown> = {}
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return jsonResponse({ error: 'Invalid JSON request payload.' }, 400)
  }

  // Batch cover URL signing for AdminProjectsPage list thumbnails
  if (Array.isArray(body.coverProjectIds)) {
    const validIds = body.coverProjectIds
      .filter((id): id is string => typeof id === 'string' && UUID_REGEX.test(id.trim()))
      .map((id) => id.trim())
      .slice(0, 50)

    if (validIds.length === 0) {
      return jsonResponse({ coverUrls: {} })
    }

    const { data: projectRows, error: projErr } = await auth.userClient
      .from('projects')
      .select('id, cover_image')
      .in('id', validIds)

    if (projErr) {
      return jsonResponse(sanitizeDbError(projErr, 'Unable to query project covers.'), 502)
    }

    const coverUrls: Record<string, string> = {}
    for (const row of projectRows || []) {
      const coverObj =
        row.cover_image && typeof row.cover_image === 'object'
          ? (row.cover_image as Record<string, unknown>)
          : {}
      const pid = typeof coverObj.cloudinary_public_id === 'string' ? coverObj.cloudinary_public_id : ''
      if (!pid) continue

      const dtype: 'authenticated' | 'upload' =
        coverObj.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'
      const resolved = await resolveAssetUrls(env, {
        publicId: pid,
        resourceType: coverObj.cloudinary_resource_type === 'video' ? 'video' : 'image',
        deliveryType: dtype,
        format: typeof coverObj.cloudinary_format === 'string' ? coverObj.cloudinary_format : '',
        version: Number(coverObj.cloudinary_version) > 0 ? Number(coverObj.cloudinary_version) : null,
      })
      coverUrls[row.id] = resolved.thumbnailUrl || resolved.url
    }

    return jsonResponse({ coverUrls })
  }

  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : ''
  if (!UUID_REGEX.test(projectId)) {
    return jsonResponse({ error: 'Valid project UUID is required.' }, 400)
  }

  const { data: projectRow, error: projectErr } = await auth.userClient
    .from('projects')
    .select('id, cover_image')
    .eq('id', projectId)
    .maybeSingle()

  if (projectErr) {
    return jsonResponse(sanitizeDbError(projectErr, 'Unable to query project record.'), 502)
  }

  if (!projectRow) {
    return jsonResponse({ error: 'Project record not found.' }, 404)
  }

  const { data: mediaRows, error: mediaErr } = await auth.userClient
    .from('project_media')
    .select('*')
    .eq('project_id', projectId)
    .order('sort_order', { ascending: true })

  if (mediaErr) {
    return jsonResponse(sanitizeDbError(mediaErr, 'Unable to load project media records.'), 502)
  }

  const mediaUrls: Record<string, AssetDeliveryUrls> = {}
  for (const row of mediaRows || []) {
    if (!row.cloudinary_public_id) {
      mediaUrls[row.id] = {
        url: row.url,
        thumbnailUrl: row.thumbnail_url || row.url,
        posterUrl: row.poster_url || '',
        fullUrl: row.url,
      }
      continue
    }

    const dtype: 'authenticated' | 'upload' =
      row.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'
    const rtype: 'image' | 'video' =
      row.cloudinary_resource_type === 'video' || row.type === 'Video' ? 'video' : 'image'

    mediaUrls[row.id] = await resolveAssetUrls(env, {
      publicId: row.cloudinary_public_id,
      resourceType: rtype,
      deliveryType: dtype,
      format: row.cloudinary_format || '',
      version: Number(row.cloudinary_version) > 0 ? Number(row.cloudinary_version) : null,
      mediaType: row.type,
    })
  }

  let coverUrls: CoverDeliveryUrls | null = null
  const coverObj =
    projectRow.cover_image && typeof projectRow.cover_image === 'object'
      ? (projectRow.cover_image as Record<string, unknown>)
      : {}

  if (typeof coverObj.cloudinary_public_id === 'string' && coverObj.cloudinary_public_id) {
    const dtype: 'authenticated' | 'upload' =
      coverObj.cloudinary_delivery_type === 'upload' ? 'upload' : 'authenticated'
    coverUrls = await resolveAssetUrls(env, {
      publicId: coverObj.cloudinary_public_id,
      resourceType: coverObj.cloudinary_resource_type === 'video' ? 'video' : 'image',
      deliveryType: dtype,
      format: typeof coverObj.cloudinary_format === 'string' ? coverObj.cloudinary_format : '',
      version: Number(coverObj.cloudinary_version) > 0 ? Number(coverObj.cloudinary_version) : null,
    })
  } else if (typeof coverObj.url === 'string' && coverObj.url) {
    coverUrls = {
      url: coverObj.url,
      thumbnailUrl:
        typeof coverObj.thumbnail_url === 'string' && coverObj.thumbnail_url
          ? coverObj.thumbnail_url
          : coverObj.url,
      fullUrl: coverObj.url,
    }
  }

  return jsonResponse({
    projectId,
    mediaUrls,
    coverUrls,
  })
})
