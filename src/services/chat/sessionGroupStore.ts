import { create } from 'zustand'
import { createId } from '../../utils/id.js'

export type ChatGroup = {
  id: string
  name: string
  createdAt: number
}

const KEY = 'chat-demo:session-groups'
const MAX_NAME_LENGTH = 40

const normalizeName = (name: string) => name.trim().slice(0, MAX_NAME_LENGTH)

const readGroups = (): ChatGroup[] => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    const seen = new Set<string>()
    return parsed.flatMap((item): ChatGroup[] => {
      if (typeof item !== 'object' || item === null) {
        return []
      }
      const value = item as Partial<ChatGroup>
      if (
        typeof value.id !== 'string' ||
        typeof value.name !== 'string' ||
        typeof value.createdAt !== 'number' ||
        !Number.isFinite(value.createdAt) ||
        seen.has(value.id)
      ) {
        return []
      }
      const name = normalizeName(value.name)
      if (!name) {
        return []
      }
      seen.add(value.id)
      return [{ id: value.id, name, createdAt: value.createdAt }]
    })
  } catch {
    return []
  }
}

const writeGroups = (groups: ChatGroup[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(groups))
  } catch {
    // 存储不可用时仍保留本次会话内的分组。
  }
}

type SessionGroupsState = {
  groups: ChatGroup[]
  createGroup: (name: string) => string | null
  renameGroup: (id: string, name: string) => void
  removeGroup: (id: string) => void
}

export const useSessionGroups = create<SessionGroupsState>((set, get) => ({
  groups: readGroups(),
  createGroup: (name) => {
    const value = normalizeName(name)
    if (!value) {
      return null
    }
    const group: ChatGroup = { id: createId(), name: value, createdAt: Date.now() }
    const groups = [...get().groups, group]
    set({ groups })
    writeGroups(groups)
    return group.id
  },
  renameGroup: (id, name) => {
    const value = normalizeName(name)
    if (!value) {
      return
    }
    const groups = get().groups.map((group) =>
      group.id === id ? { ...group, name: value } : group
    )
    set({ groups })
    writeGroups(groups)
  },
  removeGroup: (id) => {
    const groups = get().groups.filter((group) => group.id !== id)
    set({ groups })
    writeGroups(groups)
  },
}))
