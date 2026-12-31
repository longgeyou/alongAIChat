import { create } from 'zustand'
import { apiJson } from './backend.js'
import type { ChatModel, MessageUsage } from './api/types.js'
import type { AssistantMessage, Message } from './chat/types.js'

/** 计费时段：自动按北京时间判断，或由用户固定为高峰 / 空闲。 */
export type BillingPeriodMode = 'auto' | 'peak' | 'offpeak'
export type BillingPeriod = 'peak' | 'offpeak'
export type PriceKind = 'cacheHit' | 'cacheMiss' | 'output'
export type PricePair = Record<BillingPeriod, number>
export type ModelPrices = Record<PriceKind, PricePair>
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
/** 一天内的高峰区间，使用北京时间 24 小时制 HH:mm。 */
export type TimeRange = { start: string; end: string }
export type WeeklySchedule = Record<Weekday, TimeRange[]>
export type BillingSettings = {
  periodMode: BillingPeriodMode
  /** 单价单位：元 / 百万 tokens */
  prices: Record<ChatModel, ModelPrices>
  /** 自动计费时使用的每周高峰时段 */
  schedule: WeeklySchedule
}

export const BILLING_PERIOD_MODES: readonly BillingPeriodMode[] = ['auto', 'peak', 'offpeak']
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

/** DeepSeek 官方计费时段：周一至周五 09:00–12:00、14:00–18:00。 */
export const DEFAULT_SCHEDULE: WeeklySchedule = {
  mon: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  tue: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  wed: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  thu: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  fri: [
    { start: '09:00', end: '12:00' },
    { start: '14:00', end: '18:00' },
  ],
  sat: [],
  sun: [],
}

const cloneSchedule = (schedule: WeeklySchedule): WeeklySchedule =>
  Object.fromEntries(
    WEEKDAYS.map((day) => [day, schedule[day].map((range) => ({ ...range }))])
  ) as WeeklySchedule

/** DeepSeek 官方定价（2026-11）：元 / 百万 tokens，空闲价格为高峰的一半。 */
export const DEFAULT_BILLING: BillingSettings = {
  periodMode: 'auto',
  schedule: DEFAULT_SCHEDULE,
  prices: {
    'deepseek-flash': {
      cacheHit: { peak: 0.04, offpeak: 0.02 },
      cacheMiss: { peak: 2, offpeak: 1 },
      output: { peak: 8, offpeak: 4 },
    },
    'deepseek-v4-pro': {
      cacheHit: { peak: 0.3, offpeak: 0.15 },
      cacheMiss: { peak: 9, offpeak: 4.5 },
      output: { peak: 27, offpeak: 13.5 },
    },
  },
}

const MAX_PRICE = 1_000_000
const PRICE_KINDS: readonly PriceKind[] = ['cacheHit', 'cacheMiss', 'output']
const PERIODS: readonly BillingPeriod[] = ['peak', 'offpeak']
const MODELS: readonly ChatModel[] = ['deepseek-flash', 'deepseek-v4-pro']
const TIME_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/

const normalizeTime = (value: string): string => {
  const [hour, minute] = value.split(':')
  return `${hour.padStart(2, '0')}:${minute}`
}

const toMinutes = (value: string): number => {
  if (value === '24:00') {
    return 24 * 60
  }
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

export const isValidTimeRange = (range: TimeRange): boolean => {
  if (!TIME_PATTERN.test(range.start) || !(TIME_PATTERN.test(range.end) || range.end === '24:00')) {
    return false
  }
  return range.start !== range.end
}

/** 解析 `09:00-12:00, 14:00-18:00`；空字符串表示全天空闲，格式错误返回 null。 */
export const parseTimeRanges = (text: string): TimeRange[] | null => {
  const trimmed = text.trim()
  if (!trimmed) {
    return []
  }
  const parts = trimmed
    .split(/[,，;；]/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    return []
  }
  const ranges: TimeRange[] = []
  for (const part of parts) {
    const match = /^(\d{1,2}:\d{2})\s*[-–—~至]\s*(\d{1,2}:\d{2}|24:00)$/.exec(part)
    if (!match) {
      return null
    }
    const range = {
      start: normalizeTime(match[1]),
      end: match[2] === '24:00' ? '24:00' : normalizeTime(match[2]),
    }
    if (!isValidTimeRange(range)) {
      return null
    }
    ranges.push(range)
  }
  return ranges
}

export const formatTimeRanges = (ranges: TimeRange[]): string =>
  ranges.map((range) => `${range.start}-${range.end}`).join(', ')

const cloneDefaults = (): BillingSettings => ({
  periodMode: DEFAULT_BILLING.periodMode,
  schedule: cloneSchedule(DEFAULT_BILLING.schedule),
  prices: {
    'deepseek-flash': {
      cacheHit: { ...DEFAULT_BILLING.prices['deepseek-flash'].cacheHit },
      cacheMiss: { ...DEFAULT_BILLING.prices['deepseek-flash'].cacheMiss },
      output: { ...DEFAULT_BILLING.prices['deepseek-flash'].output },
    },
    'deepseek-v4-pro': {
      cacheHit: { ...DEFAULT_BILLING.prices['deepseek-v4-pro'].cacheHit },
      cacheMiss: { ...DEFAULT_BILLING.prices['deepseek-v4-pro'].cacheMiss },
      output: { ...DEFAULT_BILLING.prices['deepseek-v4-pro'].output },
    },
  },
})

const isPrice = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_PRICE

const parseBilling = (raw: unknown): BillingSettings => {
  const fallback = cloneDefaults()
  if (!raw || typeof raw !== 'object') {
    return fallback
  }
  const parsed = raw as Partial<BillingSettings>
  if (BILLING_PERIOD_MODES.includes(parsed.periodMode as BillingPeriodMode)) {
    fallback.periodMode = parsed.periodMode as BillingPeriodMode
  }
  const schedule = parsed.schedule
  if (schedule && typeof schedule === 'object') {
    for (const day of WEEKDAYS) {
      const ranges = schedule[day]
      if (!Array.isArray(ranges)) {
        continue
      }
      fallback.schedule[day] = ranges.flatMap((range) => {
        if (!range || typeof range !== 'object') {
          return []
        }
        const candidate = {
          start: String(range.start ?? ''),
          end: String(range.end ?? ''),
        }
        return isValidTimeRange(candidate) ? [candidate] : []
      })
    }
  }
  for (const model of MODELS) {
    const prices = parsed.prices?.[model]
    if (!prices || typeof prices !== 'object') {
      continue
    }
    for (const kind of PRICE_KINDS) {
      const pair = prices[kind]
      if (!pair || typeof pair !== 'object') {
        continue
      }
      for (const period of PERIODS) {
        if (isPrice(pair[period])) {
          fallback.prices[model][kind][period] = pair[period]
        }
      }
    }
  }
  return fallback
}

const writeStored = (settings: BillingSettings) => {
  void apiJson('PUT', '/api/billing', {
    periodMode: settings.periodMode,
    prices: settings.prices,
    schedule: settings.schedule,
  }).catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('[billing] save failed', error)
  })
}

type BillingState = BillingSettings & {
  setPrice: (model: ChatModel, kind: PriceKind, period: BillingPeriod, value: number) => void
  setPeriodMode: (periodMode: BillingPeriodMode) => void
  setSchedule: (day: Weekday, ranges: TimeRange[]) => void
  resetBilling: () => void
  resetSchedule: () => void
}

export const useBilling = create<BillingState>((set, get) => ({
  ...cloneDefaults(),
  setPrice: (model, kind, period, value) => {
    if (!isPrice(value)) {
      return
    }
    const prices = {
      ...get().prices,
      [model]: {
        ...get().prices[model],
        [kind]: { ...get().prices[model][kind], [period]: value },
      },
    }
    set({ prices })
    writeStored({ periodMode: get().periodMode, prices, schedule: get().schedule })
  },
  setPeriodMode: (periodMode) => {
    if (!BILLING_PERIOD_MODES.includes(periodMode)) {
      return
    }
    set({ periodMode })
    writeStored({ periodMode, prices: get().prices, schedule: get().schedule })
  },
  setSchedule: (day, ranges) => {
    if (!WEEKDAYS.includes(day) || !ranges.every(isValidTimeRange)) {
      return
    }
    const schedule = {
      ...get().schedule,
      [day]: ranges.map((range) => ({ ...range })),
    }
    set({ schedule })
    writeStored({ periodMode: get().periodMode, prices: get().prices, schedule })
  },
  resetBilling: () => {
    const defaults = cloneDefaults()
    set(defaults)
    writeStored(defaults)
  },
  resetSchedule: () => {
    const schedule = cloneSchedule(DEFAULT_SCHEDULE)
    set({ schedule })
    writeStored({ periodMode: get().periodMode, prices: get().prices, schedule })
  },
}))

/** 用后端 bootstrap / billing 返回的数据填充计费设置。 */
export const hydrateBilling = (input: unknown) => {
  const parsed = parseBilling(input)
  useBilling.setState(parsed)
}

const WEEKDAY_BY_SHORT: Record<string, Weekday> = {
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
}

/** 按北京时间星期与分钟判断是否落在用户设置的某个高峰区间内。 */
export const isPeakTime = (
  timestamp: number,
  schedule: WeeklySchedule = DEFAULT_SCHEDULE
): boolean => {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) {
    return false
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const weekday = WEEKDAY_BY_SHORT[parts.find((part) => part.type === 'weekday')?.value ?? '']
  const hour = Number(parts.find((part) => part.type === 'hour')?.value)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value)
  if (!weekday || !Number.isInteger(hour) || !Number.isInteger(minute)) {
    return false
  }
  const minutes = hour * 60 + minute
  const covers = (ranges: TimeRange[]) =>
    ranges.some((range) => {
      const start = toMinutes(range.start)
      const end = toMinutes(range.end)
      return end > start ? minutes >= start && minutes < end : minutes >= start
    })
  // 22:00-02:00 这类跨午夜区间属于前一天，次日凌晨需要回看前一天。
  const previousDay = WEEKDAYS[(WEEKDAYS.indexOf(weekday) + WEEKDAYS.length - 1) % WEEKDAYS.length]
  const overnight = schedule[previousDay].some((range) => {
    const start = toMinutes(range.start)
    const end = toMinutes(range.end)
    return end <= start && minutes < end
  })
  return covers(schedule[weekday]) || overnight
}

export const resolveBillingPeriod = (
  timestamp: number,
  periodMode: BillingPeriodMode,
  schedule: WeeklySchedule = DEFAULT_SCHEDULE
): BillingPeriod =>
  periodMode === 'auto' ? (isPeakTime(timestamp, schedule) ? 'peak' : 'offpeak') : periodMode

/** 服务端返回的模型名可能是版本名或旧别名，归一到当前两个计费模型。 */
export const resolveBillingModel = (value: string | null | undefined): ChatModel | null => {
  const model = value?.toLowerCase() ?? ''
  if (model.includes('pro')) {
    return 'deepseek-v4-pro'
  }
  if (model.includes('flash')) {
    return 'deepseek-flash'
  }
  return null
}

export type UsageTokens = {
  /** 未命中缓存的输入 */
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  total: number
}

/** 输入合计需要把未缓存、缓存命中、缓存写入三部分相加。 */
export const getUsageTokens = (usage?: MessageUsage): UsageTokens => {
  const input = usage?.input_tokens ?? 0
  const cacheRead = usage?.cache_read_input_tokens ?? 0
  const cacheWrite = usage?.cache_creation_input_tokens ?? 0
  const output = usage?.output_tokens ?? 0
  return { input, cacheRead, cacheWrite, output, total: input + cacheRead + cacheWrite + output }
}

export type CostBreakdown = {
  period: BillingPeriod
  hitTokens: number
  missTokens: number
  outputTokens: number
  hitCost: number
  missCost: number
  outputCost: number
  total: number
}

export const estimateCost = (
  usage: MessageUsage | undefined,
  model: string | null | undefined,
  timestamp: number,
  settings: BillingSettings
): CostBreakdown | null => {
  if (!usage) {
    return null
  }
  const key = resolveBillingModel(model)
  if (!key) {
    return null
  }
  const period = resolveBillingPeriod(timestamp, settings.periodMode, settings.schedule)
  const prices = settings.prices[key]
  const tokens = getUsageTokens(usage)
  // DeepSeek 只区分缓存命中与未命中；缓存写入按未命中价格计费。
  const hitTokens = tokens.cacheRead
  const missTokens = tokens.input + tokens.cacheWrite
  const hitCost = (hitTokens / 1_000_000) * prices.cacheHit[period]
  const missCost = (missTokens / 1_000_000) * prices.cacheMiss[period]
  const outputCost = (tokens.output / 1_000_000) * prices.output[period]
  return {
    period,
    hitTokens,
    missTokens,
    outputTokens: tokens.output,
    hitCost,
    missCost,
    outputCost,
    total: hitCost + missCost + outputCost,
  }
}

export const costForMessage = (
  message: AssistantMessage,
  settings: BillingSettings
): CostBreakdown | null => {
  if (message.provider === 'ollama') {
    return {
      period: 'offpeak',
      hitTokens: 0,
      missTokens: 0,
      outputTokens: message.usage?.output_tokens ?? 0,
      hitCost: 0,
      missCost: 0,
      outputCost: 0,
      total: 0,
    }
  }
  return estimateCost(
    message.usage,
    message.responseModel ?? message.model,
    message.createdAt,
    settings
  )
}

export type SessionUsageSummary = {
  answers: number
  tokens: number
  cost: number
  /** 参与缓存命中率计算的输入 token 总数（未命中 + 命中 + 写入）。 */
  promptTokens: number
  /** 其中命中缓存的输入 token。 */
  cacheRead: number
}

/** 统计当前可见分支上的所有回答；价格规则变化后会重新计算。 */
export const summarizeSessionUsage = (
  messages: Message[],
  settings: BillingSettings
): SessionUsageSummary =>
  messages.reduce<SessionUsageSummary>(
    (summary, message) => {
      if (message.role !== 'assistant' || !message.usage) {
        return summary
      }
      const usage = getUsageTokens(message.usage)
      const cost = costForMessage(message, settings)?.total ?? 0
      return {
        answers: summary.answers + 1,
        tokens: summary.tokens + usage.total,
        cost: summary.cost + cost,
        promptTokens: summary.promptTokens + usage.input + usage.cacheRead + usage.cacheWrite,
        cacheRead: summary.cacheRead + usage.cacheRead,
      }
    },
    { answers: 0, tokens: 0, cost: 0, promptTokens: 0, cacheRead: 0 }
  )

/** 用列表保存的逐条用量快照，按当前价格与时段重新计算会话总计。 */
export const summarizeUsageEntries = (
  entries: readonly {
    createdAt: number
    model: string | null
    responseModel?: string
    usage: MessageUsage
  }[],
  settings: BillingSettings
): SessionUsageSummary =>
  entries.reduce<SessionUsageSummary>(
    (summary, entry) => {
      const usage = getUsageTokens(entry.usage)
      const cost = estimateCost(
        entry.usage,
        entry.responseModel ?? entry.model,
        entry.createdAt,
        settings
      )?.total
      return {
        answers: summary.answers + 1,
        tokens: summary.tokens + usage.total,
        cost: summary.cost + (cost ?? 0),
        promptTokens: summary.promptTokens + usage.input + usage.cacheRead + usage.cacheWrite,
        cacheRead: summary.cacheRead + usage.cacheRead,
      }
    },
    { answers: 0, tokens: 0, cost: 0, promptTokens: 0, cacheRead: 0 }
  )

/** 缓存命中率 = 命中缓存的输入 token / 全部输入 token；无输入时返回 null。 */
export const cacheHitRate = (usage?: MessageUsage): number | null => {
  const tokens = getUsageTokens(usage)
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite
  return prompt > 0 ? tokens.cacheRead / prompt : null
}

export const formatCost = (value: number, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(value)

const TOKEN_SUFFIX_THRESHOLD = 1000
const MILLION_THRESHOLD = 1_000_000
const NUMBER_FORMAT: Intl.NumberFormatOptions = {
  maximumFractionDigits: 2,
}

/** 超过 1,000 用 k，超过 1,000,000 用 m；保留最多两位小数并去掉末尾 0。 */
export const formatTokens = (value: number, locale: string): string => {
  if (!Number.isFinite(value)) {
    return '0'
  }
  const absolute = Math.abs(value)
  if (absolute >= MILLION_THRESHOLD) {
    return `${new Intl.NumberFormat(locale, NUMBER_FORMAT).format(value / MILLION_THRESHOLD)}m`
  }
  if (absolute >= TOKEN_SUFFIX_THRESHOLD) {
    const thousands = value / TOKEN_SUFFIX_THRESHOLD
    // 避免 999,999 被四舍五入成 1000k。
    if (Math.abs(thousands) >= 999.995) {
      return `${new Intl.NumberFormat(locale, NUMBER_FORMAT).format(
        value / MILLION_THRESHOLD
      )}m`
    }
    return `${new Intl.NumberFormat(locale, NUMBER_FORMAT).format(thousands)}k`
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value)
}

/** 百分比固定两位小数；null 表示没有可用的 token 数据。 */
export const formatPercent = (value: number | null, locale: string): string =>
  value === null || !Number.isFinite(value)
    ? '—'
    : new Intl.NumberFormat(locale, {
        style: 'percent',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value)
