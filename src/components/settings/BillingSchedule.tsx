import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  WEEKDAYS,
  formatTimeRanges,
  parseTimeRanges,
  useBilling,
  type TimeRange,
  type Weekday,
} from '../../services/billing.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

const DAY_LABEL: Record<Weekday, TranslationKey> = {
  mon: 'billingWeekdayMon',
  tue: 'billingWeekdayTue',
  wed: 'billingWeekdayWed',
  thu: 'billingWeekdayThu',
  fri: 'billingWeekdayFri',
  sat: 'billingWeekdaySat',
  sun: 'billingWeekdaySun',
}

const sameRanges = (left: TimeRange[], right: TimeRange[]): boolean =>
  left.length === right.length &&
  left.every((range, index) => range.start === right[index].start && range.end === right[index].end)

const ScheduleDay = ({
  day,
  ranges,
  onChange,
}: {
  day: Weekday
  ranges: TimeRange[]
  onChange: (ranges: TimeRange[]) => void
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(() => formatTimeRanges(ranges))
  const [invalid, setInvalid] = useState(false)

  // 恢复默认或外部修改时同步；正在输入的合法格式保留，避免把 “9:00” 立刻改写成 “09:00”。
  useEffect(() => {
    setDraft((current) => {
      const parsed = parseTimeRanges(current)
      return parsed && sameRanges(parsed, ranges) ? current : formatTimeRanges(ranges)
    })
    setInvalid(false)
  }, [ranges])

  return (
    <div className={styles.billingScheduleDay}>
      <div className={styles.billingScheduleDayLabel}>{t(DAY_LABEL[day])}</div>
      <input
        type="text"
        className={clsx(styles.billingScheduleInput, invalid && styles.priceInputInvalid)}
        aria-label={`${t(DAY_LABEL[day])} ${t('billingScheduleDayLabel')}`}
        aria-invalid={invalid || undefined}
        title={invalid ? t('billingScheduleInvalid') : undefined}
        placeholder={t('billingSchedulePlaceholder')}
        value={draft}
        onChange={(event) => {
          const text = event.target.value
          setDraft(text)
          const parsed = parseTimeRanges(text)
          if (!parsed) {
            setInvalid(text.trim() !== '')
            return
          }
          setInvalid(false)
          onChange(parsed)
        }}
        onBlur={() => {
          const parsed = parseTimeRanges(draft)
          setDraft(parsed ? formatTimeRanges(parsed) : formatTimeRanges(ranges))
          setInvalid(false)
        }}
      />
    </div>
  )
}

/** 每周高峰时段：7 行文本，空行表示全天空闲。 */
export const BillingSchedule = () => {
  const t = useTranslate()
  const schedule = useBilling((state) => state.schedule)
  const setSchedule = useBilling((state) => state.setSchedule)
  const resetSchedule = useBilling((state) => state.resetSchedule)

  return (
    <details className={styles.billingSchedule}>
      <summary className={styles.billingScheduleSummary}>
        <span className={styles.billingScheduleTitle}>{t('billingScheduleTitle')}</span>
        <span className={styles.billingScheduleSummaryHint}>{t('billingScheduleSummary')}</span>
      </summary>
      <div className={styles.billingScheduleBody}>
        <div className={styles.billingHint}>{t('billingScheduleDescription')}</div>
        <div className={styles.billingScheduleDays}>
          {WEEKDAYS.map((day) => (
            <ScheduleDay
              key={day}
              day={day}
              ranges={schedule[day]}
              onChange={(ranges) => setSchedule(day, ranges)}
            />
          ))}
        </div>
        <div className={styles.billingScheduleFooter}>
          <span className={styles.billingHint}>{t('billingScheduleHint')}</span>
          <Button variant="outlined" size="s" onClick={resetSchedule}>
            {t('billingScheduleReset')}
          </Button>
        </div>
      </div>
    </details>
  )
}
