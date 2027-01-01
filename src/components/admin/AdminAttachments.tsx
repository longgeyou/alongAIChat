import { useCallback, useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { errorText } from '../../services/backend.js'
import {
  cleanupAttachments,
  deleteAttachments,
  fetchAttachments,
  type AttachmentUser,
} from '../../services/data.js'
import {
  IconPaperclipOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { SectionHead, StateCard, formatBytes } from './AdminCommon.js'
import { useConfirm } from './ConfirmDialog.js'
import { useLocale } from './useLocale.js'
import styles from './Admin.module.css'

/** 附件管理：按用户分组查看附件，支持单个删除、批量删除、按用户清空与清理未引用附件 */
export const AdminAttachments = () => {
  const t = useTranslate()
  const locale = useLocale()
  const [users, setUsers] = useState<AttachmentUser[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const confirmDialog = useConfirm()

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      const data = await fetchAttachments()
      setUsers(data.users)
      setError(null)
      setSelected((previous) => {
        const alive = new Set<string>()
        for (const user of data.users) {
          for (const file of user.files) {
            if (previous.has(file.id)) {
              alive.add(file.id)
            }
          }
        }
        return alive
      })
    } catch (loadError) {
      setError(errorText(loadError))
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const totalCount = useMemo(
    () => (users ?? []).reduce((sum, user) => sum + user.count, 0),
    [users]
  )
  const totalSize = useMemo(
    () => (users ?? []).reduce((sum, user) => sum + user.totalSize, 0),
    [users]
  )

  const toggleUser = (userId: string) => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(userId)) {
        next.delete(userId)
      } else {
        next.add(userId)
      }
      return next
    })
  }

  const toggleFile = (fileId: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(fileId)) {
        next.delete(fileId)
      } else {
        next.add(fileId)
      }
      return next
    })
  }

  const runAction = async (
    action: () => Promise<{ removed: number; freedBytes?: number }>,
    doneKey: 'attachmentsDeleted' | 'attachmentsCleaned'
  ) => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (result.removed > 0) {
        showToast({
          key: doneKey,
          params: {
            count: result.removed,
            size: formatBytes(result.freedBytes ?? 0),
          },
        })
      }
      await load()
    } catch (actionError) {
      setError(errorText(actionError))
    } finally {
      setBusy(false)
    }
  }

  const removeFile = (file: { id: string; name: string }) => {
    confirmDialog.ask({
      title: t('confirmDeleteTitle'),
      message: t('attachmentsDeleteConfirm', { name: file.name }),
      confirmLabel: t('delete'),
      cancelLabel: t('cancel'),
      onConfirm: () => runAction(() => deleteAttachments({ ids: [file.id] }), 'attachmentsDeleted'),
    })
  }

  const removeSelected = () => {
    const ids = [...selected]
    if (ids.length === 0) {
      return
    }
    confirmDialog.ask({
      title: t('confirmDeleteTitle'),
      message: t('attachmentsDeleteSelectedConfirm', { count: ids.length }),
      confirmLabel: t('delete'),
      cancelLabel: t('cancel'),
      onConfirm: async () => {
        await runAction(() => deleteAttachments({ ids }), 'attachmentsDeleted')
        setSelected(new Set())
      },
    })
  }

  const clearUser = (user: AttachmentUser) => {
    confirmDialog.ask({
      title: t('confirmDeleteTitle'),
      message: t('attachmentsUserClearConfirm', { name: user.userName, count: user.count }),
      confirmLabel: t('delete'),
      cancelLabel: t('cancel'),
      onConfirm: () =>
        runAction(() => deleteAttachments({ userId: user.userId, all: true }), 'attachmentsDeleted'),
    })
  }

  const cleanOrphans = () => {
    confirmDialog.ask({
      title: t('confirmDeleteTitle'),
      message: t('attachmentsCleanupConfirm'),
      confirmLabel: t('confirm'),
      cancelLabel: t('cancel'),
      danger: false,
      onConfirm: () => runAction(() => cleanupAttachments(), 'attachmentsCleaned'),
    })
  }

  return (
    <>
    <section className={styles.attachSection}>
      <SectionHead
        icon={<IconPaperclipOutline16 />}
        title={t('attachmentsTitle')}
        count={totalCount}
      >
        <button
          type="button"
          className={styles.btn}
          disabled={refreshing || busy}
          onClick={() => void load()}
        >
          {refreshing ? <span className={styles.spin}><IconRefreshOutline16 /></span> : <IconRefreshOutline16 />}
          {t('ollamaRefresh')}
        </button>
        <button
          type="button"
          className={`${styles.btn} ${selected.size > 0 ? styles.btnDanger : ''}`}
          disabled={busy || selected.size === 0}
          onClick={removeSelected}
        >
          <IconTrashOutline16 />
          {t('attachmentsDeleteSelected', { count: selected.size })}
        </button>
        <button type="button" className={styles.btn} disabled={busy} onClick={cleanOrphans}>
          {t('attachmentsCleanup')}
        </button>
      </SectionHead>
      <p className={styles.attachSummary}>
        {t('attachmentsSummary', { count: totalCount, size: formatBytes(totalSize) })}
      </p>
      {error ? <p className={styles.formError}>{error}</p> : null}
      {users === null ? (
        <StateCard icon={<IconPaperclipOutline16 />} title={t('deepseekLoading')} />
      ) : users.length === 0 ? (
        <StateCard icon={<IconPaperclipOutline16 />} title={t('attachmentsEmpty')} />
      ) : (
        <div className={styles.rowList}>
          {users.map((user) => {
            const open = expanded.has(user.userId)
            return (
              <div key={user.userId} className={styles.attachUser}>
                <div className={styles.rowCard}>
                  <span className={styles.toolIcon}>
                    <IconPaperclipOutline16 />
                  </span>
                  <div className={styles.rowMain}>
                    <div className={styles.rowName}>{user.userName}</div>
                    <div className={styles.rowSub}>
                      {t('attachmentsUserMeta', {
                        count: user.count,
                        size: formatBytes(user.totalSize),
                      })}
                    </div>
                  </div>
                  <div className={styles.rowActions}>
                    <button
                      type="button"
                      className={styles.btn}
                      onClick={() => toggleUser(user.userId)}
                    >
                      {open ? t('attachmentsCollapse') : t('attachmentsExpand')}
                    </button>
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnDanger}`}
                      disabled={busy || user.count === 0}
                      onClick={() => clearUser(user)}
                    >
                      <IconTrashOutline16 />
                      {t('attachmentsUserClear')}
                    </button>
                  </div>
                </div>
                {open ? (
                  <div className={styles.attachFiles}>
                    {user.files.map((file) => (
                      <div key={file.id} className={styles.attachRow}>
                        <input
                          type="checkbox"
                          className={styles.attachCheck}
                          checked={selected.has(file.id)}
                          aria-label={file.name}
                          onChange={() => toggleFile(file.id)}
                        />
                        <div className={styles.attachMain}>
                          <div className={styles.attachName}>
                            {file.name}
                            {file.missing ? (
                              <span className={styles.attachTagWarn}>{t('attachmentsMissing')}</span>
                            ) : null}
                          </div>
                          <div className={styles.attachMeta}>
                            {formatBytes(file.size)} ·{' '}
                            {new Date(file.createdAt).toLocaleDateString(locale)} ·{' '}
                            {file.refCount > 0
                              ? t('attachmentsReferenced', {
                                  count: file.refCount,
                                  sessions:
                                    file.sessionTitles.filter(Boolean).join('、') || '—',
                                })
                              : t('attachmentsUnreferenced')}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={clsx(styles.btn, styles.btnDanger)}
                          disabled={busy}
                          onClick={() => removeFile(file)}
                        >
                          <IconTrashOutline16 />
                          {t('delete')}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
    {confirmDialog.dialog}
    </>
  )
}
