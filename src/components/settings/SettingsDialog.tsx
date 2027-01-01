import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import {
  IconBoltOutline16,
  IconCoinOutline16,
  IconDarkOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconPanelLeftOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import { ElegantCat } from '../base/PixelCat.js'
import { BrandMark } from '../base/BrandMark.js'
import { BRAND_ICONS, BRAND_TEXT_LIMIT, type BrandIcon } from '../../app/brand.js'
import { BillingSettings } from './BillingSettings.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setBrandIcon,
  setFontFamily,
  setBrandText,
  setGroupCollapseMode,
  setLocale,
  setLocation,
  setOutlineDefaultCollapsed,
  setOutlineEnabled,
  setSessionInfoVisible,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type FontFamilyPreference,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import { useIsAdmin } from '../../services/auth.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、语言、朗读音色、位置）、「界面设置」（标题、会话列表、分组、问答大纲）与「Token 计费」（价格与每周高峰时段）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  return open ? <SettingsContent /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  {
    value: 'interface',
    label: 'settingDialogAsideInterfaceOptionLabel',
    icon: <IconPanelLeftOutline16 />,
  },
  {
    value: 'billing',
    label: 'settingDialogAsideBillingOptionLabel',
    icon: <IconCoinOutline16 />,
  },
]

const SettingsContent = () => {
  const t = useTranslate()
  const isAdmin = useIsAdmin()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  const visibleSections = isAdmin ? sections : sections.filter((item) => item.value !== 'billing')
  const activeSection = !isAdmin && section === 'billing' ? 'general' : section
  return (
    <Modal
      title={t('settings')}
      closable
      className={styles.dialog}
      mainClassName={styles.dialogMain}
      onClose={closeSettings}
    >
      <div role="tablist" className={styles.navigation}>
        {visibleSections.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={activeSection === item.value}
            className={clsx(styles.navItem, activeSection === item.value && styles.navItemActive)}
            onClick={() => setSection(item.value)}
          >
            {item.icon}
            {t(item.label)}
          </button>
        ))}
      </div>
      <div role="tabpanel" className={styles.content}>
        {activeSection === 'general' ? (
          <>
            <ThemeSetting />
            <LocaleSetting />
            <TtsVoiceSetting />
            <LocationSetting />
          </>
        ) : activeSection === 'interface' ? (
          <InterfaceSettings />
        ) : (
          <BillingSettings />
        )}
      </div>
    </Modal>
  )
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'pixel',
    label: 'avatarMenuSettingsDialogThemeSelectPixelOption',
    icon: <ElegantCat size={18} />,
  },
  {
    value: 'cyber',
    label: 'avatarMenuSettingsDialogThemeSelectCyberOption',
    icon: <IconBoltOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：浅色、深色、优雅猫（默认）、赛博朋克、跟随系统五个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 界面设置：会话列表信息与右侧问答大纲。 */
const BRAND_ICON_LABELS: Record<BrandIcon, TranslationKey> = {
  cat: 'brandIconCat',
  apple: 'brandIconApple',
  orange: 'brandIconOrange',
  banana: 'brandIconBanana',
  avocado: 'brandIconAvocado',
  blueberry: 'brandIconBlueberry',
  grape: 'brandIconGrape',
  peach: 'brandIconPeach',
}

const InterfaceSettings = () => {
  const t = useTranslate()
  const brandIcon = useSettings((state) => state.brandIcon)
  const brandText = useSettings((state) => state.brandText)
  const fontFamily = useSettings((state) => state.fontFamily)
  const outlineEnabled = useSettings((state) => state.outlineEnabled)
  const outlineDefaultCollapsed = useSettings((state) => state.outlineDefaultCollapsed)
  const sessionInfoVisible = useSettings((state) => state.sessionInfoVisible)
  const groupCollapseMode = useSettings((state) => state.groupCollapseMode)
  return (
    <>
      <div className={styles.interfaceSectionTitle}>{t('brandTitleSetting')}</div>
      <SettingCell
        label={t('brandIconLabel')}
        description={t('brandIconDescription')}
        status={null}
        action={
          <div className={styles.brandIconGrid}>
            {BRAND_ICONS.map((icon) => {
              const selected = brandIcon === icon
              return (
                <button
                  key={icon}
                  type="button"
                  className={clsx(styles.brandIconButton, selected && styles.brandIconSelected)}
                  aria-label={t(BRAND_ICON_LABELS[icon])}
                  aria-pressed={selected}
                  title={t(BRAND_ICON_LABELS[icon])}
                  onClick={() => setBrandIcon(icon)}
                >
                  <BrandMark icon={icon} size={18} />
                </button>
              )
            })}
          </div>
        }
      />
      <SettingCell
        label={t('brandTextLabel')}
        description={t('brandTextDescription')}
        status={null}
        action={
          <input
            className={styles.brandTextInput}
            value={brandText}
            maxLength={BRAND_TEXT_LIMIT}
            placeholder={t('brandTextPlaceholder')}
            aria-label={t('brandTextLabel')}
            onChange={(event) => setBrandText(event.target.value)}
          />
        }
      />
      <SettingCell
        label={t('settingsFontFamily')}
        description={t('settingsFontFamilyDescription')}
        status={null}
        action={
          <Select
            ariaLabel={t('settingsFontFamily')}
            className={styles.interfaceSelect}
            value={fontFamily}
            options={[
              { value: 'default', label: t('fontFamilyDefault') },
              { value: 'lxgw', label: t('fontFamilyLxgw') },
              { value: 'stkaiti', label: t('fontFamilyStkaiti') },
              { value: 'yahei', label: t('fontFamilyYahei') },
            ]}
            onChange={(value) => setFontFamily(value as FontFamilyPreference)}
          />
        }
      />
      <SettingCell
        label={t('sessionInfoDisplay')}
        description={t('sessionInfoDisplayDescription')}
        status={null}
        action={
          <Select
            ariaLabel={t('sessionInfoDisplay')}
            className={styles.interfaceSelect}
            value={sessionInfoVisible ? 'shown' : 'hidden'}
            options={[
              { value: 'shown', label: t('sessionInfoShownOption') },
              { value: 'hidden', label: t('sessionInfoHiddenOption') },
            ]}
            onChange={(value) => setSessionInfoVisible(value === 'shown')}
          />
        }
      />
      <SettingCell
        label={t('groupCollapseMode')}
        description={t('groupCollapseModeDescription')}
        status={null}
        action={
          <Select
            ariaLabel={t('groupCollapseMode')}
            className={styles.interfaceSelect}
            value={groupCollapseMode}
            options={[
              { value: 'expanded', label: t('groupCollapseExpandedOption') },
              { value: 'collapsed', label: t('groupCollapseCollapsedOption') },
              { value: 'remember', label: t('groupCollapseRememberOption') },
            ]}
            onChange={(value) =>
              setGroupCollapseMode(value as 'expanded' | 'collapsed' | 'remember')
            }
          />
        }
      />
      <SettingCell
        label={t('outlineDisplay')}
        description={t('outlineDisplayDescription')}
        status={null}
        action={
          <Select
            ariaLabel={t('outlineDisplay')}
            className={styles.interfaceSelect}
            value={outlineEnabled ? 'enabled' : 'disabled'}
            options={[
              { value: 'enabled', label: t('outlineEnabledOption') },
              { value: 'disabled', label: t('outlineDisabledOption') },
            ]}
            onChange={(value) => setOutlineEnabled(value === 'enabled')}
          />
        }
      />
      <SettingCell
        label={t('outlineDefaultState')}
        description={t('outlineDefaultStateDescription')}
        status={null}
        action={
          <Select
            ariaLabel={t('outlineDefaultState')}
            className={styles.interfaceSelect}
            disabled={!outlineEnabled}
            value={outlineDefaultCollapsed ? 'collapsed' : 'expanded'}
            options={[
              { value: 'expanded', label: t('outlineExpandedOption') },
              { value: 'collapsed', label: t('outlineCollapsedOption') },
            ]}
            onChange={(value) => setOutlineDefaultCollapsed(value === 'collapsed')}
          />
        }
      />
    </>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
