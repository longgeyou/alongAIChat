import clsx from 'clsx'
import { useRef, useState, type ReactNode } from 'react'
import {
  IconBoltOutline16,
  IconCoinOutline16,
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconLoadingOutline16,
  IconPanelLeftOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import { PixelCat } from '../base/PixelCat.js'
import { BrandMark } from '../base/BrandMark.js'
import {
  BRAND_COLORS,
  BRAND_ICONS,
  BRAND_TEXT_LIMIT,
  brandColorValue,
  type BrandColorId,
  type BrandIcon,
} from '../../app/brand.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  exportHistoryText,
  importHistory,
} from '../../services/chat/backup.js'
import { BillingSettings } from './BillingSettings.js'
import { useIsMobile } from '../../app/viewport.js'
import { useChatStore } from '../../services/chat/store.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setBrandColor,
  setBrandIcon,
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
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、语言、朗读音色、位置）、「界面设置」（标题、会话列表、分组、问答大纲）、「Token 计费」（价格与每周高峰时段）与「数据管理」（API Key、导入、导出、删除）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const historyImport = useHistoryImport()
  return open ? <SettingsContent historyImport={historyImport} /> : null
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
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

const SettingsContent = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  // 切换分组不丢失正在输入的 API Key
  const apiKeyEditor = useApiKeyEditor()
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={clsx(
          styles.dialog,
          section === 'billing' && styles.dialogBilling,
          section === 'interface' && styles.dialogInterface
        )}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            historyImport.dismiss()
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={section === item.value}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className={styles.content}>
          {section === 'general' ? (
            <>
              <ThemeSetting />
              <LocaleSetting />
              <TtsVoiceSetting />
              <LocationSetting />
            </>
          ) : section === 'interface' ? (
            <InterfaceSettings />
          ) : section === 'billing' ? (
            <BillingSettings />
          ) : (
            <>
              <ApiKeyField editor={apiKeyEditor} />
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <ExportText disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
              {isMobile ? <ApiKeyConfirm editor={apiKeyEditor} /> : null}
            </>
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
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
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'pixel',
    label: 'avatarMenuSettingsDialogThemeSelectPixelOption',
    icon: <PixelCat size={18} />,
  },
  {
    value: 'cyber',
    label: 'avatarMenuSettingsDialogThemeSelectCyberOption',
    icon: <IconBoltOutline16 />,
  },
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
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：像素猫头（默认）、赛博朋克、浅色、深色、跟随系统五个选块。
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

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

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
  rocket: 'brandIconRocket',
  leaf: 'brandIconLeaf',
  star: 'brandIconStar',
  moon: 'brandIconMoon',
  flame: 'brandIconFlame',
  orbit: 'brandIconOrbit',
  cube: 'brandIconCube',
}

const BRAND_COLOR_LABELS: Record<BrandColorId, TranslationKey> = {
  auto: 'brandColorAuto',
  ink: 'brandColorInk',
  terracotta: 'brandColorTerracotta',
  sage: 'brandColorSage',
  ocean: 'brandColorOcean',
  violet: 'brandColorViolet',
  rose: 'brandColorRose',
  amber: 'brandColorAmber',
  slate: 'brandColorSlate',
}

const InterfaceSettings = () => {
  const t = useTranslate()
  const brandIcon = useSettings((state) => state.brandIcon)
  const brandText = useSettings((state) => state.brandText)
  const brandColor = useSettings((state) => state.brandColor)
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
                  style={selected ? { color: brandColorValue(brandColor) } : undefined}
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
        label={t('brandColorLabel')}
        description={t('brandColorDescription')}
        status={null}
        action={
          <div className={styles.brandColorGrid}>
            {BRAND_COLORS.map((color) => {
              const selected = brandColor === color.id
              return (
                <button
                  key={color.id}
                  type="button"
                  className={clsx(styles.brandColorButton, selected && styles.brandColorSelected)}
                  aria-label={t(BRAND_COLOR_LABELS[color.id])}
                  aria-pressed={selected}
                  title={t(BRAND_COLOR_LABELS[color.id])}
                  onClick={() => setBrandColor(color.id)}
                >
                  <span
                    className={styles.brandColorSwatch}
                    style={{ backgroundColor: color.value }}
                  />
                </button>
              )
            })}
          </div>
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
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState<{ processed: number; total?: number } | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setProgress({ processed: 0 })
    setStatus(null)
    try {
      const count = await importHistory(file, (processed, total) =>
        setProgress({ processed, total })
      )
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setProgress(null)
    }
  }

  return {
    file,
    busy: progress !== null,
    progress,
    status,
    select: setFile,
    cancel: () => setFile(null),
    dismiss: () => {
      setFile(null)
      setStatus(null)
    },
    confirm,
  }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const { progress } = historyImport

  return (
    <SettingCell
      className={progress ? styles.importing : undefined}
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            aria-busy={historyImport.busy}
            aria-label={historyImport.busy ? t('historyImport') : undefined}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {progress ? (
              <IconLoadingOutline16 />
            ) : (
              <>
                <IconUploadOutline14 />
                {t('upload')}
              </>
            )}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
          {progress?.total !== undefined && (
            <div className={styles.importProgress}>
              <div
                className={styles.importTrack}
                role="progressbar"
                aria-label={t('historyImport')}
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.processed}
              >
                <span
                  style={{
                    width: `${progress.total ? (progress.processed / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <span>
                {progress.processed} / {progress.total}
              </span>
            </div>
          )}
        </>
      }
    />
  )
}

/** 触发浏览器下载；延迟释放 URL，避免部分浏览器取消下载。 */
const downloadBlob = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      downloadBlob(name, blob)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}

/** 将全部会话的用户问题与回答正文导出为 TXT 文件并下载 */
const ExportText = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistoryText()
      downloadBlob(name, blob)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportTextLabel')}
      description={t('historyExportTextDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportTextDownload')}
        </Button>
      }
    />
  )
}
