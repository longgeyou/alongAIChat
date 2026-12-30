import { create } from 'zustand'

export type SidebarViewMode = 'tree' | 'flat'
export type SidebarSortMode = 'manual' | 'recent'
export type SidebarFilter = 'hideArchived' | 'all' | 'archivedOnly'

type SidebarLayoutState = {
  /** 每个容器（分组 id / root）内，分组和会话混排的键顺序。 */
  order: Record<string, string[]>
  viewMode: SidebarViewMode
  sortMode: SidebarSortMode
  filter: SidebarFilter
  placeKey: (key: string, parentId: string | null, keys: string[]) => void
  setViewMode: (viewMode: SidebarViewMode) => void
  setSortMode: (sortMode: SidebarSortMode) => void
  setFilter: (filter: SidebarFilter) => void
}

const KEY = 'chat-demo:sidebar-layout'

export const groupItemKey = (id: string) => `g:${id}`
export const sessionItemKey = (id: string) => `s:${id}`
export const containerKey = (parentId: string | null) => parentId ?? 'root'

const VIEW_MODES: readonly SidebarViewMode[] = ['tree', 'flat']
const SORT_MODES: readonly SidebarSortMode[] = ['manual', 'recent']
const FILTERS: readonly SidebarFilter[] = ['hideArchived', 'all', 'archivedOnly']

const readLayout = () => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (typeof parsed !== 'object' || parsed === null) {
      return { order: {}, viewMode: 'tree' as SidebarViewMode, sortMode: 'manual' as SidebarSortMode, filter: 'hideArchived' as SidebarFilter }
    }
    const data = parsed as Partial<{
      order: unknown
      viewMode: unknown
      sortMode: unknown
      filter: unknown
    }>
    const order: Record<string, string[]> = {}
    if (typeof data.order === 'object' && data.order !== null) {
      for (const [container, value] of Object.entries(data.order)) {
        if (Array.isArray(value)) {
          order[container] = value.filter((item): item is string => typeof item === 'string')
        }
      }
    }
    return {
      order,
      viewMode: VIEW_MODES.includes(data.viewMode as SidebarViewMode)
        ? (data.viewMode as SidebarViewMode)
        : 'tree',
      sortMode: SORT_MODES.includes(data.sortMode as SidebarSortMode)
        ? (data.sortMode as SidebarSortMode)
        : 'manual',
      filter: FILTERS.includes(data.filter as SidebarFilter)
        ? (data.filter as SidebarFilter)
        : 'hideArchived',
    }
  } catch {
    return { order: {}, viewMode: 'tree' as SidebarViewMode, sortMode: 'manual' as SidebarSortMode, filter: 'hideArchived' as SidebarFilter }
  }
}

const initial = readLayout()

const writeLayout = (state: Pick<SidebarLayoutState, 'order' | 'viewMode' | 'sortMode' | 'filter'>) => {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        order: state.order,
        viewMode: state.viewMode,
        sortMode: state.sortMode,
        filter: state.filter,
      })
    )
  } catch {
    // 存储不可用时只在本次会话内生效。
  }
}

export const useSidebarLayout = create<SidebarLayoutState>((set, get) => ({
  order: initial.order,
  viewMode: initial.viewMode,
  sortMode: initial.sortMode,
  filter: initial.filter,
  placeKey: (key, parentId, keys) => {
    const target = containerKey(parentId)
    const order = { ...get().order }
    for (const [container, list] of Object.entries(order)) {
      if (container !== target && list.includes(key)) {
        order[container] = list.filter((item) => item !== key)
      }
    }
    order[target] = keys
    set({ order })
    writeLayout({ ...get(), order })
  },
  setViewMode: (viewMode) => {
    if (!VIEW_MODES.includes(viewMode)) {
      return
    }
    set({ viewMode })
    writeLayout({ ...get(), viewMode })
  },
  setSortMode: (sortMode) => {
    if (!SORT_MODES.includes(sortMode)) {
      return
    }
    set({ sortMode })
    writeLayout({ ...get(), sortMode })
  },
  setFilter: (filter) => {
    if (!FILTERS.includes(filter)) {
      return
    }
    set({ filter })
    writeLayout({ ...get(), filter })
  },
}))
