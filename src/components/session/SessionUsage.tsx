import {
  formatCost,
  formatPercent,
  formatTokens,
  summarizeSessionUsage,
  useBilling,
} from '../../services/billing.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import type { Session } from '../../services/chat/types.js'
import { useTranslate } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { IconCoinOutline16 } from '../base/icons.js'
import styles from './SessionView.module.css'

/** 输入框下方：回答数、总 Token、缓存命中率、占 1M token 的比例与估算费用。 */
export const SessionUsage = ({ session }: { session: Session }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const schedule = useBilling((state) => state.schedule)
  const summary = summarizeSessionUsage(getVisibleMessages(session), {
    prices,
    periodMode,
    schedule,
  })
  if (summary.answers === 0) {
    return null
  }
  const hitRate = summary.promptTokens > 0 ? summary.cacheRead / summary.promptTokens : null
  const millionShare = summary.tokens / 1_000_000
  return (
    <div className={styles.sessionUsage}>
      <IconCoinOutline16 />
      <div className={styles.sessionUsageText}>
        <span>
          {t('sessionUsage', {
            count: summary.answers,
            tokens: formatTokens(summary.tokens, locale),
            cost: formatCost(summary.cost, locale),
          })}
        </span>
        <span className={styles.sessionUsageSub}>
          {t('sessionUsageCache', {
            rate: formatPercent(hitRate, locale),
            share: formatPercent(millionShare, locale),
          })}
        </span>
      </div>
    </div>
  )
}
