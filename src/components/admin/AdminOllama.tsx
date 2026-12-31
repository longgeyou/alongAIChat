import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { showChat } from '../../app/viewState.js'
import { errorText } from '../../services/backend.js'
import { newChat } from '../../services/chat/store.js'
import {
  fetchOllamaOverview,
  saveOllamaConfig,
  unloadOllamaModel,
  type OllamaKeepAlive,
  type OllamaOverview,
} from '../../services/ollama.js'
import { setOllamaModel, setProvider } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import {
  IconBubbleOutline16,
  IconCpuOutline16,
  IconCubeOutline16,
  IconDatabaseOutline16,
  IconEjectOutline16,
  IconPulseOutline16,
  IconRefreshOutline16,
  IconSearchOutline16,
  IconSettingsOutline16,
  IconChipOutline16,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { StateCard, PageHeader, SectionHead, StatCard, formatBytes, formatRelative } from './AdminCommon.js'
import { useLocale } from './useLocale.js'
import styles from './Admin.module.css'

const KEEP_ALIVE_OPTIONS: { value: OllamaKeepAlive; key: TranslationKey }[] = [
  { value: '5m', key: 'ollamaKeepAlive5m' },
  { value: '30m', key: 'ollamaKeepAlive30m' },
  { value: '1h', key: 'ollamaKeepAlive1h' },
  { value: '-1', key: 'ollamaKeepAliveForever' },
]

const clampHour = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, '0')

const EMPTY_RUNNING: OllamaOverview['running'] = []
const EMPTY_MODELS: OllamaOverview['models'] = []

/** Ollama 本地：服务状态、已安装模型、运行中模型与驻留控制 */
export const AdminOllama = () => {
  const t = useTranslate()
  const locale = useLocale()
  const [overview, setOverview] = useState<OllamaOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [busyModel, setBusyModel] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:11434')
  const [savingConfig, setSavingConfig] = useState(false)
  const [configError, setConfigError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchOllamaOverview()
      setOverview(data)
      setBaseUrl(data.baseUrl)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const running = overview?.running ?? EMPTY_RUNNING
  const models = overview?.models ?? EMPTY_MODELS
  const modelByName = useMemo(() => new Map(models.map((model) => [model.name, model])), [models])
  const filteredModels = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) {
      return models
    }
    return models.filter((model) => model.name.toLowerCase().includes(keyword))
  }, [models, query])

  const runningCount = running.length
  const vramTotal = running.reduce((sum, model) => sum + (model.sizeVram || 0), 0)
  const diskTotal = overview?.totalSize ?? models.reduce((sum, model) => sum + model.size, 0)

  const changeKeepAlive = (value: OllamaKeepAlive) => {
    if (!overview) {
      return
    }
    setOverview({ ...overview, keepAlive: value })
    void saveOllamaConfig({ keepAlive: value }).catch((error: unknown) => {
      setLoadError(errorText(error))
      void refresh()
    })
  }

  const useForChat = (name: string) => {
    setOllamaModel(name)
    setProvider('ollama')
    newChat()
    showChat()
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

  const saveConfig = async () => {
    if (savingConfig) {
      return
    }
    setSavingConfig(true)
    setConfigError(null)
    try {
      await saveOllamaConfig({ baseUrl: baseUrl.trim() })
      setConfigOpen(false)
      await refresh()
    } catch (error) {
      setConfigError(errorText(error))
    } finally {
      setSavingConfig(false)
    }
  }

  const online = overview?.online === true
  const expiresLabel = (expiresAt: string | null) => {
    if (!expiresAt) {
      return t('ollamaPermanent')
    }
    const time = Date.parse(expiresAt)
    if (!Number.isFinite(time)) {
      return t('ollamaPermanent')
    }
    if (time - Date.now() > 365 * 24 * 60 * 60 * 1000) {
      return t('ollamaPermanent')
    }
    const date = new Date(time)
    return t('ollamaExpiresAt', { time: `${clampHour(date.getHours() * 60 + date.getMinutes())}:${String(date.getMinutes()).padStart(2, '0')}` })
  }

  return (
    <div className={styles.page}>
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
                  : overview
                    ? t('ollamaServiceOffline')
                    : t('ollamaChecking')}
              </span>
              <button type="button" className={styles.btn} onClick={() => void refresh()}>
                <IconRefreshOutline16 />
                {t('ollamaRefresh')}
              </button>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={t('ollamaConnectionSettings')}
                title={t('ollamaConnectionSettings')}
                onClick={() => {
                  setConfigError(null)
                  setConfigOpen(true)
                }}
              >
                <IconSettingsOutline16 />
              </button>
            </>
          }
        />

        {loading && !overview ? (
          <StateCard icon={<IconCpuOutline16 />} title={t('localModelsLoading')} />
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
                <Button variant="outlined" size="s" onClick={() => setConfigOpen(true)}>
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
                  const disk = info ? info.size : model.size
                  return (
                    <div key={model.name} className={styles.rowCard}>
                      <span className={`${styles.statusDot} ${styles.statusDotOn}`} />
                      <div className={styles.rowMain}>
                        <div className={styles.rowName}>{model.name}</div>
                        <div className={styles.rowSub}>
                          {[info?.details.quantizationLevel, formatBytes(disk)].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <div className={styles.rowMeta}>
                        <span>
                          <IconChipOutline16 />
                          {t('ollamaVramValue', { value: formatBytes(model.sizeVram) })}
                        </span>
                        <span>
                          <IconClockIcon />
                          {expiresLabel(model.expiresAt)}
                        </span>
                        <span>
                          <IconDatabaseOutline16 />
                          {t('ollamaDiskValue', { value: formatBytes(disk) })}
                        </span>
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
              <div className={styles.seg} role="group" aria-label={t('ollamaKeepAliveLabel')}>
                {KEEP_ALIVE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={overview?.keepAlive === option.value ? styles.segActive : undefined}
                    onClick={() => changeKeepAlive(option.value)}
                  >
                    {t(option.key)}
                  </button>
                ))}
              </div>
            </SectionHead>

            {filteredModels.length === 0 ? (
              <StateCard
                icon={<IconCubeOutline16 />}
                title={models.length === 0 ? t('localModelsEmpty') : t('ollamaNoMatch')}
              />
            ) : (
              <div className={styles.rowList}>
                {filteredModels.map((model) => (
                  <div key={model.name} className={styles.rowCard}>
                    <span
                      className={`${styles.statusDot} ${model.running ? styles.statusDotOn : ''}`}
                    />
                    <div className={styles.rowMain}>
                      <div className={styles.rowName}>
                        {model.name}
                        {model.running ? <span className={`${styles.tag} ${styles.tagLocal}`}>{t('localModelsRunning')}</span> : null}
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
                    <div className={styles.rowActions}>
                      <button
                        type="button"
                        className={`${styles.btn} ${styles.btnSoft}`}
                        onClick={() => useForChat(model.name)}
                      >
                        <IconBubbleOutline16 />
                        {t('ollamaUseForChat')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p className={styles.footnote}>{t('ollamaFootnote')}</p>
          </>
        )}

        {loadError && online ? <p className={styles.formError}>{loadError}</p> : null}
      </div>

      {configOpen ? (
        <Modal
          title={t('ollamaConnectionSettings')}
          closable
          onClose={() => {
            if (!savingConfig) {
              setConfigOpen(false)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={savingConfig} onClick={() => setConfigOpen(false)}>
                {t('cancel')}
              </Button>
              <Button variant="primary" disabled={savingConfig || !baseUrl.trim()} onClick={() => void saveConfig()}>
                {t('save')}
              </Button>
            </>
          }
        >
          <label className={styles.fieldLabel} htmlFor="ollama-base-url">
            {t('ollamaBaseUrlLabel')}
          </label>
          <input
            id="ollama-base-url"
            className={styles.input}
            value={baseUrl}
            placeholder={t('ollamaBaseUrlPlaceholder')}
            spellCheck={false}
            autoFocus
            onChange={(event) => setBaseUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                void saveConfig()
              }
            }}
          />
          <div className={styles.formHint}>{t('ollamaBaseUrlHint')}</div>
          {configError ? <div className={styles.formError}>{configError}</div> : null}
        </Modal>
      ) : null}
    </div>
  )
}

/** 圆形时钟图标（与设计稿的元信息行一致） */
const IconClockIcon = () => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="8.6" stroke="currentColor" strokeWidth="1.7" />
    <path d="M12 7.2V12l3.2 1.9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
