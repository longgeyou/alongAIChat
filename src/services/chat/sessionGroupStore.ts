import { create } from 'zustand'
import { createId } from '../../utils/id.js'

export type ChatGroup = {
  id: string
  name: string
  createdAt: number
  /** 父分组；null 表示顶层分组。最多 3 层。 */
  parentId: string | null
}

const KEY = 'chat-demo:session-groups'
const MAX_NAME_LENGTH = 40
export const MAX_GROUP_DEPTH = 3

const normalizeName = (name: string) => name.trim().slice(0, MAX_NAME_LENGTH)

/** 分组层级：顶层分组为 1，最多 MAX_GROUP_DEPTH 层。 */
export const getGroupDepth = (groups: ChatGroup[], id: string): number => {
  let depth = 0
  let current = groups.find((group) => group.id === id)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    depth += 1
    current = current.parentId
      ? groups.find((group) => group.id === current?.parentId)
      : undefined
  }
  return depth
}

/** 以 id 为根的分组子树高度（只有自己时为 1）。 */
export const getGroupSubtreeHeight = (groups: ChatGroup[], id: string): number => {
  const children = groups.filter((group) => group.parentId === id)
  if (children.length === 0) {
    return 1
  }
  return 1 + Math.max(...children.map((group) => getGroupSubtreeHeight(groups, group.id)))
}

export const isGroupDescendant = (groups: ChatGroup[], candidateId: string, ancestorId: string) => {
  let current = groups.find((group) => group.id === candidateId)
  const seen = new Set<string>()
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    if (current.parentId === ancestorId) {
      return true
    }
    current = current.parentId
      ? groups.find((group) => group.id === current?.parentId)
      : undefined
  }
  return false
}

const sanitizeGroups = (groups: ChatGroup[]): ChatGroup[] => {
  const ids = new Set(groups.map((group) => group.id))
  const byId = new Map(groups.map((group) => [group.id, { ...group }]))
  for (const group of byId.values()) {
    if (group.parentId && !ids.has(group.parentId)) {
      group.parentId = null
    }
  }
  for (const group of byId.values()) {
    let depth = 0
    let current: ChatGroup | undefined = group
    const seen = new Set<string>()
    while (current) {
      if (seen.has(current.id)) {
        group.parentId = null
        break
      }
      seen.add(current.id)
      depth += 1
      if (depth > MAX_GROUP_DEPTH) {
        group.parentId = null
        break
      }
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
  }
  return groups.map((group) => byId.get(group.id) ?? { ...group, parentId: null })
}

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
    const groups = parsed.flatMap((item): ChatGroup[] => {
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
      return [
        {
          id: value.id,
          name,
          createdAt: value.createdAt,
          parentId: typeof value.parentId === 'string' ? value.parentId : null,
        },
      ]
    })
    return sanitizeGroups(groups)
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
  createGroup: (name: string, parentId?: string | null) => string | null
  renameGroup: (id: string, name: string) => void
  setGroupParent: (id: string, parentId: string | null) => boolean
  removeGroup: (id: string) => void
}

export const useSessionGroups = create<SessionGroupsState>((set, get) => ({
  groups: readGroups(),
  createGroup: (name, parentId = null) => {
    const value = normalizeName(name)
    if (!value) {
      return null
    }
    const current = get().groups
    const parent = parentId ? current.find((group) => group.id === parentId) : undefined
    if (parentId && !parent) {
      return null
    }
    if (parent && getGroupDepth(current, parent.id) >= MAX_GROUP_DEPTH) {
      return null
    }
    const group: ChatGroup = {
      id: createId(),
      name: value,
      createdAt: Date.now(),
      parentId: parent ? parent.id : null,
    }
    const groups = [...current, group]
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
  setGroupParent: (id, parentId) => {
    const groups = get().groups
    const group = groups.find((item) => item.id === id)
    if (!group) {
      return false
    }
    if (group.parentId === parentId) {
      return true
    }
    if (parentId) {
      if (
        parentId === id ||
        !groups.some((item) => item.id === parentId) ||
        isGroupDescendant(groups, parentId, id)
      ) {
        return false
      }
      const parentDepth = getGroupDepth(groups, parentId)
      const height = getGroupSubtreeHeight(groups, id)
      if (parentDepth + height > MAX_GROUP_DEPTH) {
        return false
      }
    }
    const next = groups.map((item) => (item.id === id ? { ...item, parentId } : item))
    set({ groups: next })
    writeGroups(next)
    return true
  },
  removeGroup: (id) => {
    const current = get().groups
    const target = current.find((group) => group.id === id)
    if (!target) {
      return
    }
    const remaining = current.filter((group) => group.id !== id)
    // 子分组提升到被删除分组的上一级，不随父分组一起删除。
    const groups = remaining.map((group) =>
      group.parentId === id ? { ...group, parentId: target.parentId } : group
    )
    set({ groups })
    writeGroups(groups)
  },
}))
