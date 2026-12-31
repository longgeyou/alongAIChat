import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  IconBranchOutline16,
  IconClockOutline16,
  IconCoinOutline16,
  IconRefreshOutline16,
  IconUsageOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { useSettings } from '../../services/settings.js'
import {
  cacheHitRate,
  costForMessage,
  formatCost,
  formatPercent,
  formatTokens,
  useBilling,
} from '../../services/billing.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { branchSession, continueReply, regenerateReply } from '../../services/chat/store.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { ReplyArea } from './ReplyArea.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  return (
    <div className={styles.message}>
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={answer.markdown}
          loading={streaming}
          cacheKey={message.id}
          disableLink={false}
          sources={view.sources}
        />
      ) : null}
      {waiting ? (
        <div className={styles.waiting}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('data')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {responseText && !refused ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                stopReadAloud()
                regenerateReply(sessionId, message.id)
              }}
            />
            <IconButton
              icon={<IconBranchOutline16 />}
              tooltip={t('branch')}
              tooltipPlacement="bottom"
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                branchSession(sessionId, message.id)
              }}
            />
            <ResponseMetrics message={message} />
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
})

/** 回答底部的用量、费用与时间指标，用量悬停可查看本轮明细。 */
const ResponseMetrics = ({ message }: { message: AssistantMessageType }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const schedule = useBilling((state) => state.schedule)
  const model = message.responseModel ?? message.model ?? t('metaUnknownModel')
  const usage = message.usage
  const cost = costForMessage(message, { prices, periodMode, schedule })
  const costText = cost ? formatCost(cost.total, locale) : null
  const cached = usage ? usage.cache_creation_input_tokens + usage.cache_read_input_tokens : 0
  const input = usage?.input_tokens ?? 0
  const output = usage?.output_tokens ?? 0
  // Anthropic Messages 的 input_tokens 不含缓存命中/写入，合计需要把三部分相加。
  const total = input + cached + output
  const hitRate = cacheHitRate(usage)
  const createdAt = new Date(message.createdAt)
  const timeText = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(createdAt)
  const exactTotal = new Intl.NumberFormat(locale).format(total)
  const [usageOpen, setUsageOpen] = useState(false)
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLSpanElement, HTMLDivElement>(
    usageOpen,
    { side: 'top', align: 'center', offset: 8, measureFirstChild: true }
  )
  useDismiss(usageOpen, [anchorRef, floatingRef], () => setUsageOpen(false))
  return (
    <div className={styles.metrics}>
      <span ref={anchorRef} className={styles.usageTrigger}>
        <button
          type="button"
          className={styles.metric}
          aria-label={t('responseInfo')}
          aria-expanded={usageOpen}
          onClick={() => setUsageOpen((open) => !open)}
        >
          <span className={styles.metricIcon}>
            <IconUsageOutline16 />
          </span>
          <span className={styles.metricLabel}>{t('metricUsageLabel')}</span>
          <span className={styles.metricValue}>
            {usage ? t('metaTokens', { count: formatTokens(total, locale) }) : '—'}
          </span>
        </button>
      </span>
      <span className={styles.metric}>
        <span className={styles.metricIcon}>
          <IconCoinOutline16 />
        </span>
        <span className={styles.metricValue}>{costText ?? '—'}</span>
      </span>
      <span className={styles.metric}>
        <span className={styles.metricIcon}>
          <IconClockOutline16 />
        </span>
        <time className={styles.metricValue} dateTime={createdAt.toISOString()}>
          {timeText}
        </time>
      </span>
      {usageOpen
        ? createPortal(
            <div
              ref={floatingRef}
              className={styles.usagePopover}
              style={position ?? { top: 0, left: 0, visibility: 'hidden' }}
              role="dialog"
              aria-label={t('responseInfo')}
            >
              <div className={styles.usageCard}>
                <div className={styles.usageCardHead}>
                  <span>{t('usageTitle')}</span>
                  <span>{usage ? t('usageTok', { count: exactTotal }) : '—'}</span>
                </div>
                <div className={styles.usageCardRow}>
                  <span>{t('usageProviderModel')}</span>
                  <span>{model}</span>
                </div>
                {usage ? (
                  <>
                    <div className={styles.usageCardRow}>
                      <span>{t('metaCacheHitRate')}</span>
                      <span>{hitRate !== null ? formatPercent(hitRate, locale) : '—'}</span>
                    </div>
                    <div className={styles.usageCardRow}>
                      <span>{t('usageUncachedInput')}</span>
                      <span>{formatTokens(input, locale)}</span>
                    </div>
                    <div className={styles.usageCardRow}>
                      <span>{t('metaCacheRead')}</span>
                      <span>{formatTokens(usage.cache_read_input_tokens, locale)}</span>
                    </div>
                    <div className={styles.usageCardRow}>
                      <span>{t('metaCacheWrite')}</span>
                      <span>{formatTokens(usage.cache_creation_input_tokens, locale)}</span>
                    </div>
                    <div className={styles.usageCardRow}>
                      <span>{t('metaOutput')}</span>
                      <span>{formatTokens(output, locale)}</span>
                    </div>
                  </>
                ) : null}
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
