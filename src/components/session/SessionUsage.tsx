import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import {
  costForMessage,
  formatCost,
  formatTokens,
  getUsageTokens,
  useBilling,
} from '../../services/billing.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { buildReplyView } from '../../services/chat/view.js'
import type { Session } from '../../services/chat/types.js'
import { fetchOllamaOverview } from '../../services/ollama.js'
import { useSettings } from '../../services/settings.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import {
  IconCoinOutline16,
  IconGaugeOutline16,
  IconUsageOutline16,
} from '../base/icons.js'
import styles from './SessionView.module.css'

const CONTEXT_WINDOW = 1_000_000
const DEFAULT_OLLAMA_CONTEXT = 4096
const SYSTEM_PROMPT_TOKENS = 16
const TOOL_DEFINITION_TOKENS = 1_600

const pad2 = (value: number) => String(value).padStart(2, '0')

/** 上下文已用圆环：底环为总量，实色弧为已用比例（0%～100%） */
const ContextRing = ({ percent }: { percent: number }) => {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  const radius = 5.7
  const circumference = 2 * Math.PI * radius
  const used = (clamped / 100) * circumference
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r={radius} stroke="currentColor" strokeWidth="1.4" opacity="0.28" />
      {clamped > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={radius}
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray={`${used} ${Math.max(0, circumference - used)}`}
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </svg>
  )
}

const StatItem = ({
  trigger,
  ariaLabel,
  children,
}: {
  trigger: ReactNode
  ariaLabel: string
  children: ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { side: 'top', align: 'start', offset: 8, minSpace: 160 })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={styles.statButton}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {trigger}
      </button>
      {open
        ? createPortal(
            <div
              ref={floatingRef}
              className={styles.statPopover}
              style={position ?? { top: 0, left: 0, visibility: 'hidden' }}
              role="dialog"
              aria-label={ariaLabel}
            >
              {children}
            </div>,
            document.body
          )
        : null}
    </>
  )
}

/** 输入框下方：会话统计、Token 用量、上下文已用与计费统计，点击展开对应明细。 */
export const SessionUsage = ({ session }: { session: Session }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const provider = useSettings((state) => state.provider)
  const ollamaModel = useSettings((state) => state.ollamaModel)
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const schedule = useBilling((state) => state.schedule)
  const [ollamaContext, setOllamaContext] = useState<number | null>(null)

  useEffect(() => {
    if (provider !== 'ollama' || !ollamaModel) {
      setOllamaContext(null)
      return
    }
    let cancelled = false
    const load = () => {
      void fetchOllamaOverview()
        .then((overview) => {
          if (cancelled) {
            return
          }
          const info =
            overview.models.find((item) => item.name === ollamaModel) ??
            overview.running.find((item) => item.name === ollamaModel)
          const numCtx = info?.settings?.numCtx ?? overview.defaults?.numCtx ?? DEFAULT_OLLAMA_CONTEXT
          setOllamaContext(numCtx > 0 ? numCtx : DEFAULT_OLLAMA_CONTEXT)
        })
        .catch(() => {
          if (!cancelled) {
            setOllamaContext((previous) => previous ?? DEFAULT_OLLAMA_CONTEXT)
          }
        })
    }
    load()
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        load()
      }
    }, 5000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [provider, ollamaModel])

  const data = useMemo(() => {
    const messages = getVisibleMessages(session)
    let rounds = 0
    let steps = 0
    let answers = 0
    let input = 0
    let cacheRead = 0
    let cacheWrite = 0
    let output = 0
    let billable = false
    let billingInput = 0
    let billingCacheRead = 0
    let billingCacheWrite = 0
    let billingOutput = 0
    let billingCost = 0
    let billingHitCost = 0
    let billingMissCost = 0
    let billingOutputCost = 0
    let totalMs = 0
    let hasTotalTiming = false
    let tpsOutputTokens = 0
    let tpsTimeMs = 0
    let ttftSum = 0
    let ttftCount = 0
    let lastContextTokens = 0
    let lastSearch = false

    for (const message of messages) {
      if (message.role === 'user') {
        rounds += 1
        continue
      }
      answers += 1
      const view = buildReplyView(message, false)
      steps += 1 + view.steps.filter((step) => step.type !== 'thinking' && step.type !== 'text').length
      const replyMs =
        message.finishedAt !== undefined && message.finishedAt > message.createdAt
          ? message.finishedAt - message.createdAt
          : null
      let thinkingMs = 0
      let earliestTokenAt: number | null =
        typeof message.firstTokenAt === 'number' && message.firstTokenAt > 0
          ? message.firstTokenAt
          : null
      for (const block of message.blocks) {
        if (block.type !== 'thinking') {
          continue
        }
        let duration: number | null = null
        if (block.elapsedSeconds !== undefined) {
          duration = block.elapsedSeconds * 1000
        } else if (block.startedAt !== undefined) {
          duration = Math.max(0, (block.endedAt ?? message.createdAt) - block.startedAt)
        }
        if (duration !== null && duration > 0) {
          thinkingMs += duration
        }
        if (block.startedAt !== undefined) {
          earliestTokenAt =
            earliestTokenAt === null ? block.startedAt : Math.min(earliestTokenAt, block.startedAt)
        }
      }
      const messageMs = replyMs ?? thinkingMs
      const settled = message.status !== 'pending' && message.status !== 'streaming'
      if (message.usage && settled) {
        const tokens = getUsageTokens(message.usage)
        input += tokens.input
        cacheRead += tokens.cacheRead
        cacheWrite += tokens.cacheWrite
        output += tokens.output
        if (tokens.total > 0) {
          lastContextTokens = tokens.total
          // 用时、TTFT、TPS 统一只统计有有效用量的已结束回复
          if (messageMs > 0) {
            totalMs += messageMs
            hasTotalTiming = true
          }
          if (earliestTokenAt !== null) {
            const ttft = earliestTokenAt - message.createdAt
            if (ttft >= 0) {
              ttftSum += ttft
              ttftCount += 1
            }
          }
          if (tokens.output > 0) {
            let pureMs: number | null = null
            if (typeof message.generationMs === 'number' && message.generationMs > 0) {
              pureMs = message.generationMs
            } else if (
              earliestTokenAt !== null &&
              message.finishedAt !== undefined &&
              message.finishedAt > earliestTokenAt
            ) {
              pureMs = message.finishedAt - earliestTokenAt
            } else if (replyMs !== null && replyMs > 0) {
              // 旧数据没有首 token 时间，退回整轮耗时，避免丢失历史统计
              pureMs = replyMs
            }
            if (pureMs !== null && pureMs > 0) {
              tpsOutputTokens += tokens.output
              tpsTimeMs += pureMs
            }
          }
        }
        // 本地 Ollama 模型不计入计费统计（既不统计花费，也不统计 token）
        if (message.provider !== 'ollama') {
          billable = true
          billingInput += tokens.input
          billingCacheRead += tokens.cacheRead
          billingCacheWrite += tokens.cacheWrite
          billingOutput += tokens.output
          const breakdown = costForMessage(message, { prices, periodMode, schedule })
          if (breakdown) {
            billingCost += breakdown.total
            billingHitCost += breakdown.hitCost
            billingMissCost += breakdown.missCost
            billingOutputCost += breakdown.outputCost
          }
        }
      }
      lastSearch = message.search === true
    }

    const tokens = input + cacheRead + cacheWrite + output
    const promptTokens = input + cacheRead + cacheWrite
    const hitRate = promptTokens > 0 ? cacheRead / promptTokens : null
    const tps = tpsTimeMs > 0 ? tpsOutputTokens / (tpsTimeMs / 1000) : null
    const ttft = ttftCount > 0 ? ttftSum / ttftCount : null
    return {
      answers,
      rounds,
      steps,
      input,
      cacheRead,
      cacheWrite,
      output,
      tokens,
      hitRate,
      billable,
      billingInput,
      billingCacheRead,
      billingCacheWrite,
      billingOutput,
      billingCost,
      billingHitCost,
      billingMissCost,
      billingOutputCost,
      totalMs,
      hasTotalTiming,
      tps,
      ttft,
      lastContextTokens,
      lastSearch,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, prices, periodMode, schedule])

  if (data.answers === 0) {
    return null
  }

  const durationText = (ms: number | null) => {
    if (ms === null || ms <= 0) {
      return '—'
    }
    const totalSeconds = ms / 1000
    if (totalSeconds >= 60) {
      const minutes = Math.floor(totalSeconds / 60)
      const seconds = Math.round(totalSeconds % 60)
      return `${minutes}${t('sessionMinutes')}${pad2(seconds)}${t('sessionSeconds')}`
    }
    return `${totalSeconds.toFixed(1)}${t('sessionSeconds')}`
  }

  const compactTokens = (value: number) => formatTokens(value, locale).toUpperCase()
  const compactPercent = (value: number | null) => {
    if (value === null || !Number.isFinite(value)) {
      return '—'
    }
    const percent = value * 100
    return `${Number.isInteger(Math.round(percent * 10) / 10) ? Math.round(percent) : percent.toFixed(1)}%`
  }
  const isLocal = provider === 'ollama'
  const contextWindow = isLocal ? (ollamaContext ?? DEFAULT_OLLAMA_CONTEXT) : CONTEXT_WINDOW
  const systemTokens =
    data.lastContextTokens > 0 ? Math.min(SYSTEM_PROMPT_TOKENS, data.lastContextTokens) : 0
  const toolTokens =
    data.lastContextTokens > 0 && data.lastSearch
      ? Math.min(TOOL_DEFINITION_TOKENS, Math.max(0, data.lastContextTokens - systemTokens))
      : 0
  const conversationTokens = Math.max(0, data.lastContextTokens - systemTokens - toolTokens)
  const contextPercent = contextWindow > 0 ? (data.lastContextTokens / contextWindow) * 100 : 0
  const contextWidth = (value: number) =>
    data.lastContextTokens > 0 && contextWindow > 0
      ? `${Math.max((value / contextWindow) * 100, value > 0 ? 0.35 : 0)}%`
      : '0%'
  const tpsText = data.tps !== null ? `${Math.round(data.tps)} tok/s` : '— tok/s'
  const statsSummary = `${data.rounds} ${t('sessionRoundsUnit')} ${data.steps} ${t('sessionStepsUnit')} · ${tpsText}`
  const tokensSummary = `${compactTokens(data.tokens)} tok · ${t('sessionCacheHit')} ${compactPercent(data.hitRate)}`
  const contextSummary = `${Math.round(contextPercent)}%`
  const billingSummary = formatCost(data.billingCost, locale)
  const billingPlain = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(data.billingCost)

  return (
    <div className={styles.sessionUsage}>
      <StatItem
        ariaLabel={t('sessionStatsLabel')}
        trigger={
          <>
            <span className={styles.statIcon}>
              <IconGaugeOutline16 />
            </span>
            <span>{statsSummary}</span>
          </>
        }
      >
        <div className={styles.statCard}>
          <div className={styles.statCardHead}>
            <span>{t('sessionStatsLabel')}</span>
            <span>
              {data.rounds} {t('sessionRoundsUnit')} {data.steps} {t('sessionStepsUnit')}
            </span>
          </div>
          <div className={styles.statRow}>
            <span>{t('sessionModelTime')}</span>
            <span>{data.hasTotalTiming ? durationText(data.totalMs) : '—'}</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('sessionToolTime')}</span>
            <span>—</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('sessionTtft')}</span>
            <span>{durationText(data.ttft)}</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('sessionTps')}</span>
            <span>{tpsText}</span>
          </div>
        </div>
      </StatItem>
      <StatItem
        ariaLabel={t('sessionTokensLabel')}
        trigger={
          <>
            <span className={styles.statIcon}>
              <IconUsageOutline16 />
            </span>
            <span>{tokensSummary}</span>
          </>
        }
      >
        <div className={styles.statCard}>
          <div className={styles.statCardHead}>
            <span>{t('sessionTokensLabel')}</span>
            <span>{new Intl.NumberFormat(locale).format(data.tokens)} tok</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('sessionCacheHit')}</span>
            <span>{compactPercent(data.hitRate)}</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('usageUncachedInput')}</span>
            <span>{formatTokens(data.input, locale)}</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('metaCacheRead')}</span>
            <span>{formatTokens(data.cacheRead, locale)}</span>
          </div>
          {data.cacheWrite > 0 ? (
            <div className={styles.statRow}>
              <span>{t('metaCacheWrite')}</span>
              <span>{formatTokens(data.cacheWrite, locale)}</span>
            </div>
          ) : null}
          <div className={styles.statRow}>
            <span>{t('metaOutput')}</span>
            <span>{formatTokens(data.output, locale)}</span>
          </div>
        </div>
      </StatItem>
      <StatItem
        ariaLabel={t('sessionContextLabel')}
        trigger={
          <>
            <span className={styles.statIcon}>
              <ContextRing percent={contextPercent} />
            </span>
            <span>{contextSummary}</span>
          </>
        }
      >
        <div className={styles.statCard}>
          <div className={styles.statCardHead}>
            <span>
              {t('sessionContextLabel')} {Math.round(contextPercent)}%
            </span>
            <span>{`~${compactTokens(data.lastContextTokens)} / ${compactTokens(contextWindow)}`}</span>
          </div>
          <div className={styles.contextBar} aria-hidden="true">
            {data.lastContextTokens > 0 ? (
              <>
                <span
                  className={styles.contextSystem}
                  style={{ width: contextWidth(systemTokens) }}
                />
                <span
                  className={styles.contextTools}
                  style={{ width: contextWidth(toolTokens) }}
                />
                <span
                  className={styles.contextConversation}
                  style={{ width: contextWidth(conversationTokens) }}
                />
              </>
            ) : null}
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLegend}>
              <i className={styles.legendSystem} />
              {t('contextSystemPrompt')}
            </span>
            <span>~{compactTokens(systemTokens)}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLegend}>
              <i className={styles.legendTools} />
              {t('contextToolDefinitions')}
            </span>
            <span>~{compactTokens(toolTokens)}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLegend}>
              <i className={styles.legendConversation} />
              {t('contextConversation')}
            </span>
            <span>~{compactTokens(conversationTokens)}</span>
          </div>
        </div>
      </StatItem>
      <StatItem
        ariaLabel={t('sessionBillingLabel')}
        trigger={
          <>
            <span className={styles.statIcon}>
              <IconCoinOutline16 />
            </span>
            <span>{billingPlain}</span>
          </>
        }
      >
        <div className={styles.statCard}>
          <div className={styles.statCardHead}>
            <span>{t('sessionBillingTitle')}</span>
            <span>{billingSummary}</span>
          </div>
          <div className={styles.statRow}>
            <span>{t('billingPeriodLabel')}</span>
            <span>
              {periodMode === 'peak'
                ? t('billingPeriodPeak')
                : periodMode === 'offpeak'
                  ? t('billingPeriodOffpeak')
                  : t('billingPeriodAuto')}
            </span>
          </div>
          <div className={styles.statRow}>
            <span>{t('metaCostCacheHit')}</span>
            <span>
              {formatCost(data.billingHitCost, locale)} · {formatTokens(data.billingCacheRead, locale)}
            </span>
          </div>
          <div className={styles.statRow}>
            <span>{t('metaCostCacheMiss')}</span>
            <span>
              {formatCost(data.billingMissCost, locale)} ·{' '}
              {formatTokens(data.billingInput + data.billingCacheWrite, locale)}
            </span>
          </div>
          <div className={styles.statRow}>
            <span>{t('metaCostOutput')}</span>
            <span>
              {formatCost(data.billingOutputCost, locale)} · {formatTokens(data.billingOutput, locale)}
            </span>
          </div>
        </div>
      </StatItem>
    </div>
  )
}
