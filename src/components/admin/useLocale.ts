import { useSettings } from '../../services/settings.js'

/** 管理页里格式化日期/相对时间时使用当前界面语言 */
export const useLocale = (): string => useSettings((state) => state.locale)
