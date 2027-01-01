import { useState, type FormEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { errorText } from '../../services/backend.js'
import { loginWithPassword } from '../../services/auth.js'
import styles from './LoginPage.module.css'

/** 局域网访问的登录页：用户名 + 密码；登录成功后写入 HttpOnly Cookie 并刷新进入应用。 */
export const LoginPage = () => {
  const t = useTranslate()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) {
      return
    }
    if (!username.trim() || !password) {
      setError(t('authLoginRequired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await loginWithPassword(username.trim(), password)
      window.location.reload()
    } catch (loginError) {
      setError(errorText(loginError))
      setBusy(false)
    }
  }

  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={(event) => void submit(event)}>
        <div className={styles.brand}>
          <span className={styles.dot} aria-hidden="true" />
          alongAIChat
        </div>
        <div className={styles.title}>{t('authLoginTitle')}</div>
        <div className={styles.subtitle}>{t('authLoginSubtitle')}</div>
        <label className={styles.field}>
          <span className={styles.label}>{t('authUsername')}</span>
          <input
            className={styles.input}
            value={username}
            autoComplete="username"
            autoFocus
            spellCheck={false}
            onChange={(event) => setUsername(event.target.value)}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>{t('authPassword')}</span>
          <input
            className={styles.input}
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error ? (
          <div className={styles.error} role="alert">
            {error}
          </div>
        ) : null}
        <button type="submit" className={styles.button} disabled={busy}>
          {busy ? t('authLoggingIn') : t('authLogin')}
        </button>
      </form>
    </div>
  )
}
