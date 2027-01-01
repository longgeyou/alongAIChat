import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { showChat } from '../../app/viewState.js'
import { errorText } from '../../services/backend.js'
import { newChat } from '../../services/chat/store.js'
import {
  fetchOllamaOverview,
  launchOllamaService,
  saveOllamaConfig,
  saveOllamaModelSettings,
  shutdownOllamaService,
  startOllamaModel,
  unloadOllamaModel,
  type OllamaModelSettings,
  type OllamaOverview,
} from '../../services/ollama.js'
import {
  setOllamaDisabled,
  setOllamaFileToolEnabled,
  setOllamaModel,
  setOllamaWebSearchEnabled,
  setProvider,
} from '../../services/settings.js'
import {
  readOllamaModelView,
  readOllamaRecentModels,
  recordOllamaModelUse,
  saveOllamaModelView,
  type OllamaModelView,
} from '../../services/ollamaRecent.js'
import { Button } from '../base/Button.js'
import {
  IconBubbleOutline16,
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChipOutline16,
  IconCpuOutline16,
  IconCubeOutline16,
  IconDatabaseOutline16,
  IconEjectOutline16,
  IconListOutline16,
  IconPaperclipOutline16,
  IconPlayMediaOutline16,
  IconPulseOutline16,
  IconRefreshOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  IconStopFill16,
} from '../base/icons.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { StateCard, PageHeader, SectionHead, StatCard, formatBytes, formatRelative } from './AdminCommon.js'
import { useLocale } from './useLocale.js'
import styles from './Admin.module.css'

const AUTO_REFRESH_MS = 5000
const PERMANENT_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000
const CONTEXT_MIN = 1024
const CONTEXT_MAX = 262144
const CONTEXT_PATTERN = /^(\d+(?:\.\d+)?)(k?)$/
const KEEP_ALIVE_PATTERN =
  /^(\d+(?:\.\d+)?)(秒钟|秒|分钟|分|小时|时|天|hours|hour|hrs|hr|mins|min|secs|sec|days|day|h|m|s|d)?$/
const KEEP_ALIVE_UNITS: Record<string, number> = {
  s: 1,
  sec: 1,
  secs: 1,
  秒: 1,
  秒钟: 1,
  m: 60,
  min: 60,
  mins: 60,
  分: 60,
  分钟: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  小时: 3600,
  时: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
  天: 86400,
}
const FOREVER_WORDS = new Set(['永久', '永远', '永久保持', 'forever', '-1'])

const DEFAULT_SETTINGS: OllamaModelSettings = { numCtx: 4096, keepAlive: 3600 }
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434'

type SettingsTarget = { name: string; running: boolean }

const parseContextInput = (raw: string): number | null => {
  const text = raw.trim().toLowerCase().replace(/\s+/g, '')
  const match = CONTEXT_PATTERN.exec(text)
  if (!match) {
    return null
  }
  const tokens = Math.round(Number(match[1]) * (match[2] === 'k' ? 1024 : 1))
  return tokens >= CONTEXT_MIN && tokens <= CONTEXT_MAX ? tokens : null
}

const parseKeepAliveInput = (raw: string): number | null => {
  const text = raw.trim().toLowerCase().replace(/\s+/g, '')
  if (!text) {
    return null
  }
  if (FOREVER_WORDS.has(text)) {
    return -1
  }
  const match = KEEP_ALIVE_PATTERN.exec(text)
  if (!match) {
    return null
  }
  const unit = KEEP_ALIVE_UNITS[match[2] ?? 'm']
  if (!unit) {
    return null
  }
  const seconds = Math.round(Number(match[1]) * unit)
  return seconds >= 1 ? seconds : null
}

const formatContext = (tokens: number) => (tokens % 1024 === 0 ? `${tokens / 1024}k` : String(tokens))

const isPermanentExpiry = (expiresAt: string | null): boolean => {
  if (!expiresAt) {
    return true
  }
  const time = Date.parse(expiresAt)
  if (!Number.isFinite(time)) {
    return true
  }
  return time - Date.now() > PERMANENT_THRESHOLD_MS
}

const EMPTY_RUNNING: OllamaOverview['running'] = []
const EMPTY_MODELS: OllamaOverview['models'] = []

/** Ollama 本地：服务状态、已安装模型、运行中模型与驻留控制 */
export const AdminOllama = ({ siderCollapsed = false }: { siderCollapsed?: boolean }) => {
  const t = useTranslate()
  const locale = useLocale()
  const [overview, setOverview] = useState<OllamaOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [now, setNow] = useState(() => Date.now())
  const [busyModel, setBusyModel] = useState<string | null>(null)
  const [startingModel, setStartingModel] = useState<string | null>(null)
  const [launching, setLaunching] = useState(false)
  const [shuttingDown, setShuttingDown] = useState(false)
  const [togglingDisabled, setTogglingDisabled] = useState(false)
  const [togglingTool, setTogglingTool] = useState(false)
  const [togglingSearch, setTogglingSearch] = useState(false)
  const disabled = overview?.disabled === true
  const fileToolEnabled = overview?.fileToolEnabled !== false
  const webSearchEnabled = overview?.webSearchEnabled === true
  const webSearchLimit = overview?.webSearchLimit ?? 6
  const [query, setQuery] = useState('')
  const [viewMode, setViewMode] = useState<OllamaModelView>(() => readOllamaModelView())
  const [recentModels, setRecentModels] = useState<string[]>(() => readOllamaRecentModels())
  const [viewOpen, setViewOpen] = useState(false)
  const [limitOpen, setLimitOpen] = useState(false)
  const [limitUnlimited, setLimitUnlimited] = useState(false)
  const [limitInput, setLimitInput] = useState('6')
  const [limitError, setLimitError] = useState<string | null>(null)
  const [savingLimit, setSavingLimit] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const [baseUrl, setBaseUrl] = useState(DEFAULT_OLLAMA_URL)
  const [configUrl, setConfigUrl] = useState(DEFAULT_OLLAMA_URL)
  const [savingConfig, setSavingConfig] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null)
  const [formContext, setFormContext] = useState('')
  const [formKeepAlive, setFormKeepAlive] = useState('')
  const [contextInvalid, setContextInvalid] = useState(false)
  const [keepAliveInvalid, setKeepAliveInvalid] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [savingSettings, setSavingSettings] = useState(false)
  const inFlightRef = useRef(false)
  const savedSettingsRef = useRef<OllamaModelSettings | null>(null)
  const saveSeqRef = useRef(0)
  const saveChainRef = useRef<Promise<void>>(Promise.resolve())
  const {
    anchorRef: settingsAnchorRef,
    floatingRef: settingsFloatingRef,
    position: settingsPosition,
  } = useAnchoredPosition<HTMLElement, HTMLDivElement>(settingsTarget !== null, {
    side: 'bottom',
    align: 'end',
    offset: 8,
    measureKey: settingsTarget ? `${settingsTarget.name}:${String(settingsTarget.running)}` : null,
  })
  useDismiss(settingsTarget !== null, [settingsAnchorRef, settingsFloatingRef], () => {
    if (savingSettings) {
      return
    }
    setSettingsTarget(null)
    setFormError(null)
  })
  const {
    anchorRef: configAnchorRef,
    floatingRef: configFloatingRef,
    position: configPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(configOpen, {
    side: 'bottom',
    align: 'start',
    offset: 8,
    measureKey: configError,
  })
  useDismiss(configOpen, [configAnchorRef, configFloatingRef], () => {
    if (savingConfig) {
      return
    }
    setConfigOpen(false)
  })
  const {
    anchorRef: viewAnchorRef,
    floatingRef: viewFloatingRef,
    position: viewPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(viewOpen, {
    side: 'bottom',
    align: 'end',
    offset: 8,
  })
  useDismiss(viewOpen, [viewAnchorRef, viewFloatingRef], () => setViewOpen(false))
  const {
    anchorRef: limitAnchorRef,
    floatingRef: limitFloatingRef,
    position: limitPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(limitOpen, {
    side: 'bottom',
    align: 'end',
    offset: 8,
    measureKey: limitError,
  })
  useDismiss(limitOpen, [limitAnchorRef, limitFloatingRef], () => {
    if (savingLimit) {
      return
    }
    setLimitOpen(false)
  })

  const refresh = useCallback(async (silent = false) => {
    if (inFlightRef.current) {
      return
    }
    inFlightRef.current = true
    if (!silent) {
      setRefreshing(true)
    }
    try {
      const data = await fetchOllamaOverview()
      setOverview(data)
      setBaseUrl(data.baseUrl)
      setLoadError(null)
      setNow(Date.now())
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      inFlightRef.current = false
      setLoading(false)
      if (!silent) {
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!autoRefresh || disabled) {
      return
    }
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void refresh(true)
      }
    }, AUTO_REFRESH_MS)
    const onVisible = () => {
      if (!document.hidden) {
        void refresh(true)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [autoRefresh, disabled, refresh])

  const running = overview?.running ?? EMPTY_RUNNING
  const hasTimedRunning = running.some((model) => !isPermanentExpiry(model.expiresAt))
  useEffect(() => {
    if (!hasTimedRunning) {
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasTimedRunning])

  useEffect(() => {
    if (viewMode === 'recent') {
      setRecentModels(readOllamaRecentModels())
    }
  }, [viewMode])

  const models = overview?.models ?? EMPTY_MODELS
  const modelByName = useMemo(() => new Map(models.map((model) => [model.name, model])), [models])
  const filteredModels = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const list = keyword
      ? models.filter((model) => model.name.toLowerCase().includes(keyword))
      : models
    if (viewMode !== 'recent') {
      return list
    }
    const order = new Map(recentModels.map((name, index) => [name, index]))
    return [...list].sort(
      (a, b) =>
        (order.get(a.name) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.name) ?? Number.MAX_SAFE_INTEGER) || 0
    )
  }, [models, query, viewMode, recentModels])

  const runningCount = running.length
  const vramTotal = running.reduce((sum, model) => sum + (model.sizeVram || 0), 0)
  const diskTotal = overview?.totalSize ?? models.reduce((sum, model) => sum + model.size, 0)

  const keepAliveInput = (seconds: number) => {
    if (seconds < 0) {
      return t('ollamaKeepAliveForeverInput')
    }
    if (seconds % 3600 === 0) {
      return `${seconds / 3600}h`
    }
    if (seconds % 60 === 0) {
      return `${seconds / 60}m`
    }
    return `${seconds}s`
  }

  const keepAliveLabel = (seconds: number) => {
    if (seconds < 0) {
      return t('ollamaPermanentValue')
    }
    if (seconds % 3600 === 0) {
      return t('ollamaDurationHours', { n: seconds / 3600 })
    }
    if (seconds % 60 === 0) {
      return t('ollamaDurationMinutes', { n: seconds / 60 })
    }
    return t('ollamaDurationSeconds', { n: seconds })
  }

  const remainingLabel = (expiresAt: string | null) => {
    if (isPermanentExpiry(expiresAt)) {
      return t('ollamaPermanentValue')
    }
    const time = Date.parse(expiresAt as string)
    const diff = time - now
    if (diff <= 0) {
      return t('ollamaExpiringSoon')
    }
    const totalMinutes = Math.max(1, Math.ceil(diff / 60000))
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    if (hours > 0) {
      return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
    }
    return `${totalMinutes}m`
  }

  const useForChat = (name: string) => {
    setOllamaModel(name)
    recordOllamaModelUse(name)
    setRecentModels(readOllamaRecentModels())
    setProvider('ollama')
    newChat()
    showChat()
  }

  const applyLocalSettings = (name: string, settings: OllamaModelSettings) => {
    setOverview((previous) =>
      previous
        ? {
            ...previous,
            models: previous.models.map((model) =>
              model.name === name ? { ...model, settings } : model
            ),
            running: previous.running.map((model) =>
              model.name === name ? { ...model, settings } : model
            ),
          }
        : previous
    )
  }

  const openSettings = (name: string, fromRunning: boolean, anchor: HTMLElement | null) => {
    const target = modelByName.get(name) ?? running.find((model) => model.name === name)
    const settings = target?.settings ?? overview?.defaults ?? DEFAULT_SETTINGS
    settingsAnchorRef.current = anchor
    savedSettingsRef.current = { ...settings }
    saveSeqRef.current += 1
    setFormContext(formatContext(settings.numCtx))
    setFormKeepAlive(keepAliveInput(settings.keepAlive))
    setContextInvalid(false)
    setKeepAliveInvalid(false)
    setFormError(null)
    setSettingsTarget({ name, running: fromRunning })
  }

  /** 已安装模型：输入合法即保存设定（不重载正在运行的模型） */
  const persistInstalled = (target: SettingsTarget, contextText: string, keepAliveText: string) => {
    const numCtx = parseContextInput(contextText)
    const keepAlive = parseKeepAliveInput(keepAliveText)
    if (numCtx === null || keepAlive === null) {
      return
    }
    const saved = savedSettingsRef.current
    if (saved && saved.numCtx === numCtx && saved.keepAlive === keepAlive) {
      return
    }
    savedSettingsRef.current = { numCtx, keepAlive }
    applyLocalSettings(target.name, { numCtx, keepAlive })
    const seq = ++saveSeqRef.current
    saveChainRef.current = saveChainRef.current.then(async () => {
      try {
        await saveOllamaModelSettings(target.name, contextText.trim(), keepAliveText.trim(), false)
      } catch (error) {
        if (seq === saveSeqRef.current) {
          savedSettingsRef.current = null
          setFormError(errorText(error))
          void refresh(true)
        }
      }
    })
  }

  const changeContext = (value: string) => {
    setFormContext(value)
    setContextInvalid(parseContextInput(value) === null)
    setFormError(null)
    if (settingsTarget && !settingsTarget.running) {
      persistInstalled(settingsTarget, value, formKeepAlive)
    }
  }

  const changeKeepAlive = (value: string) => {
    setFormKeepAlive(value)
    setKeepAliveInvalid(parseKeepAliveInput(value) === null)
    setFormError(null)
    if (settingsTarget && !settingsTarget.running) {
      persistInstalled(settingsTarget, formContext, value)
    }
  }

  const resetDefaults = () => {
    const defaults = overview?.defaults ?? DEFAULT_SETTINGS
    const contextText = formatContext(defaults.numCtx)
    const keepAliveText = keepAliveInput(defaults.keepAlive)
    setFormContext(contextText)
    setFormKeepAlive(keepAliveText)
    setContextInvalid(false)
    setKeepAliveInvalid(false)
    setFormError(null)
    if (settingsTarget && !settingsTarget.running) {
      savedSettingsRef.current = null
      persistInstalled(settingsTarget, contextText, keepAliveText)
    }
  }

  /** 运行中模型：只有点击「重启」才保存设定并让 Ollama 重载生效 */
  const restartModel = async () => {
    const target = settingsTarget
    if (!target || savingSettings) {
      return
    }
    const contextOk = parseContextInput(formContext) !== null
    const keepAliveOk = parseKeepAliveInput(formKeepAlive) !== null
    setContextInvalid(!contextOk)
    setKeepAliveInvalid(!keepAliveOk)
    if (!contextOk) {
      setFormError(t('ollamaContextInvalid'))
      return
    }
    if (!keepAliveOk) {
      setFormError(t('ollamaKeepAliveInvalid'))
      return
    }
    setSavingSettings(true)
    setFormError(null)
    try {
      await saveOllamaModelSettings(target.name, formContext.trim(), formKeepAlive.trim(), true)
      setSettingsTarget(null)
      await refresh()
    } catch (error) {
      setFormError(errorText(error))
    } finally {
      setSavingSettings(false)
    }
  }

  const startModel = async (name: string) => {
    if (startingModel) {
      return
    }
    setStartingModel(name)
    try {
      await startOllamaModel(name)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setStartingModel(null)
      void refresh()
    }
  }

  const launch = async () => {
    if (launching) {
      return
    }
    setLaunching(true)
    setLoadError(null)
    try {
      await launchOllamaService()
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setLaunching(false)
      void refresh()
    }
  }

  const shutdown = async () => {
    if (shuttingDown) {
      return
    }
    setShuttingDown(true)
    setLoadError(null)
    try {
      await shutdownOllamaService()
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setShuttingDown(false)
      void refresh()
    }
  }

  const toggleFileTool = async () => {
    if (togglingTool) {
      return
    }
    const next = !fileToolEnabled
    setTogglingTool(true)
    setLoadError(null)
    try {
      await saveOllamaConfig({ fileToolEnabled: next })
      setOllamaFileToolEnabled(next)
      setOverview((previous) =>
        previous ? { ...previous, fileToolEnabled: next } : previous
      )
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setTogglingTool(false)
    }
  }

  const toggleWebSearch = async () => {
    if (togglingSearch) {
      return
    }
    const next = !webSearchEnabled
    setTogglingSearch(true)
    setLoadError(null)
    try {
      await saveOllamaConfig({ webSearchEnabled: next })
      setOllamaWebSearchEnabled(next)
      setOverview((previous) =>
        previous ? { ...previous, webSearchEnabled: next } : previous
      )
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setTogglingSearch(false)
    }
  }

  const openLimitSettings = (anchor: HTMLButtonElement | null) => {
    limitAnchorRef.current = anchor
    setLimitUnlimited(webSearchLimit === 0)
    setLimitInput(String(webSearchLimit > 0 ? webSearchLimit : 6))
    setLimitError(null)
    setLimitOpen(true)
  }

  const saveLimit = async () => {
    if (savingLimit) {
      return
    }
    let value = 0
    if (!limitUnlimited) {
      const parsed = Number(limitInput.trim())
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        setLimitError(t('ollamaWebSearchLimitInvalid'))
        return
      }
      value = parsed
    }
    setSavingLimit(true)
    setLimitError(null)
    try {
      await saveOllamaConfig({ webSearchLimit: value })
      setLimitOpen(false)
      await refresh()
    } catch (error) {
      setLimitError(errorText(error))
    } finally {
      setSavingLimit(false)
    }
  }

  const changeView = (next: OllamaModelView) => {
    setViewMode(next)
    saveOllamaModelView(next)
    setViewOpen(false)
    if (next === 'recent') {
      setRecentModels(readOllamaRecentModels())
    }
  }

  const toggleDisabled = async () => {
    if (togglingDisabled) {
      return
    }
    setTogglingDisabled(true)
    setLoadError(null)
    try {
      await saveOllamaConfig({ disabled: !disabled })
      setOllamaDisabled(!disabled)
      await refresh()
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setTogglingDisabled(false)
    }
  }

  const unload = async (name: string) => {
    if (busyModel) {
      return
    }
    setBusyModel(name)
    try {
      await unloadOllamaModel(name)
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setBusyModel(null)
      void refresh()
    }
  }

  const openConfig = (anchor: HTMLButtonElement | null) => {
    configAnchorRef.current = anchor
    setConfigUrl(baseUrl)
    setConfigError(null)
    setConfigOpen(true)
  }

  const saveConfig = async () => {
    if (savingConfig) {
      return
    }
    const value = configUrl.trim()
    if (!/^https?:\/\//i.test(value)) {
      setConfigError(t('ollamaBaseUrlInvalid'))
      return
    }
    setSavingConfig(true)
    setConfigError(null)
    try {
      await saveOllamaConfig({ baseUrl: value })
      setConfigOpen(false)
      await refresh()
    } catch (error) {
      setConfigError(errorText(error))
    } finally {
      setSavingConfig(false)
    }
  }

  const online = overview?.online === true

  return (
    <div className={siderCollapsed ? `${styles.page} ${styles.pageCollapsed}` : styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow={t('adminOllamaEyebrow')}
          icon={<IconCpuOutline16 />}
          title={t('navOllama')}
          subtitle={t('adminOllamaSubtitle')}
          actions={
            <>
              <span className={`${styles.pill} ${online ? styles.pillOnline : overview ? styles.pillOffline : ''}`}>
                <span className={styles.dot} />
                {online
                  ? `${t('ollamaServiceOnline')} · ${overview?.baseUrl ?? ''}`
                  : disabled
                    ? t('ollamaDisabledStatus')
                    : overview
                      ? t('ollamaServiceOffline')
                      : t('ollamaChecking')}
              </span>
              <button
                type="button"
                className={styles.btn}
                disabled={refreshing || disabled}
                onClick={() => void refresh()}
              >
                {refreshing ? <Spinner /> : <IconRefreshOutline16 />}
                {t('ollamaRefresh')}
              </button>
            </>
          }
        />

        <div className={styles.toolbar}>
          <div className={styles.toolbarGroup}>
            <button
              type="button"
              className={`${styles.btn} ${online ? '' : styles.btnSoft}`}
              disabled={disabled || launching || shuttingDown}
              title={online ? t('ollamaShutdownHint') : t('ollamaLaunchHint')}
              onClick={() => {
                if (online) {
                  void shutdown()
                } else {
                  void launch()
                }
              }}
            >
              {launching || shuttingDown ? (
                <Spinner />
              ) : online ? (
                <IconStopFill16 />
              ) : (
                <IconPlayMediaOutline16 />
              )}
              {launching
                ? t('ollamaLaunching')
                : shuttingDown
                  ? t('ollamaShuttingDown')
                  : online
                    ? t('ollamaShutdown')
                    : t('ollamaLaunch')}
            </button>
            <button
              type="button"
              className={styles.btn}
              disabled={disabled}
              onClick={(event) => openConfig(event.currentTarget)}
            >
              <IconSettingsOutline16 />
              {t('ollamaConnectionSettings')}
            </button>
            <button
              type="button"
              className={`${styles.btn} ${disabled ? styles.btnSoft : ''}`}
              disabled={togglingDisabled}
              onClick={() => void toggleDisabled()}
            >
              {togglingDisabled ? <Spinner /> : null}
              {disabled ? t('ollamaEnable') : t('ollamaDisable')}
            </button>
          </div>
          <button
            type="button"
            className={`${styles.btn} ${autoRefresh ? styles.btnSoft : ''}`}
            aria-pressed={autoRefresh}
            disabled={disabled}
            title={t('ollamaAutoRefreshHint')}
            onClick={() => setAutoRefresh((value) => !value)}
          >
            <span className={`${styles.autoDot} ${autoRefresh ? styles.autoDotOn : ''}`} />
            {t('ollamaAutoRefresh')}
          </button>
        </div>

        {loading && !overview ? (
          <StateCard icon={<IconCpuOutline16 />} title={t('localModelsLoading')} />
        ) : disabled ? (
          <StateCard
            icon={<IconCpuOutline16 />}
            title={t('ollamaDisabledTitle')}
            text={t('ollamaDisabledDescription')}
          />
        ) : !online ? (
          <StateCard
            icon={<IconCpuOutline16 />}
            title={loadError ? errorText(loadError) : t('ollamaOfflineTitle')}
            text={t('ollamaOfflineDescription', { url: overview?.baseUrl ?? baseUrl })}
            actions={
              <>
                <Button variant="primary" size="s" onClick={() => void refresh()}>
                  {t('retry')}
                </Button>
                <Button
                  variant="outlined"
                  size="s"
                  onClick={(event) => openConfig(event.currentTarget)}
                >
                  {t('ollamaConnectionSettings')}
                </Button>
              </>
            }
          />
        ) : (
          <>
            <div className={`${styles.statGrid} ${styles.cols4}`}>
              <StatCard
                tone="brand"
                icon={<IconCubeOutline16 />}
                label={t('ollamaStatInstalled')}
                value={models.length}
                unit={t('ollamaUnitCount')}
                caption={t('ollamaCaptionInstalled', { count: runningCount })}
              />
              <StatCard
                tone="green"
                icon={<IconPulseOutline16 />}
                label={t('ollamaStatRunning')}
                value={runningCount}
                unit={t('ollamaUnitCount')}
                caption={t('ollamaCaptionRunning')}
              />
              <StatCard
                tone="violet"
                icon={<IconChipOutline16 />}
                label={t('ollamaStatVram')}
                value={formatBytes(vramTotal).replace(/\s[A-Z]+$/, '')}
                unit={formatBytes(vramTotal).split(' ')[1] ?? 'GB'}
                caption={t('ollamaCaptionVram')}
              />
              <StatCard
                tone="amber"
                icon={<IconDatabaseOutline16 />}
                label={t('ollamaStatDisk')}
                value={formatBytes(diskTotal).replace(/\s[A-Z]+$/, '')}
                unit={formatBytes(diskTotal).split(' ')[1] ?? 'GB'}
                caption={t('ollamaCaptionDisk')}
              />
            </div>

            <div className={styles.toolCard}>
              <span className={styles.toolIcon}>
                <IconPaperclipOutline16 />
              </span>
              <div className={styles.toolMain}>
                <div className={styles.toolTitle}>{t('ollamaFileToolTitle')}</div>
                <div className={styles.toolDesc}>{t('ollamaFileToolDescription')}</div>
              </div>
              <button
                type="button"
                aria-pressed={fileToolEnabled}
                aria-label={t('ollamaFileToolTitle')}
                className={`${styles.btn} ${fileToolEnabled ? styles.btnPrimary : styles.btnSoft}`}
                disabled={togglingTool}
                onClick={() => void toggleFileTool()}
              >
                {togglingTool ? <Spinner /> : null}
                {fileToolEnabled ? t('ollamaFileToolOn') : t('ollamaFileToolOff')}
              </button>
            </div>

            <div className={styles.toolCard}>
              <span className={styles.toolIcon}>
                <IconSearchOutline16 />
              </span>
              <div className={styles.toolMain}>
                <div className={styles.toolTitle}>{t('ollamaWebSearchTitle')}</div>
                <div className={styles.toolDesc}>{t('ollamaWebSearchDescription')}</div>
                <div className={styles.toolLimit}>
                  {webSearchLimit > 0
                    ? t('ollamaWebSearchLimitSummary', { count: webSearchLimit })
                    : t('ollamaWebSearchLimitUnlimitedSummary')}
                </div>
              </div>
              <button
                ref={limitAnchorRef}
                type="button"
                className={`${styles.btn} ${styles.btnSoft}`}
                aria-label={t('ollamaWebSearchSettings')}
                title={t('ollamaWebSearchSettings')}
                onClick={(event) => openLimitSettings(event.currentTarget)}
              >
                <IconSettingsOutline16 />
                {t('ollamaWebSearchSettings')}
              </button>
              <button
                type="button"
                aria-pressed={webSearchEnabled}
                aria-label={t('ollamaWebSearchTitle')}
                className={`${styles.btn} ${webSearchEnabled ? styles.btnPrimary : styles.btnSoft}`}
                disabled={togglingSearch}
                onClick={() => void toggleWebSearch()}
              >
                {togglingSearch ? <Spinner /> : null}
                {webSearchEnabled ? t('ollamaFileToolOn') : t('ollamaFileToolOff')}
              </button>
            </div>

            <SectionHead
              icon={<IconPulseOutline16 />}
              title={t('ollamaRunningSection')}
              count={runningCount}
            />
            {running.length === 0 ? (
              <StateCard icon={<IconPulseOutline16 />} title={t('ollamaNoRunning')} text={t('ollamaNoRunningText')} />
            ) : (
              <div className={styles.rowList}>
                {running.map((model) => {
                  const info = modelByName.get(model.name)
                  const settings = model.settings ?? DEFAULT_SETTINGS
                  return (
                    <div key={model.name} className={styles.rowCard}>
                      <span className={`${styles.statusDot} ${styles.statusDotOn}`} />
                      <div className={styles.rowMain}>
                        <div className={styles.rowName}>{model.name}</div>
                        <div className={styles.rowSub}>
                          {info?.details.quantizationLevel ?? ''}
                        </div>
                      </div>
                      <div className={styles.rowMeta}>
                        <span>
                          <IconClockIcon />
                          {t('ollamaRemaining', { value: remainingLabel(model.expiresAt) })}
                        </span>
                        <span>
                          <IconDatabaseOutline16 />
                          {t('ollamaOccupied', { value: formatBytes(model.size) })}
                        </span>
                        <span title={model.processor}>
                          <IconChipOutline16 />
                          {model.processor || '—'}
                        </span>
                      </div>
                      <button
                        type="button"
                        className={`${styles.metaButton} ${styles.summaryAction}`}
                        title={t('ollamaSettingsEditHint')}
                        aria-label={t('ollamaSettingsEditHint')}
                        onClick={(event) => openSettings(model.name, true, event.currentTarget)}
                      >
                        <IconSettingsOutline16 />
                        {t('ollamaSettingSummary', {
                          context: formatContext(settings.numCtx),
                          keepAlive: keepAliveLabel(settings.keepAlive),
                        })}
                      </button>
                      <div className={styles.rowActions}>
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSoft}`}
                          onClick={() => useForChat(model.name)}
                        >
                          <IconBubbleOutline16 />
                          {t('ollamaUseForChat')}
                        </button>
                        <button
                          type="button"
                          className={styles.btn}
                          disabled={busyModel !== null}
                          onClick={() => void unload(model.name)}
                        >
                          <IconEjectOutline16 />
                          {t('ollamaUnload')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <SectionHead icon={<IconCubeOutline16 />} title={t('ollamaInstalledSection')} count={models.length}>
              <label className={styles.search}>
                <IconSearchOutline16 />
                <input
                  value={query}
                  placeholder={t('ollamaSearchPlaceholder')}
                  aria-label={t('ollamaSearchPlaceholder')}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button
                ref={viewAnchorRef}
                type="button"
                className={`${styles.btn} ${styles.viewBtn}`}
                aria-label={t('ollamaViewOptions')}
                title={t('ollamaViewOptions')}
                aria-expanded={viewOpen}
                onClick={() => setViewOpen((value) => !value)}
              >
                <IconListOutline16 />
                {viewMode === 'default' ? t('ollamaViewDefault') : t('ollamaViewRecent')}
                <IconChevronDownOutline14 />
              </button>
            </SectionHead>

            {filteredModels.length === 0 ? (
              <StateCard
                icon={<IconCubeOutline16 />}
                title={models.length === 0 ? t('localModelsEmpty') : t('ollamaNoMatch')}
              />
            ) : (
              <div className={styles.rowList}>
                {filteredModels.map((model) => {
                  const settings = model.settings ?? overview?.defaults ?? DEFAULT_SETTINGS
                  const starting = startingModel === model.name
                  return (
                    <div key={model.name} className={styles.rowCard}>
                      <span className={`${styles.statusDot} ${model.running ? styles.statusDotOn : ''}`} />
                      <div className={styles.rowMain}>
                        <div className={styles.rowName}>
                          {model.name}
                          {model.running ? (
                            <span className={`${styles.tag} ${styles.tagLocal}`}>{t('localModelsRunning')}</span>
                          ) : null}
                        </div>
                        <div className={styles.rowSub}>
                          {[
                            model.details.parameterSize,
                            model.details.quantizationLevel,
                            formatBytes(model.size),
                            formatRelative(model.modifiedAt, locale),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                      <div className={styles.rowMeta}>
                        <button
                          type="button"
                          className={styles.metaButton}
                          title={t('ollamaSettingsEditHint')}
                          aria-label={t('ollamaSettingsEditHint')}
                          onClick={(event) => openSettings(model.name, false, event.currentTarget)}
                        >
                          <IconSettingsOutline16 />
                          {t('ollamaSettingSummary', {
                            context: formatContext(settings.numCtx),
                            keepAlive: keepAliveLabel(settings.keepAlive),
                          })}
                        </button>
                      </div>
                      <div className={styles.rowActions}>
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSoft}`}
                          onClick={() => useForChat(model.name)}
                        >
                          <IconBubbleOutline16 />
                          {t('ollamaUseForChat')}
                        </button>
                        <button
                          type="button"
                          className={styles.btn}
                          disabled={startingModel !== null}
                          onClick={() => void startModel(model.name)}
                        >
                          {starting ? (
                            <Spinner />
                          ) : model.running ? (
                            <IconRefreshOutline16 />
                          ) : (
                            <IconPlayMediaOutline16 />
                          )}
                          {starting
                            ? model.running
                              ? t('ollamaRestarting')
                              : t('ollamaStarting')
                            : model.running
                              ? t('ollamaRestart')
                              : t('ollamaStart')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            <p className={styles.footnote}>{t('ollamaFootnote')}</p>
          </>
        )}

        {loadError && online ? <p className={styles.formError}>{loadError}</p> : null}
      </div>

      {configOpen
        ? createPortal(
            <div
              ref={configFloatingRef}
              className={styles.paramPopover}
              style={configPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
            >
              <div className={styles.popFields}>
                <label className={styles.popField}>
                  <span className={styles.popLabelRow}>
                    <span className={styles.popLabel}>{t('ollamaBaseUrlLabel')}</span>
                    <span className={styles.popRange}>{t('ollamaBaseUrlRange')}</span>
                  </span>
                  <input
                    className={styles.popInput}
                    value={configUrl}
                    placeholder={t('ollamaBaseUrlPlaceholder')}
                    spellCheck={false}
                    autoFocus
                    onChange={(event) => {
                      setConfigUrl(event.target.value)
                      setConfigError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        void saveConfig()
                      }
                    }}
                  />
                </label>
              </div>
              {configError ? <div className={styles.popError}>{configError}</div> : null}
              <div className={styles.popFooter}>
                <button
                  type="button"
                  className={styles.popReset}
                  onClick={() => {
                    setConfigUrl(DEFAULT_OLLAMA_URL)
                    setConfigError(null)
                  }}
                >
                  {t('resetParameters')}
                </button>
                <button
                  type="button"
                  className={styles.popPrimary}
                  disabled={savingConfig}
                  onClick={() => void saveConfig()}
                >
                  {savingConfig ? <Spinner /> : null}
                  {savingConfig ? t('ollamaSettingsSaving') : t('save')}
                </button>
              </div>
            </div>,
            document.body
          )
        : null}

      {viewOpen
        ? createPortal(
            <div
              ref={viewFloatingRef}
              className={styles.viewMenu}
              role="menu"
              style={viewPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
            >
              {(['default', 'recent'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  role="menuitemradio"
                  aria-checked={viewMode === option}
                  className={`${styles.viewMenuItem} ${viewMode === option ? styles.viewMenuItemActive : ''}`}
                  onClick={() => changeView(option)}
                >
                  <span>{option === 'default' ? t('ollamaViewDefault') : t('ollamaViewRecent')}</span>
                  {viewMode === option ? <IconCheckOutline16 /> : null}
                </button>
              ))}
            </div>,
            document.body
          )
        : null}

      {limitOpen
        ? createPortal(
            <div
              ref={limitFloatingRef}
              className={styles.paramPopover}
              style={limitPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
            >
              <div className={styles.popFields}>
                <div className={styles.popField}>
                  <span className={styles.popLabelRow}>
                    <span className={styles.popLabel}>{t('ollamaWebSearchLimitLabel')}</span>
                    <span className={styles.popRange}>{t('ollamaWebSearchLimitRange')}</span>
                  </span>
                  <div className={styles.limitOptions}>
                    <label className={styles.limitOption}>
                      <input
                        type="radio"
                        name="web-search-limit-mode"
                        checked={!limitUnlimited}
                        onChange={() => {
                          setLimitUnlimited(false)
                          setLimitError(null)
                        }}
                      />
                      <span>{t('ollamaWebSearchLimitLimited')}</span>
                      <input
                        className={`${styles.popInput} ${styles.limitInput}`}
                        type="number"
                        min={1}
                        max={50}
                        step={1}
                        value={limitInput}
                        disabled={limitUnlimited}
                        aria-label={t('ollamaWebSearchLimitCountLabel')}
                        onChange={(event) => {
                          setLimitInput(event.target.value)
                          setLimitError(null)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            void saveLimit()
                          }
                        }}
                      />
                      <span>{t('ollamaWebSearchLimitUnit')}</span>
                    </label>
                    <label className={styles.limitOption}>
                      <input
                        type="radio"
                        name="web-search-limit-mode"
                        checked={limitUnlimited}
                        onChange={() => {
                          setLimitUnlimited(true)
                          setLimitError(null)
                        }}
                      />
                      <span>{t('ollamaWebSearchLimitUnlimited')}</span>
                    </label>
                  </div>
                  <p className={styles.toolDesc}>{t('ollamaWebSearchLimitHint')}</p>
                </div>
              </div>
              {limitError ? <div className={styles.popError}>{limitError}</div> : null}
              <div className={styles.popFooter}>
                <button
                  type="button"
                  className={styles.popReset}
                  onClick={() => {
                    setLimitUnlimited(false)
                    setLimitInput('6')
                    setLimitError(null)
                  }}
                >
                  {t('resetParameters')}
                </button>
                <button
                  type="button"
                  className={styles.popPrimary}
                  disabled={savingLimit}
                  onClick={() => void saveLimit()}
                >
                  {savingLimit ? <Spinner /> : null}
                  {savingLimit ? t('ollamaSettingsSaving') : t('save')}
                </button>
              </div>
            </div>,
            document.body
          )
        : null}

      {settingsTarget
        ? createPortal(
            <div
              ref={settingsFloatingRef}
              className={styles.paramPopover}
              style={settingsPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
            >
              <div className={styles.popFields}>
                <label className={styles.popField}>
                  <span className={styles.popLabelRow}>
                    <span className={styles.popLabel}>{t('ollamaContextLabel')}</span>
                    <span className={styles.popRange}>{t('ollamaContextRange')}</span>
                  </span>
                  <input
                    className={`${styles.popInput} ${contextInvalid ? styles.popInvalid : ''}`}
                    value={formContext}
                    placeholder={t('ollamaContextPlaceholder')}
                    spellCheck={false}
                    autoFocus
                    aria-invalid={contextInvalid}
                    onChange={(event) => changeContext(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && settingsTarget.running) {
                        void restartModel()
                      }
                    }}
                  />
                </label>
                <label className={styles.popField}>
                  <span className={styles.popLabelRow}>
                    <span className={styles.popLabel}>{t('ollamaKeepAliveFieldLabel')}</span>
                    <span className={styles.popRange}>{t('ollamaKeepAliveRange')}</span>
                  </span>
                  <input
                    className={`${styles.popInput} ${keepAliveInvalid ? styles.popInvalid : ''}`}
                    value={formKeepAlive}
                    placeholder={t('ollamaKeepAlivePlaceholder')}
                    spellCheck={false}
                    aria-invalid={keepAliveInvalid}
                    onChange={(event) => changeKeepAlive(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && settingsTarget.running) {
                        void restartModel()
                      }
                    }}
                  />
                </label>
              </div>
              {formError ? <div className={styles.popError}>{formError}</div> : null}
              <div className={styles.popFooter}>
                <button type="button" className={styles.popReset} onClick={resetDefaults}>
                  {t('resetParameters')}
                </button>
                {settingsTarget.running ? (
                  <button
                    type="button"
                    className={styles.popPrimary}
                    disabled={savingSettings}
                    onClick={() => void restartModel()}
                  >
                    {savingSettings ? <Spinner /> : null}
                    {savingSettings ? t('ollamaSettingsSaving') : t('ollamaSettings')}
                  </button>
                ) : null}
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
}

/** 加载中的旋转图标 */
const Spinner = () => (
  <span className={styles.spin}>
    <IconRefreshOutline16 />
  </span>
)

/** 圆形时钟图标（与设计稿的元信息行一致） */
const IconClockIcon = () => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="8.6" stroke="currentColor" strokeWidth="1.7" />
    <path d="M12 7.2V12l3.2 1.9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
