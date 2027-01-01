import { create } from 'zustand'
import { apiFetch, apiJson } from './backend.js'

export type UserSummary = {
  id: string
  name: string
  role?: 'admin' | 'member'
  hasPassword?: boolean
  createdAt: number
  updatedAt?: number
  sessionCount?: number
  groupCount?: number
  active?: boolean
}

type UsersState = {
  users: UserSummary[]
  activeUserId: string | null
  hydrateUsers: (users: UserSummary[], activeUserId: string | null) => void
  setUsers: (users: UserSummary[]) => void
}

export const useUsers = create<UsersState>((set) => ({
  users: [],
  activeUserId: null,
  hydrateUsers: (users, activeUserId) => set({ users, activeUserId }),
  setUsers: (users) => set({ users }),
}))

export const refreshUsers = async (): Promise<UserSummary[]> => {
  const data = await apiFetch<{ users: UserSummary[]; activeUserId: string }>('/api/users')
  useUsers.getState().setUsers(data.users)
  useUsers.setState({ activeUserId: data.activeUserId })
  return data.users
}

export const createUser = (name: string, password?: string) =>
  apiJson<UserSummary>('POST', '/api/users', { name, ...(password ? { password } : {}) })

export const renameUser = (id: string, name: string) =>
  apiJson<UserSummary>('PATCH', `/api/users/${encodeURIComponent(id)}`, { name })

export const deleteUser = (id: string) =>
  apiJson<{ ok: boolean }>('DELETE', `/api/users/${encodeURIComponent(id)}`)

/** 切换用户空间后整页重新加载，保证会话、分组、附件和页面内缓存全部按新用户重建。 */
export const activateUser = async (id: string): Promise<void> => {
  await apiJson('POST', `/api/users/${encodeURIComponent(id)}/activate`)
  window.location.reload()
}

/** 设置或重置用户的登录密码（用于局域网登录）。 */
export const setUserPassword = (id: string, password: string) =>
  apiJson<{ ok: boolean }>('POST', `/api/users/${encodeURIComponent(id)}/password`, { password })
