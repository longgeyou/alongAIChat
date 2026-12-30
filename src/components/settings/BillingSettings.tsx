import clsx from 'clsx'
import { Fragment, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import type { ChatModel } from '../../services/api/types.js'
import {
  useBilling,
  type BillingPeriod,
  type BillingPeriodMode,
  type PriceKind,
} from '../../services/billing.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { BillingSchedule } from './BillingSchedule.js'
import styles from './Settings.module.css'

const MODELS: readonly { value: ChatModel; label: 'billingModelFlash' | 'billingModelPro' }[] = [
  { value: 'deepseek-flash', label: 'billingModelFlash' },
  { value: 'deepseek-v4-pro', label: 'billingModelPro' },
]

const PRICE_ROWS: readonly {
  kind: PriceKind
  label: 'billingCacheHit' | 'billingCacheMiss' | 'billingOutput'
}[] = [
  { kind: 'cacheHit', label: 'billingCacheHit' },
  { kind: 'cacheMiss', label: 'billingCacheMiss' },
  { kind: 'output', label: 'billingOutput' },
]

const PERIODS: readonly BillingPeriod[] = ['peak', 'offpeak']

const parsePrice = (text: string): number | null => {
  const value = text.trim().replace(',', '.')
  if (value === '') {
    return null
  }
  const price = Number(value)
  return Number.isFinite(price) && price >= 0 && price <= 1_000_000 ? price : null
}

const PriceInput = ({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (value: number) => void
}) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(String(value))
  const [invalid, setInvalid] = useState(false)

  // 恢复默认或外部修改时同步输入框；用户正在输入的合法值保留原始格式（例如小数末尾的 0）。
  useEffect(() => {
    setDraft((current) => (parsePrice(current) === value ? current : String(value)))
    setInvalid(false)
  }, [value])

  return (
    <input
      type="text"
      inputMode="decimal"
      className={clsx(styles.priceInput, invalid && styles.priceInputInvalid)}
      aria-label={label}
      aria-invalid={invalid || undefined}
      title={invalid ? t('billingPriceInvalid') : undefined}
      value={draft}
      onChange={(event) => {
        const text = event.target.value
        const price = parsePrice(text)
        setDraft(text)
        if (price === null) {
          setInvalid(text.trim() !== '')
          return
        }
        setInvalid(false)
        onChange(price)
      }}
      onBlur={() => {
        setDraft(String(value))
        setInvalid(false)
      }}
    />
  )
}

/** Token 计费规则：按模型设置高峰 / 空闲的输入与输出单价。 */
export const BillingSettings = () => {
  const t = useTranslate()
  const prices = useBilling((state) => state.prices)
  const periodMode = useBilling((state) => state.periodMode)
  const setPrice = useBilling((state) => state.setPrice)
  const setPeriodMode = useBilling((state) => state.setPeriodMode)
  const resetBilling = useBilling((state) => state.resetBilling)

  const periodOptions: { value: BillingPeriodMode; label: string }[] = [
    { value: 'auto', label: t('billingPeriodAuto') },
    { value: 'peak', label: t('billingPeriodPeak') },
    { value: 'offpeak', label: t('billingPeriodOffpeak') },
  ]

  return (
    <div className={styles.billing}>
      <div className={styles.billingHeading}>{t('billingTitle')}</div>
      <div className={styles.billingDescription}>{t('billingDescription')}</div>
      <div className={styles.billingPeriod}>
        <div className={styles.billingPeriodText}>
          <div className={styles.billingPeriodLabel}>{t('billingPeriodLabel')}</div>
          <div className={styles.billingHint}>{t('billingPeriodHint')}</div>
        </div>
        <Select
          ariaLabel={t('billingPeriodLabel')}
          className={styles.billingPeriodSelect}
          value={periodMode}
          options={periodOptions}
          onChange={setPeriodMode}
        />
      </div>
      <BillingSchedule />
      {MODELS.map((model) => (
        <section key={model.value} className={styles.billingCard}>
          <div className={styles.billingCardHead}>
            <div className={styles.billingModel}>{t(model.label)}</div>
            <div className={styles.billingUnit}>{t('billingUnit')}</div>
          </div>
          <div className={styles.billingTable}>
            <div className={styles.billingTableHead}>{t('billingPriceHeader')}</div>
            <div className={styles.billingTableHead}>{t('billingPeakColumn')}</div>
            <div className={styles.billingTableHead}>{t('billingOffpeakColumn')}</div>
            {PRICE_ROWS.map((row) => (
              <Fragment key={row.kind}>
                <div className={styles.billingRowLabel}>{t(row.label)}</div>
                {PERIODS.map((period) => (
                  <PriceInput
                    key={period}
                    label={`${t(model.label)} ${t(row.label)} ${
                      period === 'peak' ? t('billingPeakColumn') : t('billingOffpeakColumn')
                    }`}
                    value={prices[model.value][row.kind][period]}
                    onChange={(value) => setPrice(model.value, row.kind, period, value)}
                  />
                ))}
              </Fragment>
            ))}
          </div>
        </section>
      ))}
      <div className={styles.billingFooter}>
        <span className={styles.billingHint}>{t('billingUnit')}</span>
        <Button variant="outlined" size="s" onClick={resetBilling}>
          {t('billingReset')}
        </Button>
      </div>
    </div>
  )
}
