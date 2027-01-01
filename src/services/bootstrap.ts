import { BackendError, apiFetch, apiJson } from './backend.js'
import { useAuth } from './auth.js'
import { hydrateBilling } from './billing.js'
import { hydrateGroups } from './chat/sessionGroupStore.js'
import { hydrateSidebarLayout } from './chat/sidebarLayout.js'
import { migrateLegacyData } from './migration.js'
import { hydrateSettings } from './settings.js'
import { useUsers, type UserSummary } from './users.js'

type BootstrapResponse = {
  version: string
  auth?: { local: boolean; role: 'admin' | 'member'; userId: string; name: string }
  activeUserId: string
  activeUser: UserSummary | null
  users: UserSummary[]
  settings: Record<string, unknown>
  billing: Record<string, unknown>
  groups: unknown[]
  sidebar: unknown
  deepseek: { configured: boolean; keyMasked: string; baseUrl: string; disabled?: boolean }
  ollama: { baseUrl: string; keepAlive: string; disabled?: boolean; fileToolEnabled?: boolean; webSearchEnabled?: boolean; webSearchLimit?: number }
  needsMigration: boolean
}

const hydrate = (data: BootstrapResponse) => {
  hydrateSettings(data.settings, data.deepseek, data.ollama)
  hydrateBilling(data.billing)
  hydrateGroups(data.groups)
  hydrateSidebarLayout(data.sidebar)
  useUsers.getState().hydrateUsers(data.users, data.activeUserId)
  useAuth.getState().hydrateAuth(
    data.auth ?? {
      local: true,
      role: 'admin',
      userId: data.activeUserId,
      name: data.activeUser?.name ?? 'admin',
    }
  )
}

export const bootstrapApp = async (): Promise<'ok' | 'login' | 'error'> => {
  let data: BootstrapResponse
  try {
    data = await apiFetch<BootstrapResponse>('/api/bootstrap')
  } catch (error) {
    if (error instanceof BackendError && error.status === 401) {
      return 'login'
    }
    // eslint-disable-next-line no-console
    console.error('[bootstrap] backend unavailable', error)
    return 'error'
  }
  if (data.needsMigration) {
    try {
      await migrateLegacyData()
      await apiJson('POST', '/api/migrate/complete')
      data = await apiFetch<BootstrapResponse>('/api/bootstrap')
    } catch (error) {
      // 迁移失败保留浏览器旧数据，本次先使用后端现有数据
      // eslint-disable-next-line no-console
      console.error('[bootstrap] legacy migration failed', error)
    }
  }
  hydrate(data)
  return 'ok'
}
