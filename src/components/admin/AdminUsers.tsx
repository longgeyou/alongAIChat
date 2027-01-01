import { useCallback, useEffect, useState, type CSSProperties } from 'react'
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
  IconPlusOutline16,
  IconTrashOutline16,
  IconUsersOutline16,
} from '../base/icons.js'
import { Modal } from '../base/Modal.js'
import { fetchLanConfig, saveLanConfig, type LanPayload } from '../../services/lan.js'
import { PageHeader, SectionHead, StatCard } from './AdminCommon.js'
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
    if (passwordValue.length < 4) {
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
                disabled={passwordSaving || passwordValue.length < 4}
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


/** 局域网访问设置：启用/关闭、网卡地址（IPv4）与端口，保存后需重启服务生效。 */
const AdminLanSettings = () => {
  const t = useTranslate()
  const [data, setData] = useState<LanPayload | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [host, setHost] = useState('')
  const [port, setPort] = useState('8000')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void fetchLanConfig()
      .then((payload) => {
        if (cancelled) {
          return
        }
        setData(payload)
        setEnabled(payload.config.enabled)
        setHost(payload.config.host || payload.interfaces[0]?.address || '0.0.0.0')
        setPort(String(payload.config.port))
        setError(null)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(errorText(loadError))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const save = async () => {
    if (saving) {
      return
    }
    const portNumber = Number(port)
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      setError(t('lanPortInvalid'))
      return
    }
    if (enabled && !host.trim()) {
      setError(t('lanHostRequired'))
      return
    }
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      const result = await saveLanConfig({ enabled, host: host.trim() || '0.0.0.0', port: portNumber })
      setData((previous) => (previous ? { ...previous, config: result.config } : previous))
      setSaved(true)
    } catch (saveError) {
      setError(errorText(saveError))
    } finally {
      setSaving(false)
    }
  }

  const addresses = (data?.interfaces ?? []).map((item) => item.address)

  return (
    <>
      <SectionHead icon={<IconGlobeLanguageOutline14 />} title={t('lanSectionTitle')} />
      <div className={`${styles.card} ${styles.cardPad}`}>
        <p className={styles.formHint}>{t('lanSectionDesc')}</p>
        {loading ? null : (
          <>
            <div className={styles.lanRow}>
              <span className={styles.fieldLabel}>{t('lanEnableLabel')}</span>
              <div className={styles.lanControl}>
                <button
                  type="button"
                  aria-pressed={enabled}
                  className={`${styles.btn} ${enabled ? styles.btnPrimary : styles.btnSoft}`}
                  onClick={() => {
                    setEnabled((value) => !value)
                    setSaved(false)
                  }}
                >
                  {enabled ? t('lanEnabledStatus') : t('lanDisabledStatus')}
                </button>
              </div>
            </div>
            <div className={styles.lanRow}>
              <label className={styles.fieldLabel} htmlFor="lan-host">
                {t('lanHostLabel')}
              </label>
              <div className={styles.lanControl}>
                <select
                  id="lan-host"
                  className={styles.dataSelect}
                  value={host}
                  disabled={!enabled}
                  onChange={(event) => {
                    setHost(event.target.value)
                    setSaved(false)
                  }}
                >
                  {addresses.map((address) => (
                    <option key={address} value={address}>
                      {address}
                    </option>
                  ))}
                  {host && host !== '0.0.0.0' && !addresses.includes(host) ? (
                    <option value={host}>{host}</option>
                  ) : null}
                  <option value="0.0.0.0">{t('lanHostAll')}</option>
                </select>
              </div>
            </div>
            <div className={styles.lanRow}>
              <label className={styles.fieldLabel} htmlFor="lan-port">
                {t('lanPortLabel')}
              </label>
              <div className={styles.lanControl}>
                <input
                  id="lan-port"
                  className={styles.input}
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  disabled={!enabled}
                  onChange={(event) => {
                    setPort(event.target.value)
                    setSaved(false)
                  }}
                />
              </div>
            </div>
            <div className={styles.lanFooter}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={saving}
                onClick={() => void save()}
              >
                {saving ? t('lanSaving') : t('lanSave')}
              </button>
              {saved ? <span className={styles.lanSaved}>{t('lanSavedHint')}</span> : null}
            </div>
            {error ? <p className={styles.formError}>{error}</p> : null}
            {data ? (
              <p className={styles.formHint}>
                {t('lanCurrentHint', {
                  host: data.current.host,
                  port: String(data.current.port),
                })}
              </p>
            ) : null}
          </>
        )}
        {loading && error ? <p className={styles.formError}>{error}</p> : null}
      </div>
    </>
  )
}
