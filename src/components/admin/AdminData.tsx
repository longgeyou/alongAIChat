import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { errorText } from '../../services/backend.js'
import {
  clearHistory,
  exportHistory,
  exportHistoryText,
  importHistory,
} from '../../services/chat/backup.js'
import { useChatStore } from '../../services/chat/store.js'
import {
  backupDownloadHref,
  createDataBackup,
  deleteBackup,
  exportData,
  fetchBackups,
  importData,
  restoreBackup,
  type BackupItem,
  type ExportFormat,
  type ExportScope,
} from '../../services/data.js'
import { useUsers } from '../../services/users.js'
import { showToast } from '../base/toastState.js'
import {
  IconClockOutline16,
  IconDatabaseOutline16,
  IconDownloadOutline16,
  IconFolderOpenOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
  IconUploadOutline14,
  IconUsersOutline16,
} from '../base/icons.js'
import { PageHeader, SectionHead, StateCard, formatBytes, formatRelative } from './AdminCommon.js'
import { useConfirm } from './ConfirmDialog.js'
import { useLocale } from './useLocale.js'
import styles from './Admin.module.css'

const Spinner = () => (
  <span className={styles.spin}>
    <IconRefreshOutline16 />
  </span>
)

const downloadBlob = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const stamp = () => {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** 数据管理：数据库导出/导入、备份管理与会话导出导入 */
export const AdminData = ({ siderCollapsed = false }: { siderCollapsed?: boolean }) => {
  const t = useTranslate()
  const locale = useLocale()
  const users = useUsers((state) => state.users)
  const activeUserId = useUsers((state) => state.activeUserId)
  const hasSessions = useChatStore((state) => state.sessions.length > 0)
  const [targetUserId, setTargetUserId] = useState(() => activeUserId || '')
  const [exporting, setExporting] = useState<string | null>(null)
  const [importingDb, setImportingDb] = useState(false)
  const [backups, setBackups] = useState<BackupItem[] | null>(null)
  const [busyBackup, setBusyBackup] = useState(false)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dbFileRef = useRef<HTMLInputElement>(null)
  const confirmDialog = useConfirm()
  const historyFileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!targetUserId && activeUserId) {
      setTargetUserId(activeUserId)
    }
  }, [activeUserId, targetUserId])

  const loadBackups = useCallback(async () => {
    try {
      const data = await fetchBackups()
      setBackups(data.backups)
    } catch (loadError) {
      setError(errorText(loadError))
    }
  }, [])

  useEffect(() => {
    void loadBackups()
  }, [loadBackups])

  const runExport = async (scope: ExportScope, format: ExportFormat) => {
    if (exporting !== null) {
      return
    }
    if (scope === 'user' && !targetUserId) {
      return
    }
    setExporting(`${scope}-${format}`)
    setError(null)
    try {
      const blob = await exportData({
        scope,
        format,
        ...(scope === 'user' ? { userId: targetUserId } : {}),
      })
      downloadBlob(`alongAIChat-${scope}-${stamp()}.${format === 'db' ? 'db' : 'zip'}`, blob)
    } catch (exportError) {
      setError(errorText(exportError))
    } finally {
      setExporting(null)
    }
  }

  const importDatabase = (file: File) => {
    confirmDialog.ask({
      title: t('dataImportSection'),
      message: t('dataImportConfirm', { name: file.name }),
      confirmLabel: t('dataImportAction'),
      cancelLabel: t('cancel'),
      onConfirm: () => performImportDatabase(file),
    })
  }

  const performImportDatabase = async (file: File) => {
    setImportingDb(true)
    setError(null)
    try {
      const result = await importData(file)
      const message =
        result.kind === 'user'
          ? t('dataImportUserDone', { name: result.name ?? '', count: result.sessions ?? 0 })
          : result.kind === 'sessions'
            ? t('dataImportSessionsDone', { count: result.imported ?? 0 })
            : t('dataImportFullDone', { backup: result.backup ?? '' })
      showToast({ key: 'dataImportDone', params: { message } })
      window.setTimeout(() => window.location.reload(), 900)
    } catch (importError) {
      setError(errorText(importError))
      setImportingDb(false)
    }
  }

  const backupNow = async () => {
    if (busyBackup) {
      return
    }
    setBusyBackup(true)
    setError(null)
    try {
      await createDataBackup()
      await loadBackups()
    } catch (backupError) {
      setError(errorText(backupError))
    } finally {
      setBusyBackup(false)
    }
  }

  const downloadBackup = (backup: BackupItem) => {
    const link = document.createElement('a')
    link.href = backupDownloadHref(backup.name)
    link.download = backup.name
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  const removeBackup = (backup: BackupItem) => {
    confirmDialog.ask({
      title: t('dataBackupSection'),
      message: t('dataBackupDeleteConfirm', { name: backup.name }),
      confirmLabel: t('delete'),
      cancelLabel: t('cancel'),
      onConfirm: () => performRemoveBackup(backup),
    })
  }

  const performRemoveBackup = async (backup: BackupItem) => {
    setBusyBackup(true)
    setError(null)
    try {
      await deleteBackup(backup.name)
      await loadBackups()
    } catch (backupError) {
      setError(errorText(backupError))
    } finally {
      setBusyBackup(false)
    }
  }

  const restoreFromBackup = (backup: BackupItem) => {
    confirmDialog.ask({
      title: t('dataBackupSection'),
      message: t('dataBackupRestoreConfirm', { name: backup.name }),
      confirmLabel: t('dataRestore'),
      cancelLabel: t('cancel'),
      onConfirm: () => performRestore(backup),
    })
  }

  const performRestore = async (backup: BackupItem) => {
    setBusyBackup(true)
    setError(null)
    try {
      const result = await restoreBackup(backup.name)
      showToast({
        key: 'dataImportDone',
        params: { message: t('dataBackupRestoreDone', { backup: result.backup ?? '' }) },
      })
      window.setTimeout(() => window.location.reload(), 900)
    } catch (backupError) {
      setError(errorText(backupError))
      setBusyBackup(false)
    }
  }

  const exportAllHistory = async () => {
    setHistoryBusy(true)
    setError(null)
    try {
      const { name, blob } = await exportHistory()
      downloadBlob(name, blob)
    } catch (historyError) {
      setError(errorText(historyError))
    } finally {
      setHistoryBusy(false)
    }
  }

  const exportAllText = async () => {
    setHistoryBusy(true)
    setError(null)
    try {
      const { name, blob } = await exportHistoryText()
      downloadBlob(name, blob)
    } catch (historyError) {
      setError(errorText(historyError))
    } finally {
      setHistoryBusy(false)
    }
  }

  const importHistoryFile = (file: File) => {
    confirmDialog.ask({
      title: t('importHistoryLabel'),
      message: t('dataHistoryImportConfirm', { name: file.name }),
      confirmLabel: t('dataImportAction'),
      cancelLabel: t('cancel'),
      onConfirm: () => performImportHistory(file),
    })
  }

  const performImportHistory = async (file: File) => {
    setHistoryBusy(true)
    setError(null)
    try {
      await importHistory(file)
      showToast({ key: 'dataHistoryImportDone' })
      window.setTimeout(() => window.location.reload(), 900)
    } catch (historyError) {
      setError(errorText(historyError))
      setHistoryBusy(false)
    }
  }

  const deleteAllSessions = () => {
    confirmDialog.ask({
      title: t('deleteAllSessions'),
      message: t('dataHistoryDeleteConfirm'),
      confirmLabel: t('delete'),
      cancelLabel: t('cancel'),
      onConfirm: async () => {
        setHistoryBusy(true)
        setError(null)
        try {
          await clearHistory()
          showToast({ key: 'historyDeleted' })
        } catch (historyError) {
          setError(errorText(historyError))
        } finally {
          setHistoryBusy(false)
        }
      },
    })
  }

  const anyBusy = exporting !== null || importingDb || busyBackup || historyBusy

  return (
    <>
    <div className={siderCollapsed ? `${styles.page} ${styles.pageCollapsed}` : styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow={t('adminDataEyebrow')}
          icon={<IconDatabaseOutline16 />}
          title={t('navData')}
          subtitle={t('adminDataSubtitle')}
        />

        {error ? <p className={styles.formError}>{error}</p> : null}

        <SectionHead icon={<IconDatabaseOutline16 />} title={t('dataExportSection')} />
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconDatabaseOutline16 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('dataExportAllTitle')}</div>
            <div className={styles.toolDesc}>{t('dataExportAllDescription')}</div>
          </div>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy}
              onClick={() => void runExport('all', 'zip')}
            >
              {exporting === 'all-zip' ? <Spinner /> : <IconDownloadOutline16 />}
              {t('dataExportZip')}
            </button>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy}
              onClick={() => void runExport('all', 'db')}
            >
              {exporting === 'all-db' ? <Spinner /> : <IconDownloadOutline16 />}
              {t('dataExportDb')}
            </button>
          </div>
        </div>
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconUsersOutline16 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('dataExportUserTitle')}</div>
            <div className={styles.toolDesc}>{t('dataExportUserDescription')}</div>
          </div>
          <select
            className={styles.dataSelect}
            value={targetUserId}
            aria-label={t('dataExportUserTitle')}
            onChange={(event) => setTargetUserId(event.target.value)}
          >
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name}
              </option>
            ))}
          </select>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy || !targetUserId}
              onClick={() => void runExport('user', 'zip')}
            >
              {exporting === 'user-zip' ? <Spinner /> : <IconDownloadOutline16 />}
              {t('dataExportZip')}
            </button>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy || !targetUserId}
              onClick={() => void runExport('user', 'db')}
            >
              {exporting === 'user-db' ? <Spinner /> : <IconDownloadOutline16 />}
              {t('dataExportDb')}
            </button>
          </div>
        </div>

        <SectionHead icon={<IconUploadOutline14 />} title={t('dataImportSection')} />
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconUploadOutline14 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('dataImportTitle')}</div>
            <div className={styles.toolDesc}>{t('dataImportDescription')}</div>
          </div>
          <input
            ref={dbFileRef}
            type="file"
            accept=".zip,.db"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                void importDatabase(file)
              }
            }}
          />
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy}
              onClick={() => dbFileRef.current?.click()}
            >
              {importingDb ? <Spinner /> : <IconUploadOutline14 />}
              {t('dataImportChoose')}
            </button>
          </div>
        </div>

        <SectionHead icon={<IconClockOutline16 />} title={t('dataBackupSection')}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={anyBusy}
            onClick={() => void backupNow()}
          >
            {busyBackup ? <Spinner /> : <IconDatabaseOutline16 />}
            {t('dataBackupNow')}
          </button>
        </SectionHead>
        {backups === null ? (
          <StateCard icon={<IconClockOutline16 />} title={t('deepseekLoading')} />
        ) : backups.length === 0 ? (
          <StateCard icon={<IconClockOutline16 />} title={t('dataBackupEmpty')} />
        ) : (
          <div className={styles.rowList}>
            {backups.map((backup) => (
              <div key={backup.name} className={styles.rowCard}>
                <span className={styles.toolIcon}>
                  <IconDatabaseOutline16 />
                </span>
                <div className={styles.rowMain}>
                  <div className={styles.rowName}>{backup.name}</div>
                  <div className={styles.rowSub}>
                    {formatBytes(backup.size)} · {formatRelative(backup.createdAt, locale)}
                  </div>
                </div>
                <div className={styles.rowActions}>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={anyBusy}
                    onClick={() => downloadBackup(backup)}
                  >
                    {t('backendDownload')}
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={anyBusy}
                    onClick={() => void restoreFromBackup(backup)}
                  >
                    {t('dataRestore')}
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnDanger}`}
                    disabled={anyBusy}
                    onClick={() => void removeBackup(backup)}
                  >
                    <IconTrashOutline16 />
                    {t('delete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <SectionHead icon={<IconFolderOpenOutline16 />} title={t('dataHistorySection')} />
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconDownloadOutline16 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('exportAllLabel')}</div>
            <div className={styles.toolDesc}>{t('historyExportDescription')}</div>
          </div>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy || !hasSessions}
              onClick={() => void exportAllHistory()}
            >
              <IconDownloadOutline16 />
              {t('exportAllDownload')}
            </button>
          </div>
        </div>
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconDownloadOutline16 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('exportTextLabel')}</div>
            <div className={styles.toolDesc}>{t('historyExportTextDescription')}</div>
          </div>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy || !hasSessions}
              onClick={() => void exportAllText()}
            >
              <IconDownloadOutline16 />
              {t('exportTextDownload')}
            </button>
          </div>
        </div>
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconUploadOutline14 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('importHistoryLabel')}</div>
            <div className={styles.toolDesc}>{t('dataHistoryImportDescription')}</div>
          </div>
          <input
            ref={historyFileRef}
            type="file"
            accept=".zip"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                void importHistoryFile(file)
              }
            }}
          />
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.btn}
              disabled={anyBusy}
              onClick={() => historyFileRef.current?.click()}
            >
              <IconUploadOutline14 />
              {t('dataImportChoose')}
            </button>
          </div>
        </div>
        <div className={styles.toolCard}>
          <span className={styles.toolIcon}>
            <IconTrashOutline16 />
          </span>
          <div className={styles.toolMain}>
            <div className={styles.toolTitle}>{t('deleteAllSessions')}</div>
            <div className={styles.toolDesc}>{t('deleteAllSessionsDescription')}</div>
          </div>
          <div className={styles.rowActions}>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnDanger}`}
              disabled={anyBusy || !hasSessions}
              onClick={() => void deleteAllSessions()}
            >
              <IconTrashOutline16 />
              {t('delete')}
            </button>
          </div>
        </div>
      </div>
    </div>
    {confirmDialog.dialog}
    </>
  )
}
