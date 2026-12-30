import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useState } from 'react'
import {
  IconBranchOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconInfoOutline16,
  IconRefreshOutline16,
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
      {streaming ? null : <ResponseMeta message={message} />}
    </div>
  )
})

/** 回答下方的元信息：创建时间、实际模型和 token 用量，点击展开完整明细。 */
const ResponseMeta = ({ message }: { message: AssistantMessageType }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const schedule = useBilling((state) => state.schedule)
  const [open, setOpen] = useState(false)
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
  const clock = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(createdAt)
  const fullTime = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(createdAt)
  return (
    <div className={styles.meta}>
      <button
        type="button"
        className={styles.metaButton}
        aria-label={t('responseInfo')}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <IconInfoOutline16 />
        <time dateTime={createdAt.toISOString()}>{clock}</time>
        <span className={clsx(styles.metaSeparator, styles.metaModelSeparator)}>·</span>
        <span className={styles.metaModel}>{model}</span>
        {usage ? (
          <>
            <span className={styles.metaSeparator}>·</span>
            <span>{t('metaTokens', { count: formatTokens(total, locale) })}</span>
          </>
        ) : null}
        {costText ? (
          <>
            <span className={styles.metaSeparator}>·</span>
            <span>{costText}</span>
          </>
        ) : null}
        {hitRate !== null ? (
          <>
            <span className={styles.metaSeparator}>·</span>
            <span>{t('metaCacheHitRateShort', { rate: formatPercent(hitRate, locale) })}</span>
          </>
        ) : null}
        {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      {open ? (
        <dl className={styles.metaPanel}>
          <div className={styles.metaRow}>
            <dt>{t('metaCreatedAt')}</dt>
            <dd>{fullTime}</dd>
          </div>
          <div className={styles.metaRow}>
            <dt>{t('metaModel')}</dt>
            <dd>{model}</dd>
          </div>
          {usage ? (
            <div className={styles.metaRow}>
              <dt>{t('metaCacheHitRate')}</dt>
              <dd>{formatPercent(hitRate, locale)}</dd>
            </div>
          ) : null}
          {cost ? (
            <>
              <div className={styles.metaRow}>
                <dt>{t('metaBillingPeriod')}</dt>
                <dd>
                  {t(cost.period === 'peak' ? 'billingPeriodPeak' : 'billingPeriodOffpeak')}
                </dd>
              </div>
              <div className={styles.metaRow}>
                <dt>{t('metaCost')}</dt>
                <dd>{costText}</dd>
              </div>
              <div className={styles.metaRow}>
                <dt>{t('metaCostBreakdown')}</dt>
                <dd className={styles.metaUsage}>
                  <span>
                    {t('metaCostCacheHit')} {formatTokens(cost.hitTokens, locale)} ·{' '}
                    {formatCost(cost.hitCost, locale)}
                  </span>
                  <span>
                    {t('metaCostCacheMiss')} {formatTokens(cost.missTokens, locale)} ·{' '}
                    {formatCost(cost.missCost, locale)}
                  </span>
                  <span>
                    {t('metaCostOutput')} {formatTokens(cost.outputTokens, locale)} ·{' '}
                    {formatCost(cost.outputCost, locale)}
                  </span>
                </dd>
              </div>
            </>
          ) : usage ? (
            <div className={styles.metaRow}>
              <dt>{t('metaCost')}</dt>
              <dd>{t('metaCostUnavailable')}</dd>
            </div>
          ) : null}
          <div className={styles.metaRow}>
            <dt>{t('metaUsage')}</dt>
            {usage ? (
              <dd className={styles.metaUsage}>
                <span>
                  {t('metaInput')} {formatTokens(input, locale)}
                </span>
                {cached > 0 ? (
                  <span className={styles.metaSub}>
                    {t('metaCacheRead')} {formatTokens(usage.cache_read_input_tokens, locale)} ·{' '}
                    {t('metaCacheWrite')} {formatTokens(usage.cache_creation_input_tokens, locale)}
                  </span>
                ) : null}
                <span>
                  {t('metaOutput')} {formatTokens(output, locale)}
                </span>
                <span>
                  {t('metaTotal')} {formatTokens(total, locale)}
                </span>
              </dd>
            ) : (
              <dd>{t('metaUsageUnavailable')}</dd>
            )}
          </div>
        </dl>
      ) : null}
    </div>
  )
}
