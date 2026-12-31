import clsx from 'clsx'
import type { ReactNode } from 'react'
import styles from './Admin.module.css'

export type AdminTone = 'brand' | 'green' | 'violet' | 'amber' | 'red'

const TONE_CLASS: Record<AdminTone, string> = {
  brand: styles.toneBrand,
  green: styles.toneGreen,
  violet: styles.toneViolet,
  amber: styles.toneAmber,
  red: styles.toneRed,
}

/** 管理页头部：路径小标 + 图标块 + 标题 + 说明 + 右侧操作 */
export const PageHeader = ({
  eyebrow,
  icon,
  title,
  subtitle,
  actions,
}: {
  eyebrow: string
  icon: ReactNode
  title: string
  subtitle: string
  actions?: ReactNode
}) => (
  <header className={styles.head}>
    <div>
      <div className={styles.eyebrow}>{eyebrow}</div>
      <div className={styles.titleRow}>
        <span className={styles.titleIcon}>{icon}</span>
        <h1 className={styles.title}>{title}</h1>
      </div>
      <p className={styles.sub}>{subtitle}</p>
    </div>
    {actions ? <div className={styles.headActions}>{actions}</div> : null}
  </header>
)

/** 概览卡：柔和同色系底色 + 大数字 + 右上角图标块 */
export const StatCard = ({
  tone = 'brand',
  icon,
  label,
  value,
  unit,
  caption,
  compact = false,
}: {
  tone?: AdminTone
  icon: ReactNode
  label: string
  value: ReactNode
  unit?: string
  caption?: ReactNode
  compact?: boolean
}) => (
  <div className={clsx(styles.stat, TONE_CLASS[tone])}>
    <span className={styles.statIcon}>{icon}</span>
    <div className={styles.statLabel}>{label}</div>
    <div className={clsx(styles.statValue, compact && styles.statValueCompact)}>
      {value}
      {unit ? <small>{unit}</small> : null}
    </div>
    {caption ? <div className={styles.statCaption}>{caption}</div> : null}
  </div>
)

/** 分区标题 + 数量胶囊 + 右侧工具 */
export const SectionHead = ({
  icon,
  title,
  count,
  children,
}: {
  icon?: ReactNode
  title: string
  count?: number
  children?: ReactNode
}) => (
  <div className={styles.sectionHead}>
    <div className={styles.sectionTitle}>
      {icon}
      {title}
      {count !== undefined ? <span className={styles.countBadge}>{count}</span> : null}
    </div>
    {children ? <div className={styles.sectionTools}>{children}</div> : null}
  </div>
)

/** 空白 / 离线 / 加载时的居中提示卡片 */
export const StateCard = ({
  icon,
  title,
  text,
  actions,
}: {
  icon?: ReactNode
  title: string
  text?: string
  actions?: ReactNode
}) => (
  <div className={styles.stateCard}>
    {icon ? <span className={styles.stateIcon}>{icon}</span> : null}
    <div className={styles.stateTitle}>{title}</div>
    {text ? <div className={styles.stateText}>{text}</div> : null}
    {actions ? <div className={styles.stateActions}>{actions}</div> : null}
  </div>
)

/** 字节数 → GB / MB / KB */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB'
  }
  const gb = bytes / 1024 ** 3
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`
  }
  const mb = bytes / 1024 ** 2
  if (mb >= 1) {
    return `${Math.round(mb)} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 相对时间：刚刚 / 5 分钟前 / 2 小时前 / 3 天前 */
export const formatRelative = (input: string | number | null | undefined, locale: string): string => {
  if (input === null || input === undefined) {
    return '—'
  }
  const value = typeof input === 'number' ? input : Date.parse(input)
  if (!Number.isFinite(value)) {
    return '—'
  }
  const diff = Math.max(0, Date.now() - value)
  const zh = locale.toLowerCase().startsWith('zh')
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) {
    return zh ? '刚刚' : 'just now'
  }
  if (diff < hour) {
    const n = Math.floor(diff / minute)
    return zh ? `${n} 分钟前` : `${n}m ago`
  }
  if (diff < day) {
    const n = Math.floor(diff / hour)
    return zh ? `${n} 小时前` : `${n}h ago`
  }
  const n = Math.floor(diff / day)
  return zh ? `${n} 天前` : `${n}d ago`
}

/** 毫秒时长：2.4 秒 / 1 分 05 秒 */
export const formatSeconds = (ms: number | null | undefined, locale: string): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return '—'
  }
  const zh = locale.toLowerCase().startsWith('zh')
  const total = ms / 1000
  if (total < 60) {
    return `${total.toFixed(1)}${zh ? ' 秒' : 's'}`
  }
  const minutes = Math.floor(total / 60)
  const seconds = Math.round(total % 60)
  return zh ? `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒` : `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

/** 运行时长：2 小时 14 分 */
export const formatUptime = (seconds: number, locale: string): string => {
  const zh = locale.toLowerCase().startsWith('zh')
  const safe = Math.max(0, Math.floor(seconds || 0))
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  if (zh) {
    if (hours > 0) {
      return `${hours} 小时 ${minutes} 分`
    }
    if (minutes > 0) {
      return `${minutes} 分 ${secs} 秒`
    }
    return `${secs} 秒`
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`
  }
  return `${secs}s`
}

/** 1234567 → 1.23M / 12.3k */
export const compactNumber = (value: number): string => {
  const abs = Math.abs(value)
  if (abs >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`
  }
  if (abs >= 1000) {
    const k = value / 1000
    return `${k >= 100 ? Math.round(k) : k.toFixed(1)}k`
  }
  return String(Math.round(value))
}
