import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { apiFetch, errorText } from '../../services/backend.js'
import { formatCost } from '../../services/billing.js'
import { Button } from '../base/Button.js'
import {
  IconBubbleOutline16,
  IconChartOutline16,
  IconChipOutline16,
  IconPulseOutline16,
  IconRefreshOutline16,
  IconUsersOutline16,
} from '../base/icons.js'
import {
  PageHeader,
  StateCard,
  StatCard,
  compactNumber,
} from './AdminCommon.js'
import { useLocale } from './useLocale.js'
import styles from './Admin.module.css'

type StatsResponse = {
  days: number
  totals: {
    users: number
    sessions: number
    calls: number
    tokens: number
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    deepseekCalls: number
    ollamaCalls: number
  }
  daily: { date: string; label: string; calls: number; tokens: number }[]
  models: { model: string; provider: string; calls: number; tokens: number }[]
  users: { userId: string; name: string; sessions: number; calls: number; tokens: number; cost: number }[]
  billing: { total: number; hitCost: number; missCost: number; outputCost: number }
}

const RANGES = [
  { value: 7, key: 'statsRange7' },
  { value: 30, key: 'statsRange30' },
  { value: 0, key: 'statsRangeAll' },
] as const

const AVATAR_TONES = [
  'var(--dsw-alias-brand-primary)',
  '#7c5cf0',
  '#16a34a',
  '#d97706',
  '#ec4899',
]

const avatarChar = (name: string) => Array.from(name.trim())[0] ?? '?'
const EMPTY_DAILY: StatsResponse['daily'] = []
const EMPTY_MODELS: StatsResponse['models'] = []

/** 统计：用户、会话、模型调用、Token 用量与计费概览 */
export const AdminStats = ({ siderCollapsed = false }: { siderCollapsed?: boolean }) => {
  const t = useTranslate()
  const locale = useLocale()
  const [days, setDays] = useState(30)
  const [data, setData] = useState<StatsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (range: number) => {
    setLoading(true)
    try {
      const result = await apiFetch<StatsResponse>(`/api/stats?days=${range}`)
      setData(result)
      setError(null)
    } catch (loadError) {
      setError(errorText(loadError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(days)
  }, [days, load])

  const totals = data?.totals
  const rangeLabel = days > 0 ? t('statsDaysRange', { days }) : t('statsAllRange')

  const daily = data?.daily ?? EMPTY_DAILY
  const maxCalls = useMemo(() => Math.max(1, ...daily.map((item) => item.calls)), [daily])
  const models = data?.models ?? EMPTY_MODELS
  const maxModelCalls = useMemo(() => Math.max(1, ...models.map((item) => item.calls)), [models])

  return (
    <div className={siderCollapsed ? `${styles.page} ${styles.pageCollapsed}` : styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow={t('adminStatsEyebrow')}
          icon={<IconChartOutline16 />}
          title={t('navStats')}
          subtitle={t('adminStatsSubtitle')}
          actions={
            <>
              <div className={styles.seg} role="group" aria-label={t('statsRangeLabel')}>
                {RANGES.map((range) => (
                  <button
                    key={range.value}
                    type="button"
                    className={days === range.value ? styles.segActive : undefined}
                    onClick={() => setDays(range.value)}
                  >
                    {t(range.key)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={styles.iconBtn}
                aria-label={t('ollamaRefresh')}
                title={t('ollamaRefresh')}
                onClick={() => void load(days)}
              >
                <IconRefreshOutline16 />
              </button>
            </>
          }
        />

        {loading && !data ? (
          <StateCard icon={<IconChartOutline16 />} title={t('statsLoading')} />
        ) : error && !data ? (
          <StateCard
            icon={<IconChartOutline16 />}
            title={t('statsLoadFailed')}
            text={error}
            actions={
              <Button variant="primary" size="s" onClick={() => void load(days)}>
                {t('retry')}
              </Button>
            }
          />
        ) : data && totals ? (
          <>
            <div className={`${styles.statGrid} ${styles.cols4}`}>
              <StatCard
                tone="brand"
                icon={<IconUsersOutline16 />}
                label={t('statsUsers')}
                value={totals.users}
                unit={t('ollamaUnitCount')}
                caption={t('statsCaptionUsers')}
              />
              <StatCard
                tone="green"
                icon={<IconBubbleOutline16 />}
                label={t('statsSessions')}
                value={totals.sessions}
                unit={t('ollamaUnitCount')}
                caption={t('statsCaptionSessions')}
              />
              <StatCard
                tone="violet"
                icon={<IconPulseOutline16 />}
                label={t('statsCalls')}
                value={totals.calls}
                unit={t('statsUnitTimes')}
                caption={t('statsCaptionCalls', {
                  deepseek: totals.deepseekCalls,
                  ollama: totals.ollamaCalls,
                })}
              />
              <StatCard
                tone="amber"
                icon={<IconChipOutline16 />}
                label={t('statsTokens')}
                value={compactNumber(totals.tokens)}
                caption={t('statsCaptionTokens', {
                  input: compactNumber(totals.input),
                  output: compactNumber(totals.output),
                })}
              />
            </div>

            <div className={`${styles.grid2} ${styles.grid2Wide}`}>
              <div className={`${styles.card} ${styles.cardPad}`}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.cardTitle}>{t('statsDailyTitle')}</div>
                    <div className={styles.cardSub}>
                      {t('statsDailySubtitle', { count: daily.reduce((sum, item) => sum + item.calls, 0) })}
                    </div>
                  </div>
                  <span className={styles.tag}>{t('providerDeepseek')} + {t('providerOllama')}</span>
                </div>
                <svg
                  className={styles.chart}
                  viewBox="0 0 620 150"
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={t('statsDailyTitle')}
                >
                  <defs>
                    <linearGradient id="adminBarGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor="var(--dsw-alias-brand-primary)" stopOpacity="0.92" />
                      <stop offset="1" stopColor="var(--dsw-alias-brand-primary)" stopOpacity="0.38" />
                    </linearGradient>
                  </defs>
                  <g stroke="var(--dsw-alias-border-l2)" strokeWidth="1" fill="none">
                    <line x1="0" y1="140" x2="620" y2="140" />
                    <line x1="0" y1="96" x2="620" y2="96" strokeDasharray="3 6" />
                    <line x1="0" y1="52" x2="620" y2="52" strokeDasharray="3 6" />
                  </g>
                  <g fill="url(#adminBarGrad)">
                    {daily.map((item, index) => {
                      const slot = 620 / Math.max(1, daily.length)
                      const barWidth = Math.min(24, slot * 0.62)
                      const height = item.calls > 0 ? Math.max(4, (item.calls / maxCalls) * 118) : 0
                      const x = index * slot + (slot - barWidth) / 2
                      return (
                        <rect
                          key={item.date}
                          x={x}
                          y={140 - height}
                          width={barWidth}
                          height={height}
                          rx={Math.min(7, Math.max(2, height / 2))}
                        >
                          <title>{`${item.date} · ${t('statsCallsMeta', { calls: item.calls })}`}</title>
                        </rect>
                      )
                    })}
                  </g>
                </svg>
                <div className={styles.chartAxis}>
                  {[0, 3, 6, 9, daily.length - 1]
                    .filter((index, position, list) => index >= 0 && index < daily.length && list.indexOf(index) === position)
                    .map((index) => (
                      <span key={index}>{daily[index]?.label}</span>
                    ))}
                </div>
              </div>

              <div className={`${styles.card} ${styles.cardPad}`}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.cardTitle}>{t('statsModelRank')}</div>
                    <div className={styles.cardSub}>{t('statsModelRankSub')}</div>
                  </div>
                </div>
                {models.length === 0 ? (
                  <div className={styles.formHint}>{t('statsNoData')}</div>
                ) : (
                  <div className={styles.rankList}>
                    {models.slice(0, 6).map((item) => (
                      <div key={`${item.provider}:${item.model}`}>
                        <div className={styles.rankTop}>
                          <span className={styles.rankName}>
                            <span className={styles.rankNameText}>{item.model}</span>
                            <span
                              className={`${styles.tag} ${
                                item.provider === 'ollama' ? styles.tagLocal : ''
                              }`}
                            >
                              {item.provider === 'ollama' ? t('providerOllama') : t('providerDeepseek')}
                            </span>
                          </span>
                          <span className={styles.rankMeta}>
                            {t('statsModelMeta', {
                              calls: item.calls,
                              tokens: compactNumber(item.tokens),
                            })}
                          </span>
                        </div>
                        <div className={styles.rankTrack}>
                          <div
                            className={styles.rankFill}
                            style={{ width: `${Math.max(4, (item.calls / maxModelCalls) * 100)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className={`${styles.grid2} ${styles.grid2Right}`}>
              <div className={`${styles.card} ${styles.cardPad}`}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.cardTitle}>{t('statsByUser')}</div>
                    <div className={styles.cardSub}>{t('statsByUserSub', { range: rangeLabel })}</div>
                  </div>
                </div>
                <div className={styles.miniTable}>
                  <div className={`${styles.miniRow} ${styles.miniRowHead}`}>
                    <span>{t('statsColUser')}</span>
                    <span>{t('statsColSessions')}</span>
                    <span>{t('statsColCalls')}</span>
                    <span>{t('statsColTokens')}</span>
                  </div>
                  {data.users.map((user, index) => (
                    <div key={user.userId} className={styles.miniRow}>
                      <span className={styles.miniUser}>
                        <span
                          className={`${styles.avatar} ${styles.avatarSmall}`}
                          style={{ '--tone': AVATAR_TONES[index % AVATAR_TONES.length] } as CSSProperties}
                          aria-hidden="true"
                        >
                          {avatarChar(user.name)}
                        </span>
                        <span className={styles.miniUserName}>{user.name}</span>
                      </span>
                      <span>{user.sessions}</span>
                      <span>{user.calls}</span>
                      <span>{compactNumber(user.tokens)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className={`${styles.card} ${styles.cardPad}`}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.cardTitle}>{t('statsBillingTitle')}</div>
                    <div className={styles.cardSub}>{t('statsBillingSub', { range: rangeLabel })}</div>
                  </div>
                  <span className={styles.tag}>{t('statsCurrencyTag')}</span>
                </div>
                <div className={styles.billingAmount}>{formatCost(data.billing.total, locale)}</div>
                <div className={styles.billRow}>
                  <span>{t('statsCacheHitCost')}</span>
                  <b>{formatCost(data.billing.hitCost, locale)}</b>
                </div>
                <div className={styles.billRow}>
                  <span>{t('statsCacheMissCost')}</span>
                  <b>{formatCost(data.billing.missCost, locale)}</b>
                </div>
                <div className={styles.billRow}>
                  <span>{t('statsOutputCost')}</span>
                  <b>{formatCost(data.billing.outputCost, locale)}</b>
                </div>
                <div className={styles.billNote}>
                  <span className={styles.dot} />
                  {t('statsBillingNote')}
                </div>
              </div>
            </div>
            {error ? <p className={styles.formError}>{error}</p> : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
