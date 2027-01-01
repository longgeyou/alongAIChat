import { create } from 'zustand'
import { apiJson } from './backend.js'

export type AuthRole = 'admin' | 'member'
export type AuthUser = { id: string; name: string; role?: AuthRole }

type AuthState = {
  ready: boolean
  local: boolean
  role: AuthRole
  userId: string
  name: string
  hydrateAuth: (input: { local: boolean; role: AuthRole; userId: string; name: string }) => void
}

export const useAuth = create<AuthState>((set) => ({
  ready: false,
  local: false,
  role: 'member',
  userId: '',
  name: '',
  hydrateAuth: (input) =>
    set({
      ready: true,
      local: input.local,
      role: input.role,
      userId: input.userId,
      name: input.name,
    }),
}))

/** 是否为管理员身份（本机访问视为管理员，远程需 role === 'admin'）。 */
export const useIsAdmin = (): boolean =>
  useAuth((state) => state.local || state.role === 'admin')

export const loginWithPassword = async (username: string, password: string): Promise<AuthUser> => {
  const data = await apiJson<{ ok: boolean; user: AuthUser }>('POST', '/api/auth/login', {
    username,
    password,
  })
  return data.user
}

export const logoutSession = () => apiJson<{ ok: boolean }>('POST', '/api/auth/logout', {})
