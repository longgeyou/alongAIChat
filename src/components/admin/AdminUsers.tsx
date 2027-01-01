import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { errorText } from '../../services/backend.js'
import {
  activateUser,
  createUser,
  deleteUser,
  refreshUsers,
  renameUser,
  setUserPassword,
  useUsers,
  type UserSummary,
} from '../../services/users.js'
import { Button } from '../base/Button.js'
import {
  IconBubbleOutline16,
  IconCheckOutline16,
  IconEditOutline16,
  IconGlobeLanguageOutline14,
  IconLinkOutline16,
  IconPlayMediaOutline16,
  IconPlusOutline16,
  IconRefreshOutline16,
  IconRightUpOutline14,
  IconSettingsOutline16,
  IconStopFill16,
  IconTrashOutline16,
  IconUsersOutline16,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import {
  fetchLanConfig,
  restartLanServer,
  saveLanConfig,
  type LanPayload,
} from '../../services/lan.js'
import { PageHeader, SectionHead, StatCard, StateCard } from './AdminCommon.js'
import styles from './Admin.module.css'

const AVATAR_TONES = [
  'var(--dsw-alias-brand-primary)',
  '#7c5cf0',
  '#16a34a',
  '#d97706',
  '#ec4899',
]

const avatarChar = (name: string) => Array.from(name.trim())[0] ?? '?'

const formatDate = (timestamp: number) => {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) {
    return '—'
  }
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 用户管理：新增、重命名、切换、删除本地用户空间 */
export const AdminUsers = ({ siderCollapsed = false }: { siderCollapsed?: boolean }) => {
  const t = useTranslate()
  const users = useUsers((state) => state.users)
  const activeUserId = useUsers((state) => state.activeUserId)
  const [error, setError] = useState<string | null>(null)
  const [editor, setEditor] = useState<
    { mode: 'create' } | { mode: 'rename'; user: UserSummary } | null
  >(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<UserSummary | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [switchingId, setSwitchingId] = useState<string | null>(null)
  const [createPassword, setCreatePassword] = useState('')
  const [passwordTarget, setPasswordTarget] = useState<UserSummary | null>(null)
  const [passwordValue, setPasswordValue] = useState('')
  const [passwordSaving, setPasswordSaving] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      await refreshUsers()
      setError(null)
    } catch (loadError) {
      setError(errorText(loadError))
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const activeUser = users.find((user) => user.id === activeUserId)
  const totalSessions = users.reduce((sum, user) => sum + (user.sessionCount ?? 0), 0)

  const openCreate = () => {
    setName('')
    setCreatePassword('')
    setFormError(null)
    setEditor({ mode: 'create' })
  }

  const openRename = (user: UserSummary) => {
    setName(user.name)
    setFormError(null)
    setEditor({ mode: 'rename', user })
  }

  const openPassword = (user: UserSummary) => {
    setPasswordValue('')
    setPasswordError(null)
    setPasswordTarget(user)
  }

  const savePassword = async () => {
    if (!passwordTarget || passwordSaving) {
      return
    }
    if (passwordValue.length < 3) {
      setPasswordError(t('usersPasswordInvalid'))
      return
    }
    setPasswordSaving(true)
    setPasswordError(null)
    try {
      await setUserPassword(passwordTarget.id, passwordValue)
      setPasswordTarget(null)
      setPasswordValue('')
      await reload()
    } catch (failure) {
      setPasswordError(errorText(failure))
    } finally {
      setPasswordSaving(false)
    }
  }

  const saveUser = async () => {
    if (!editor || saving) {
      return
    }
    const value = name.trim()
    if (!value) {
      return
    }
    setSaving(true)
    setFormError(null)
    try {
      if (editor.mode === 'create') {
        await createUser(value, createPassword || undefined)
      } else {
        await renameUser(editor.user.id, value)
      }
      setEditor(null)
      await reload()
    } catch (saveError) {
      setFormError(errorText(saveError))
    } finally {
      setSaving(false)
    }
  }

  const switchUser = async (user: UserSummary) => {
    if (user.id === activeUserId || switchingId) {
      return
    }
    setSwitchingId(user.id)
    try {
      await activateUser(user.id)
    } catch (switchError) {
      setError(errorText(switchError))
      setSwitchingId(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleting || deletePending) {
      return
    }
    setDeletePending(true)
    try {
      const wasActive = deleting.id === activeUserId
      await deleteUser(deleting.id)
      setDeleting(null)
      if (wasActive) {
        window.location.reload()
      } else {
        await reload()
      }
    } catch (deleteError) {
      setError(errorText(deleteError))
      setDeleting(null)
    } finally {
      setDeletePending(false)
    }
  }

  return (
    <div className={siderCollapsed ? `${styles.page} ${styles.pageCollapsed}` : styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow={t('adminUsersEyebrow')}
          icon={<IconUsersOutline16 />}
          title={t('navUsers')}
          subtitle={t('adminUsersSubtitle')}
          actions={
            <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={openCreate}>
              <IconPlusOutline16 />
              {t('usersNew')}
            </button>
          }
        />

        <div className={`${styles.statGrid} ${styles.cols3}`}>
          <StatCard
            tone="brand"
            icon={<IconUsersOutline16 />}
            label={t('usersStatUsers')}
            value={users.length}
            unit={t('ollamaUnitCount')}
            caption={t('usersCaptionSpaces', { count: users.length })}
          />
          <StatCard
            tone="green"
            icon={<IconBubbleOutline16 />}
            label={t('usersStatSessions')}
            value={totalSessions}
            unit={t('ollamaUnitCount')}
            caption={t('usersCaptionSessions')}
          />
          <StatCard
            tone="amber"
            icon={<IconCheckOutline16 />}
            label={t('usersStatCurrent')}
            value={activeUser?.name ?? '—'}
            caption={t('usersCaptionSwitchHint')}
            compact
          />
        </div>

        <SectionHead icon={<IconUsersOutline16 />} title={t('usersAll')} count={users.length} />
        {error ? <p className={styles.formError}>{error}</p> : null}
        <div className={styles.rowList}>
          {users.map((user, index) => {
            const isActive = user.id === activeUserId
            const tone = AVATAR_TONES[index % AVATAR_TONES.length]
            const isAdminUser = user.role === 'admin'
            const canDelete = !isActive && users.length > 1 && !isAdminUser
            return (
              <div key={user.id} className={`${styles.rowCard} ${styles.userRow}`}>
                <span
                  className={styles.avatar}
                  style={{ '--tone': tone } as CSSProperties}
                  aria-hidden="true"
                >
                  {avatarChar(user.name)}
                </span>
                <div className={styles.rowMain}>
                  <div className={styles.rowName}>
                    {user.name}
                    <span className={isAdminUser ? styles.badgeRoleAdmin : styles.badgeRole}>
                      {isAdminUser ? t('usersRoleAdmin') : t('usersRoleMember')}
                    </span>
                    {isActive ? <span className={styles.badgeCurrent}>{t('usersCurrentBadge')}</span> : null}
                  </div>
                  <div className={styles.rowSub}>
                    {t('usersRowSub', {
                      date: formatDate(user.createdAt),
                      sessions: user.sessionCount ?? 0,
                      groups: user.groupCount ?? 0,
                    })}
                    {' · '}
                    {user.hasPassword ? t('usersPasswordStateSet') : t('usersPasswordStateUnset')}
                  </div>
                </div>
                <div className={styles.rowActions}>
                  {isActive ? null : (
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnSoft}`}
                      disabled={switchingId !== null}
                      onClick={() => void switchUser(user)}
                    >
                      {t('usersSwitch')}
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.btn}
                    onClick={() => openPassword(user)}
                  >
                    {t('usersPasswordSetBtn')}
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label={t('usersEdit')}
                    title={isAdminUser ? t('usersAdminProtected') : t('usersEdit')}
                    disabled={isAdminUser}
                    onClick={() => openRename(user)}
                  >
                    <IconEditOutline16 />
                  </button>
                  <button
                    type="button"
                    className={`${styles.iconBtn} ${styles.iconBtnDanger}`}
                    aria-label={canDelete ? t('usersDelete') : t('usersDeleteDisabled')}
                    title={canDelete ? t('usersDelete') : t('usersDeleteDisabled')}
                    disabled={!canDelete}
                    onClick={() => setDeleting(user)}
                  >
                    <IconTrashOutline16 />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
        <AdminLanSettings />
        <p className={styles.footnote}>{t('usersFootnote')}</p>
      </div>

      {editor ? (
        <Modal
          title={editor.mode === 'create' ? t('usersNewTitle') : t('usersRenameTitle')}
          closable
          onClose={() => {
            if (!saving) {
              setEditor(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={saving} onClick={() => setEditor(null)}>
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={saving || !name.trim()}
                onClick={() => void saveUser()}
              >
                {editor.mode === 'create' ? t('usersCreate') : t('save')}
              </Button>
            </>
          }
        >
          <label className={styles.fieldLabel} htmlFor="admin-user-name">
            {t('usersNameLabel')}
          </label>
          <input
            id="admin-user-name"
            className={styles.input}
            value={name}
            maxLength={24}
            placeholder={t('usersNamePlaceholder')}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                void saveUser()
              }
            }}
          />
          <div className={styles.formHint}>{t('usersNameHint')}</div>
          {editor.mode === 'create' ? (
            <>
              <label className={styles.fieldLabel} htmlFor="admin-user-password">
                {t('usersPasswordLabel')}（{t('usersPasswordOptional')}）
              </label>
              <input
                id="admin-user-password"
                className={styles.input}
                type="password"
                value={createPassword}
                maxLength={128}
                autoComplete="new-password"
                placeholder={t('usersPasswordPlaceholder')}
                onChange={(event) => setCreatePassword(event.target.value)}
              />
              <div className={styles.formHint}>{t('usersPasswordHint')}</div>
            </>
          ) : null}
          {formError ? <div className={styles.formError}>{formError}</div> : null}
        </Modal>
      ) : null}

      {passwordTarget ? (
        <Modal
          title={t('usersPasswordTitle', { name: passwordTarget.name })}
          closable
          onClose={() => {
            if (!passwordSaving) {
              setPasswordTarget(null)
              setPasswordError(null)
            }
          }}
          footer={
            <>
              <Button
                variant="outlined"
                disabled={passwordSaving}
                onClick={() => {
                  setPasswordTarget(null)
                  setPasswordError(null)
                }}
              >
                {t('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={passwordSaving || passwordValue.length < 3}
                onClick={() => void savePassword()}
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <label className={styles.fieldLabel} htmlFor="admin-user-password-new">
            {t('usersPasswordLabel')}
          </label>
          <input
            id="admin-user-password-new"
            className={styles.input}
            type="password"
            value={passwordValue}
            maxLength={128}
            autoComplete="new-password"
            placeholder={t('usersPasswordPlaceholder')}
            autoFocus
            onChange={(event) => setPasswordValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                void savePassword()
              }
            }}
          />
          <div className={styles.formHint}>{t('usersPasswordHint')}</div>
          {passwordError ? <div className={styles.formError}>{passwordError}</div> : null}
        </Modal>
      ) : null}

      {deleting ? (
        <Modal
          title={t('usersDeleteTitle')}
          onClose={() => {
            if (!deletePending) {
              setDeleting(null)
            }
          }}
          footer={
            <>
              <Button variant="outlined" disabled={deletePending} onClick={() => setDeleting(null)}>
                {t('cancel')}
              </Button>
              <Button variant="danger" disabled={deletePending} onClick={() => void confirmDelete()}>
                {t('delete')}
              </Button>
            </>
          }
        >
          {t('usersDeleteDesc', {
            name: deleting.name,
            sessions: deleting.sessionCount ?? 0,
            groups: deleting.groupCount ?? 0,
          })}
        </Modal>
      ) : null}
    </div>
  )
}


/** 等待服务器在新端口恢复响应；成功后跳转到新地址（同端口则刷新页面）。 */
const waitForServerReady = async (port: number, timeoutMs = 30000): Promise<void> => {
  const startedAt = Date.now()
  const base = `${window.location.protocol}//${window.location.hostname}:${port}`
  await new Promise((resolve) => window.setTimeout(resolve, 1500))
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 1500)
      try {
        await fetch(`${base}/api/health?t=${Date.now()}`, {
          mode: 'no-cors',
          cache: 'no-store',
          signal: controller.signal,
        })
      } finally {
        window.clearTimeout(timer)
      }
      if (port !== Number(window.location.port)) {
        window.location.href = `${base}/`
      } else {
        window.location.reload()
      }
      return
    } catch {
      await new Promise((resolve) => window.setTimeout(resolve, 800))
    }
  }
  throw new Error('wait-timeout')
}

/** 局域网访问：类似 Ollama 本地页的「启动中的网段 / 可用的网段」列表。 */
const AdminLanSettings = () => {
  const t = useTranslate()
  const [data, setData] = useState<LanPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ address: string } | null>(null)
  const [portInput, setPortInput] = useState('8000')
  const [portError, setPortError] = useState<string | null>(null)
  const [portSaving, setPortSaving] = useState(false)
  const {
    anchorRef: portAnchorRef,
    floatingRef: portFloatingRef,
    position: portPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(editing !== null, {
    side: 'bottom',
    align: 'end',
    offset: 8,
    measureKey: portError,
  })
  useDismiss(editing !== null, [portAnchorRef, portFloatingRef], () => {
    if (!portSaving) {
      setEditing(null)
      setPortError(null)
    }
  })

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const payload = await fetchLanConfig()
      setData(payload)
      setError(null)
    } catch (loadError) {
      setError(errorText(loadError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const config = data?.config
  const current = data?.current
  const actualActive = current?.host === '0.0.0.0' || current?.host === '::'
  const activeHost = config?.host || '0.0.0.0'
  const pendingRestart =
    Boolean(config?.enabled) &&
    (current?.port !== config?.port || current?.host !== '0.0.0.0')

  const available = useMemo(() => {
    const rows = [...(data?.interfaces ?? [])]
    const host = data?.config.host
    if (host && !rows.some((item) => item.address === host)) {
      rows.unshift({ address: host, label: host })
    }
    if (!rows.some((item) => item.address === '0.0.0.0')) {
      rows.push({ address: '0.0.0.0', label: t('lanAllInterfaces') })
    }
    return rows
  }, [data, t])

  const rowLabel = (address: string, label?: string) =>
    address === '0.0.0.0' ? t('lanAllInterfaces') : label && label !== address ? label : address

  const openWeb = (address?: string) => {
    if (!config) {
      return
    }
    const host = address && address !== '0.0.0.0' ? address : window.location.hostname || '127.0.0.1'
    const port = config.port
    window.open(`${window.location.protocol}//${host}:${port}/`, '_blank', 'noopener')
  }

  const restartAndWait = async (busyKey: string, nextConfig?: typeof config) => {
    if (!nextConfig && !config) {
      return
    }
    setBusy(busyKey)
    setError(null)
    setNotice(t('lanRestartingNotice'))
    try {
      if (nextConfig) {
        const saved = await saveLanConfig(nextConfig)
        setData((previous) =>
          previous ? { ...previous, config: saved.config, interfaces: saved.interfaces } : previous
        )
      }
      const result = await restartLanServer()
      await waitForServerReady(result.port)
    } catch (failure) {
      setBusy(null)
      setNotice(null)
      setError(
        failure instanceof Error && failure.message === 'wait-timeout'
          ? t('lanRestartTimeout')
          : errorText(failure)
      )
    }
  }

  const startRow = (address: string) => {
    if (!config || busy) {
      return
    }
    void restartAndWait(`start:${address}`, {
      enabled: true,
      host: address,
      port: config.port,
    })
  }

  const stopLan = () => {
    if (!config || busy) {
      return
    }
    void restartAndWait('stop', {
      enabled: false,
      host: config.host || '',
      port: config.port,
    })
  }

  const restartLan = () => {
    if (!config || busy) {
      return
    }
    void restartAndWait('restart')
  }

  const openPortEditor = (address: string, anchor: HTMLButtonElement | null) => {
    if (!config) {
      return
    }
    portAnchorRef.current = anchor
    setEditing({ address })
    setPortInput(String(config.port))
    setPortError(null)
  }

  const savePort = async () => {
    if (!config || !editing || portSaving) {
      return
    }
    const port = Number(portInput.trim())
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setPortError(t('lanPortInvalid'))
      return
    }
    setPortSaving(true)
    setPortError(null)
    try {
      const saved = await saveLanConfig({
        enabled: config.enabled,
        host: config.host || editing.address,
        port,
      })
      setData((previous) =>
        previous ? { ...previous, config: saved.config, interfaces: saved.interfaces } : previous
      )
      setEditing(null)
    } catch (failure) {
      setPortError(errorText(failure))
    } finally {
      setPortSaving(false)
    }
  }

  const portSummary = (address: string) =>
    t('lanPortSummary', { address, port: config?.port ?? 8000 })

  if (loading && !data) {
    return (
      <>
        <SectionHead icon={<IconGlobeLanguageOutline14 />} title={t('lanSectionTitle')} />
        <StateCard icon={<IconGlobeLanguageOutline14 />} title={t('lanLoading')} />
      </>
    )
  }

  if (!data || !config) {
    return (
      <>
        <SectionHead icon={<IconGlobeLanguageOutline14 />} title={t('lanSectionTitle')} />
        <StateCard
          icon={<IconGlobeLanguageOutline14 />}
          title={error ? error : t('lanLoading')}
          actions={
            <Button variant="outlined" size="s" onClick={() => void load()}>
              {t('retry')}
            </Button>
          }
        />
      </>
    )
  }

  return (
    <>
      <SectionHead
        icon={<IconGlobeLanguageOutline14 />}
        title={t('lanRunningSection')}
        count={actualActive ? 1 : 0}
      />
      {!actualActive ? (
        <StateCard
          icon={<IconGlobeLanguageOutline14 />}
          title={t('lanNoRunning')}
          text={t('lanNoRunningText')}
        />
      ) : (
        <div className={styles.rowList}>
          <div className={styles.rowCard}>
            <span className={`${styles.statusDot} ${styles.statusDotOn}`} />
            <div className={styles.rowMain}>
              <div className={styles.rowName}>
                {rowLabel(activeHost)}
                {pendingRestart ? <span className={styles.tag}>{t('lanPendingRestart')}</span> : null}
              </div>
              <div className={styles.rowSub}>
                {t('lanRunningSub', { port: current?.port ?? config.port })}
              </div>
            </div>
            <div className={styles.rowMeta}>
              <button
                type="button"
                className={`${styles.metaButton} ${styles.summaryAction}`}
                title={t('lanPortEditHint')}
                aria-label={t('lanPortEditHint')}
                onClick={(event) => openPortEditor(activeHost, event.currentTarget)}
              >
                <IconSettingsOutline16 />
                {portSummary(activeHost)}
              </button>
            </div>
            <div className={styles.rowActions}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnSoft}`}
                onClick={() => openWeb(activeHost)}
              >
                <IconRightUpOutline14 />
                {t('lanOpenWeb')}
              </button>
              <button
                type="button"
                className={styles.btn}
                disabled={busy !== null}
                onClick={() => void stopLan()}
              >
                {busy === 'stop' ? <span className={styles.spin}><IconRefreshOutline16 /></span> : <IconStopFill16 />}
                {busy === 'stop' ? t('lanStopping') : t('lanStop')}
              </button>
            </div>
          </div>
        </div>
      )}

      <SectionHead
        icon={<IconLinkOutline16 />}
        title={t('lanAvailableSection')}
        count={available.length}
      />
      {error ? <p className={styles.formError}>{error}</p> : null}
      {notice ? <p className={styles.formHint}>{notice}</p> : null}
      <div className={styles.rowList}>
        {available.map((item) => {
          const isActive = actualActive && item.address === activeHost
          const rowBusy = busy === `start:${item.address}` || (isActive && busy === 'restart')
          return (
            <div key={item.address} className={styles.rowCard}>
              <span className={`${styles.statusDot} ${isActive ? styles.statusDotOn : ''}`} />
              <div className={styles.rowMain}>
                <div className={styles.rowName}>
                  {rowLabel(item.address, item.label)}
                  {isActive ? (
                    <span className={`${styles.tag} ${styles.tagLocal}`}>{t('lanActiveTag')}</span>
                  ) : null}
                </div>
                <div className={styles.rowSub}>
                  {item.address === '0.0.0.0' ? t('lanAllInterfacesSub') : t('lanInterfaceSub')}
                </div>
              </div>
              <div className={styles.rowMeta}>
                <button
                  type="button"
                  className={`${styles.metaButton} ${styles.summaryAction}`}
                  title={t('lanPortEditHint')}
                  aria-label={t('lanPortEditHint')}
                  onClick={(event) => openPortEditor(item.address, event.currentTarget)}
                >
                  <IconSettingsOutline16 />
                  {portSummary(item.address)}
                </button>
              </div>
              <div className={styles.rowActions}>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnSoft}`}
                  disabled={!isActive}
                  title={isActive ? t('lanOpenWeb') : t('lanStartFirst')}
                  onClick={() => openWeb(item.address)}
                >
                  <IconRightUpOutline14 />
                  {t('lanOpenWeb')}
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  disabled={busy !== null}
                  onClick={() => {
                    if (isActive) {
                      restartLan()
                    } else {
                      startRow(item.address)
                    }
                  }}
                >
                  {rowBusy ? (
                    <span className={styles.spin}><IconRefreshOutline16 /></span>
                  ) : isActive ? (
                    <IconRefreshOutline16 />
                  ) : (
                    <IconPlayMediaOutline16 />
                  )}
                  {rowBusy
                    ? isActive
                      ? t('lanRestarting')
                      : t('lanStarting')
                    : isActive
                      ? t('lanRestart')
                      : t('lanStart')}
                </button>
              </div>
            </div>
          )
        })}
      </div>
      <p className={styles.footnote}>{t('lanSectionDescV2')}</p>

      {editing
        ? createPortal(
            <div
              ref={portFloatingRef}
              className={styles.paramPopover}
              style={portPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
            >
              <div className={styles.popFields}>
                <div className={styles.popField}>
                  <span className={styles.popLabelRow}>
                    <span className={styles.popLabel}>{t('lanPortLabel')}</span>
                    <span className={styles.popRange}>{t('lanPortRange')}</span>
                  </span>
                  <input
                    className={`${styles.popInput} ${portError ? styles.popInvalid : ''}`}
                    value={portInput}
                    inputMode="numeric"
                    spellCheck={false}
                    autoFocus
                    aria-invalid={Boolean(portError)}
                    onChange={(event) => {
                      setPortInput(event.target.value)
                      setPortError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        void savePort()
                      }
                    }}
                  />
                  <p className={styles.toolDesc}>
                    {t('lanPortPopoverHint', { address: editing.address })}
                  </p>
                </div>
              </div>
              {portError ? <div className={styles.popError}>{portError}</div> : null}
              <div className={styles.popFooter}>
                <button
                  type="button"
                  className={styles.popReset}
                  onClick={() => {
                    setPortInput(String(config.port))
                    setPortError(null)
                  }}
                >
                  {t('resetParameters')}
                </button>
                <button
                  type="button"
                  className={styles.popPrimary}
                  disabled={portSaving}
                  onClick={() => void savePort()}
                >
                  {portSaving ? t('lanSaving') : t('save')}
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  )
}
