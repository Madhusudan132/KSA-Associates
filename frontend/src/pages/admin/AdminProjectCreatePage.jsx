import { useNavigate } from 'react-router-dom'
import AdminProjectForm from '../../components/admin/AdminProjectForm'
import { siteConfig } from '../../config/siteConfig'
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges'
import {
  ADMIN_PROJECTS_PATH,
  buildAdminProjectEditPath,
} from '../../lib/adminPaths'
import { useDocumentMetadata } from '../../lib/seo'
import { createAdminDraftProject } from '../../services/adminProjectsService'

export default function AdminProjectCreatePage() {
  useDocumentMetadata({
    title: `New Draft Project | ${siteConfig.brand.name}`,
    description: 'Create a draft architectural project for Koushal Suthar & Associates.',
    robots: 'noindex, nofollow',
  })

  const navigate = useNavigate()
  const { runAllowedNavigation } = useUnsavedChanges()

  const handleCreate = async (formValues) => {
    const created = await createAdminDraftProject(formValues)
    runAllowedNavigation(() => {
      navigate(buildAdminProjectEditPath(created.id), {
        replace: true,
        state: { justCreated: true },
      })
    })
    return created
  }

  return (
    <AdminProjectForm
      mode="create"
      onSubmit={handleCreate}
      onNavigateAway={(target) => navigate(target || ADMIN_PROJECTS_PATH)}
    />
  )
}
