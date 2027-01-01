import { create } from 'zustand'

/** 主区域当前显示的页面：聊天或四个管理页 */
export type AppView = 'chat' | 'deepseek' | 'ollama' | 'users' | 'stats' | 'backend' | 'data'

type AppViewState = {
  view: AppView
  setView: (view: AppView) => void
}

const VIEWS: readonly AppView[] = ['chat', 'deepseek', 'ollama', 'users', 'stats', 'backend', 'data']

const initialView = (): AppView => {
  if (typeof location === 'undefined') {
    return 'chat'
  }
  const requested = new URLSearchParams(location.search).get('view')
  return VIEWS.includes(requested as AppView) ? (requested as AppView) : 'chat'
}

export const useAppView = create<AppViewState>((set) => ({
  view: initialView(),
  setView: (view) => {
    set({ view })
    if (typeof history !== 'undefined' && typeof location !== 'undefined') {
      const url = new URL(location.href)
      if (view === 'chat') {
        url.searchParams.delete('view')
      } else {
        url.searchParams.set('view', view)
      }
      history.replaceState(null, '', url.toString())
    }
  },
}))

export const showChat = () => useAppView.getState().setView('chat')
