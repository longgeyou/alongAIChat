import { useMemo, useState, type ReactNode } from 'react'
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
import { useSettings } from '../../services/settings.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import {
  IconCoinOutline16,
  IconContextOutline16,
  IconGaugeOutline16,
  IconUsageOutline16,
} from '../base/icons.js'
import styles from './SessionView.module.css'

const CONTEXT_WINDOW = 1_000_000
const SYSTEM_PROMPT_TOKENS = 16
const TOOL_DEFINITION_TOKENS = 1_600

const pad2 = (value: number) => String(value).padStart(2, '0')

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
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const schedule = useBilling((state) => state.schedule)

  const data = useMemo(() => {
    const messages = getVisibleMessages(session)
    let rounds = 0
    let steps = 0
    let answers = 0
    let input = 0
    let cacheRead = 0
    let cacheWrite = 0
    let output = 0
    let cost = 0
    let hitCost = 0
    let missCost = 0
    let outputCost = 0
    let modelMs = 0
    let hasModelTiming = false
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
          const ttft = block.startedAt - message.createdAt
          if (ttft > 0) {
            ttftSum += ttft
            ttftCount += 1
          }
        }
      }
      const messageMs = replyMs ?? thinkingMs
      if (messageMs > 0) {
        modelMs += messageMs
        hasModelTiming = true
      }
      if (message.usage) {
        const tokens = getUsageTokens(message.usage)
        input += tokens.input
        cacheRead += tokens.cacheRead
        cacheWrite += tokens.cacheWrite
        output += tokens.output
        lastContextTokens = tokens.total
        const breakdown = costForMessage(message, { prices, periodMode, schedule })
        if (breakdown) {
          cost += breakdown.total
          hitCost += breakdown.hitCost
          missCost += breakdown.missCost
          outputCost += breakdown.outputCost
        }
      }
      lastSearch = message.search === true
    }

    const tokens = input + cacheRead + cacheWrite + output
    const promptTokens = input + cacheRead + cacheWrite
    const hitRate = promptTokens > 0 ? cacheRead / promptTokens : null
    const tps = hasModelTiming && modelMs > 0 ? output / (modelMs / 1000) : null
    const ttft = ttftCount > 0 ? ttftSum / ttftCount : null
    const systemTokens = lastContextTokens > 0 ? Math.min(SYSTEM_PROMPT_TOKENS, lastContextTokens) : 0
    const toolTokens = lastContextTokens > 0 && lastSearch ? Math.min(TOOL_DEFINITION_TOKENS, Math.max(0, lastContextTokens - systemTokens)) : 0
    const conversationTokens = Math.max(0, lastContextTokens - systemTokens - toolTokens)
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
      cost,
      hitCost,
      missCost,
      outputCost,
      modelMs,
      hasModelTiming,
      tps,
      ttft,
      lastContextTokens,
      systemTokens,
      toolTokens,
      conversationTokens,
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
  const contextPercent = (data.lastContextTokens / CONTEXT_WINDOW) * 100
  const contextWidth = (value: number) =>
    data.lastContextTokens > 0 ? `${Math.max((value / CONTEXT_WINDOW) * 100, value > 0 ? 0.35 : 0)}%` : '0%'
  const tpsText = data.tps !== null ? `${Math.round(data.tps)} tok/s` : '— tok/s'
  const statsSummary = `${data.rounds} ${t('sessionRoundsUnit')} ${data.steps} ${t('sessionStepsUnit')} · ${tpsText}`
  const tokensSummary = `${compactTokens(data.tokens)} tok · ${t('sessionCacheHit')} ${compactPercent(data.hitRate)}`
  const contextSummary = `${Math.round(contextPercent)}%`
  const billingSummary = formatCost(data.cost, locale)
  const billingPlain = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(data.cost)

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
            <span>{data.hasModelTiming ? durationText(data.modelMs) : '—'}</span>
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
              <IconContextOutline16 />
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
            <span>{`~${compactTokens(data.lastContextTokens)} / ${compactTokens(CONTEXT_WINDOW)}`}</span>
          </div>
          <div className={styles.contextBar} aria-hidden="true">
            {data.lastContextTokens > 0 ? (
              <>
                <span
                  className={styles.contextSystem}
                  style={{ width: contextWidth(data.systemTokens) }}
                />
                <span
                  className={styles.contextTools}
                  style={{ width: contextWidth(data.toolTokens) }}
                />
                <span
                  className={styles.contextConversation}
                  style={{ width: contextWidth(data.conversationTokens) }}
                />
              </>
            ) : null}
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLegend}>
              <i className={styles.legendSystem} />
              {t('contextSystemPrompt')}
            </span>
            <span>~{compactTokens(data.systemTokens)}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLegend}>
              <i className={styles.legendTools} />
              {t('contextToolDefinitions')}
            </span>
            <span>~{compactTokens(data.toolTokens)}</span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statLegend}>
              <i className={styles.legendConversation} />
              {t('contextConversation')}
            </span>
            <span>~{compactTokens(data.conversationTokens)}</span>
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
              {formatCost(data.hitCost, locale)} · {formatTokens(data.cacheRead, locale)}
            </span>
          </div>
          <div className={styles.statRow}>
            <span>{t('metaCostCacheMiss')}</span>
            <span>
              {formatCost(data.missCost, locale)} · {formatTokens(data.input + data.cacheWrite, locale)}
            </span>
          </div>
          <div className={styles.statRow}>
            <span>{t('metaCostOutput')}</span>
            <span>
              {formatCost(data.outputCost, locale)} · {formatTokens(data.output, locale)}
            </span>
          </div>
        </div>
      </StatItem>
    </div>
  )
}
