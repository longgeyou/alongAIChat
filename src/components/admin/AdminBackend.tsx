import { useCallback, useEffect, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { BACKEND_ORIGIN, apiFetch, apiJson, errorText } from '../../services/backend.js'
import { Button } from '../base/Button.js'
import {
  IconCpuOutline16,
  IconDatabaseOutline16,
  IconPulseOutline16,
  IconRefreshOutline16,
  IconTerminalOutline16,
} from '../base/icons.js'
import {
  PageHeader,
  StateCard,
  StatCard,
  formatBytes,
  formatRelative,
  formatUptime,
} from './AdminCommon.js'
import { useLocale } from './useLocale.js'
import styles from './Admin.module.css'

type SystemStatus = {
  version: string
  uptimeSeconds: number
  backend: { ok: boolean; host: string; port: number }
  database: { ok: boolean; size: number; path: string; sessions: number }
  attachments: { count: number; bytes: number }
  ollama: { online: boolean; baseUrl: string; runningModels: number }
  deepseek: { configured: boolean; keyMasked: string; baseUrl: string }
  backup: { latest: { name: string; size: number; createdAt: number } | null; count: number }
}

type SystemConfig = {
  listenAddress: string
  dataDir: string
  filesDir: string
  logFile: string
  deepseekKey: string
  deepseekBaseUrl: string
  ollamaBaseUrl: string
  version: string
}

type LogLine = { time: string; level: string; message: string }

const LOG_REFRESH_MS = 5000

/** 后端管理：服务状态、只读配置、数据库备份与最近日志 */
export const AdminBackend = ({ siderCollapsed = false }: { siderCollapsed?: boolean }) => {
  const t = useTranslate()
  const locale = useLocale()
  const [status, setStatus] = useState<SystemStatus | null>(null)
  const [config, setConfig] = useState<SystemConfig | null>(null)
  const [logs, setLogs] = useState<LogLine[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [backingUp, setBackingUp] = useState(false)

  const loadLogs = useCallback(async () => {
    try {
      const data = await apiFetch<{ lines: LogLine[] }>('/api/system/logs?limit=80')
      setLogs(data.lines)
    } catch {
      // 日志读取失败不打断状态面板
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [statusData, configData] = await Promise.all([
        apiFetch<SystemStatus>('/api/system/status'),
        apiFetch<SystemConfig>('/api/system/config'),
      ])
      setStatus(statusData)
      setConfig(configData)
      setError(null)
      await loadLogs()
    } catch (loadError) {
      setError(errorText(loadError))
    } finally {
      setLoading(false)
    }
  }, [loadLogs])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (!autoRefresh) {
      return
    }
    const timer = window.setInterval(() => {
      void loadLogs()
    }, LOG_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [autoRefresh, loadLogs])

  const runBackup = async () => {
    if (backingUp) {
      return
    }
    setBackingUp(true)
    try {
      await apiJson('POST', '/api/system/backup')
      await loadAll()
    } catch (backupError) {
      setError(errorText(backupError))
    } finally {
      setBackingUp(false)
    }
  }

  const downloadLatestBackup = () => {
    if (!status?.backup.latest) {
      return
    }
    const link = document.createElement('a')
    link.href = `${BACKEND_ORIGIN}/api/system/backup/latest`
    link.download = status.backup.latest.name
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  const downloadLogs = () => {
    const text = [...logs]
      .reverse()
      .map((line) => `${line.time} ${line.level} ${line.message}`)
      .join('\n')
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'app.log'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const latestBackup = status?.backup.latest ?? null
  const levelClass = (level: string) =>
    level === 'ERROR' ? styles.lvlError : level === 'WARN' || level === 'WARNING' ? styles.lvlWarn : styles.lvlInfo

  return (
    <div className={siderCollapsed ? `${styles.page} ${styles.pageCollapsed}` : styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow={t('adminBackendEyebrow')}
          icon={<IconTerminalOutline16 />}
          title={t('navBackend')}
          subtitle={t('adminBackendSubtitle')}
          actions={
            <>
              <button type="button" className={styles.btn} onClick={() => void loadAll()}>
                <IconRefreshOutline16 />
                {t('ollamaRefresh')}
              </button>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={backingUp}
                onClick={() => void runBackup()}
              >
                <IconDatabaseOutline16 />
                {t('backendBackupNow')}
              </button>
            </>
          }
        />

        {loading && !status ? (
          <StateCard icon={<IconTerminalOutline16 />} title={t('backendLoading')} />
        ) : !status ? (
          <StateCard
            icon={<IconTerminalOutline16 />}
            title={t('backendLoadFailed')}
            text={error ?? ''}
            actions={
              <Button variant="primary" size="s" onClick={() => void loadAll()}>
                {t('retry')}
              </Button>
            }
          />
        ) : (
          <>
            <div className={`${styles.statGrid} ${styles.cols4}`}>
              <StatCard
                tone={status.backend.ok ? 'green' : 'red'}
                icon={<IconPulseOutline16 />}
                label={t('backendService')}
                value={status.backend.ok ? t('backendServiceRunning') : t('backendServiceDown')}
                caption={t('backendServiceCaption', { uptime: formatUptime(status.uptimeSeconds, locale) })}
                compact
              />
              <StatCard
                tone={status.database.ok ? 'brand' : 'red'}
                icon={<IconDatabaseOutline16 />}
                label={t('backendDatabase')}
                value={status.database.ok ? t('backendDatabaseOk') : t('backendDatabaseError')}
                caption={t('backendDatabaseCaption', { size: formatBytes(status.database.size) })}
                compact
              />
              <StatCard
                tone={status.ollama.online ? 'green' : 'amber'}
                icon={<IconCpuOutline16 />}
                label={t('navOllama')}
                value={status.ollama.online ? t('backendOnline') : t('backendOffline')}
                caption={
                  status.ollama.online
                    ? t('backendOllamaCaption', {
                        url: status.ollama.baseUrl,
                        count: status.ollama.runningModels,
                      })
                    : status.ollama.baseUrl
                }
                compact
              />
              <StatCard
                tone="amber"
                icon={<IconChipIcon />}
                label={t('backendDeepseek')}
                value={status.deepseek.configured ? t('backendDeepseekConfigured') : t('backendDeepseekMissing')}
                caption={
                  status.deepseek.configured ? t('backendDeepseekCaption') : t('backendDeepseekMissingCaption')
                }
                compact
              />
            </div>

            <div className={`${styles.card} ${styles.backupCard}`}>
              <div className={styles.backupInfo}>
                <div>
                  <div className={styles.miniStatK}>{t('backendDbSize')}</div>
                  <div className={styles.miniStatV}>{formatBytes(status.database.size)}</div>
                </div>
                <div>
                  <div className={styles.miniStatK}>{t('backendAttachments')}</div>
                  <div className={styles.miniStatV}>
                    {t('backendAttachmentsValue', {
                      count: status.attachments.count,
                      size: formatBytes(status.attachments.bytes),
                    })}
                  </div>
                </div>
                <div>
                  <div className={styles.miniStatK}>{t('backendLastBackup')}</div>
                  <div className={styles.miniStatV}>
                    {latestBackup ? formatRelative(latestBackup.createdAt, locale) : t('backendNoBackup')}
                  </div>
                </div>
                <div>
                  <div className={styles.miniStatK}>{t('backendBackupCount')}</div>
                  <div className={styles.miniStatV}>{t('backendBackupCountValue', { count: status.backup.count })}</div>
                </div>
              </div>
              <div className={styles.backupActions}>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnPrimary}`}
                  disabled={backingUp}
                  onClick={() => void runBackup()}
                >
                  <IconDatabaseOutline16 />
                  {t('backendBackupNow')}
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={!latestBackup}
                  onClick={downloadLatestBackup}
                >
                  {t('backendDownloadLatest')}
                </button>
              </div>
            </div>

            <div className={`${styles.grid2} ${styles.grid2Wide}`}>
              <div className={`${styles.card} ${styles.cardPad}`}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.cardTitle}>{t('backendConfigTitle')}</div>
                    <div className={styles.cardSub}>{t('backendConfigSub')}</div>
                  </div>
                </div>
                {config ? (
                  <div className={styles.kvGrid}>
                    {[
                      [t('backendConfigListen'), config.listenAddress],
                      [t('backendConfigDataDir'), config.dataDir],
                      [t('backendConfigFilesDir'), config.filesDir],
                      [t('backendConfigLogFile'), config.logFile],
                      [t('backendConfigDeepseekKey'), config.deepseekKey],
                      [t('backendConfigOllamaUrl'), config.ollamaBaseUrl],
                    ].map(([label, value]) => (
                      <div key={label} className={styles.kv}>
                        <span className={styles.kvK}>{label}</span>
                        <span className={`${styles.kvV} ${styles.mono}`}>{value}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className={`${styles.card} ${styles.cardPad}`}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.cardTitle}>{t('backendLogTitle')}</div>
                    <div className={styles.cardSub}>{t('backendLogSub')}</div>
                  </div>
                  <div className={styles.logTools}>
                    <label className={styles.switch} title={t('backendAutoRefresh')}>
                      <input
                        type="checkbox"
                        checked={autoRefresh}
                        onChange={(event) => setAutoRefresh(event.target.checked)}
                      />
                      <span className={styles.switchTrack} />
                    </label>
                    <span>{t('backendAutoRefresh')}</span>
                    <button
                      type="button"
                      className={styles.btn}
                      style={{ height: 28, padding: '0 9px' }}
                      disabled={logs.length === 0}
                      onClick={downloadLogs}
                    >
                      {t('backendDownload')}
                    </button>
                  </div>
                </div>
                <div className={styles.log}>
                  {logs.length === 0 ? (
                    <div className={styles.logEmpty}>{t('backendLogEmpty')}</div>
                  ) : (
                    logs.map((line, index) => (
                      <div key={`${line.time}-${index}`} className={styles.logLine}>
                        <span className={styles.logTime}>{line.time}</span>
                        <span className={clsx(styles.lvl, levelClass(line.level))}>
                          {line.level.slice(0, 5)}
                        </span>
                        <span className={styles.logMessage}>{line.message}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
            <p className={styles.footnote}>{t('backendFootnote')}</p>
            {error ? <p className={styles.formError}>{error}</p> : null}
          </>
        )}
      </div>
    </div>
  )
}

const IconChipIcon = () => (
  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2.4" stroke="currentColor" strokeWidth="1.7" />
    <rect x="9.4" y="9.4" width="5.2" height="5.2" rx="1" stroke="currentColor" strokeWidth="1.5" />
  </svg>
)
