import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { FONT_FAMILY_STACKS, useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { ensureApiKey } from '../components/settings/settingsDialogState.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { BrandMark } from '../components/base/BrandMark.js'
import { applyBrandThemeColor, useTheme } from './theme.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { useAppView } from './viewState.js'
import { useIsAdmin } from '../services/auth.js'
import { AdminDeepSeek } from '../components/admin/AdminDeepSeek.js'
import { AdminOllama } from '../components/admin/AdminOllama.js'
import { AdminUsers } from '../components/admin/AdminUsers.js'
import { AdminStats } from '../components/admin/AdminStats.js'
import { AdminBackend } from '../components/admin/AdminBackend.js'
import { AdminData } from '../components/admin/AdminData.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const brandText = useSettings((state) => state.brandText)
  const brandIcon = useSettings((state) => state.brandIcon)
  const theme = useTheme()
  const fontFamily = useSettings((state) => state.fontFamily)
  // 移动端侧边栏以独立抽屉管理开合状态
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const view = useAppView((state) => state.view)
  const isAdmin = useIsAdmin()
  const effectiveView = isAdmin ? view : 'chat'

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 选中的图标主体颜色决定界面主题色。
  useEffect(() => {
    applyBrandThemeColor(brandIcon, theme === 'dark')
  }, [brandIcon, theme])

  // 界面字体：默认跟随主题，其余选项覆盖全局字体变量。
  useEffect(() => {
    const stack = FONT_FAMILY_STACKS[fontFamily]
    if (stack) {
      document.body.style.setProperty('--dsw-font-family', stack)
    } else {
      document.body.style.removeProperty('--dsw-font-family')
    }
  }, [fontFamily])

  // 浏览器标签页与标题保持一致：文字用品牌标题，图标用品牌图标与主题色。
  useEffect(() => {
    document.title = brandText.trim() || t('appName')
    const source = document.querySelector<SVGSVGElement>('[data-brand-favicon] svg')
    const link =
      document.querySelector<HTMLLinkElement>('link[rel~="icon"]') ??
      document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon' }))
    if (!source) {
      return
    }
    const clone = source.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', '64')
    clone.setAttribute('height', '64')
    const computed = getComputedStyle(document.body)
    const resolvedColor = computed.getPropertyValue('--dsw-alias-brand-primary').trim() || '#4f6ef7'
    let markup = new XMLSerializer().serializeToString(clone)
    markup = markup.replace(
      /var\((--[^),]+)(?:,\s*([^)]+))?\)/g,
      (_match, name: string, fallback?: string) =>
        computed.getPropertyValue(name).trim() || fallback?.trim() || '#e8a05c'
    )
    markup = markup.replace(/currentColor/g, resolvedColor)
    link.type = 'image/svg+xml'
    link.href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`
  }, [brandText, brandIcon, theme, t])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  useEffect(() => {
    if (!isAdmin && useAppView.getState().view !== 'chat') {
      useAppView.getState().setView('chat')
    }
  }, [isAdmin])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
    // 仅在聊天页且使用 DeepSeek 时提示配置 API Key；管理页、本地模型或 DeepSeek 已禁用时不需要 Key
    const settings = useSettings.getState()
    if (
      useAppView.getState().view === 'chat' &&
      settings.provider !== 'ollama' &&
      !settings.deepseekDisabled
    ) {
      ensureApiKey()
    }
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {isMobile ? <MobileSider /> : <Sider collapsed={siderCollapsed} />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {effectiveView !== 'chat' ? (
              <>
                {siderCollapsed ? <CollapsedSider /> : null}
                {effectiveView === 'deepseek' ? (
                  <AdminDeepSeek siderCollapsed={siderCollapsed} />
                ) : effectiveView === 'ollama' ? (
                  <AdminOllama siderCollapsed={siderCollapsed} />
                ) : effectiveView === 'users' ? (
                  <AdminUsers siderCollapsed={siderCollapsed} />
                ) : effectiveView === 'stats' ? (
                  <AdminStats siderCollapsed={siderCollapsed} />
                ) : effectiveView === 'backend' ? (
                  <AdminBackend siderCollapsed={siderCollapsed} />
                ) : (
                  <AdminData siderCollapsed={siderCollapsed} />
                )}
              </>
            ) : (
              <>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome />
            )}
              </>
            )}
          </div>
        </main>
        <SearchPanel />
      </div>
      <SettingsDialog />
      <Toast />
      <span data-brand-favicon aria-hidden="true" style={{ display: 'none' }}>
        <BrandMark icon={brandIcon} size={64} />
      </span>
    </>
  )
}
