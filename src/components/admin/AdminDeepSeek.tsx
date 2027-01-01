import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import { errorText } from '../../services/backend.js'
import {
  fetchDeepseekConfig,
  saveDeepseekConfig,
  verifyDeepseekKey,
  type DeepseekConfig,
} from '../../services/deepseek.js'
import { setDeepseekDisabled, useSettings } from '../../services/settings.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import {
  IconCubeOutline16,
  IconRefreshOutline16,
  IconSettingsOutline16,
} from '../base/icons.js'
import { PageHeader, StatCard, StateCard } from './AdminCommon.js'
import styles from './Admin.module.css'

/** 加载中的旋转图标 */
const Spinner = () => (
  <span className={styles.spin}>
    <IconRefreshOutline16 />
  </span>
)

const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** DeepSeek 模型管理页：API Key 设置、启用/禁用云端模型 */
export const AdminDeepSeek = ({ siderCollapsed = false }: { siderCollapsed?: boolean }) => {
  const t = useTranslate()
  const [config, setConfig] = useState<DeepseekConfig | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [toggling, setToggling] = useState(false)

  const [keyOpen, setKeyOpen] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [keyError, setKeyError] = useState<string | null>(null)
  const [savingKey, setSavingKey] = useState(false)
  const {
    anchorRef: keyAnchorRef,
    floatingRef: keyFloatingRef,
    position: keyPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(keyOpen, {
    side: 'bottom',
    align: 'start',
    offset: 8,
    measureKey: keyError,
  })
  useDismiss(keyOpen, [keyAnchorRef, keyFloatingRef], () => {
    if (savingKey) {
      return
    }
    setKeyOpen(false)
    setKeyError(null)
  })
  const inFlightRef = useRef(false)

  const refresh = useCallback(async (silent = false) => {
    if (inFlightRef.current) {
      return
    }
    inFlightRef.current = true
    if (!silent) {
      setRefreshing(true)
    }
    try {
      const next = await fetchDeepseekConfig()
      setConfig(next)
      setLoadError(null)
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      inFlightRef.current = false
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const disabled = config?.disabled === true
  const configured = config?.configured === true

  const toggleDisabled = async () => {
    if (toggling || !config) {
      return
    }
    setToggling(true)
    setLoadError(null)
    try {
      const next = await saveDeepseekConfig({ disabled: !config.disabled })
      setConfig(next)
      setDeepseekDisabled(next.disabled)
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setToggling(false)
    }
  }

  const openKey = (anchor: HTMLButtonElement | null) => {
    keyAnchorRef.current = anchor
    setKeyInput('')
    setKeyError(null)
    setKeyOpen(true)
  }

  const syncKeyState = (next: DeepseekConfig) => {
    useSettings.setState({
      apiKey: next.configured ? next.keyMasked || '*'.repeat(8) : null,
    })
  }

  const saveKey = async () => {
    if (savingKey) {
      return
    }
    const value = keyInput.trim()
    if (!value) {
      setKeyError(t('deepseekKeyRequired'))
      return
    }
    setSavingKey(true)
    setKeyError(null)
    try {
      await verifyDeepseekKey(value)
      const next = await saveDeepseekConfig({ apiKey: value })
      setConfig(next)
      syncKeyState(next)
      setKeyInput('')
      setKeyOpen(false)
    } catch (error) {
      setKeyError(errorText(error))
    } finally {
      setSavingKey(false)
    }
  }

  const clearKey = async () => {
    if (savingKey) {
      return
    }
    setSavingKey(true)
    setKeyError(null)
    try {
      const next = await saveDeepseekConfig({ apiKey: '' })
      setConfig(next)
      syncKeyState(next)
      setKeyInput('')
      setKeyOpen(false)
    } catch (error) {
      setKeyError(errorText(error))
    } finally {
      setSavingKey(false)
    }
  }

  return (
    <div className={siderCollapsed ? `${styles.page} ${styles.pageCollapsed}` : styles.page}>
      <div className={styles.inner}>
        <PageHeader
          eyebrow={t('adminDeepseekEyebrow')}
          icon={<IconCubeOutline16 />}
          title={t('navDeepseek')}
          subtitle={t('adminDeepseekSubtitle')}
          actions={
            <>
              <span
                className={`${styles.pill} ${
                  disabled ? styles.pillOffline : configured ? styles.pillOnline : styles.pillOffline
                }`}
              >
                <span className={styles.dot} />
                {disabled
                  ? t('deepseekDisabledStatus')
                  : configured
                    ? t('deepseekEnabledStatus')
                    : t('deepseekNotConfigured')}
              </span>
              <button
                type="button"
                className={styles.btn}
                disabled={refreshing}
                onClick={() => void refresh()}
              >
                {refreshing ? <Spinner /> : <IconRefreshOutline16 />}
                {t('ollamaRefresh')}
              </button>
            </>
          }
        />

        <div className={styles.toolbar}>
          <div className={styles.toolbarGroup}>
            <button
              type="button"
              className={styles.btn}
              disabled={disabled || !config}
              onClick={(event) => openKey(event.currentTarget)}
            >
              <IconSettingsOutline16 />
              {t('deepseekKeySettings')}
            </button>
            <button
              type="button"
              className={`${styles.btn} ${disabled ? styles.btnSoft : ''}`}
              disabled={toggling || !config}
              onClick={() => void toggleDisabled()}
            >
              {toggling ? <Spinner /> : null}
              {disabled ? t('deepseekEnable') : t('deepseekDisable')}
            </button>
          </div>
        </div>

        {!config && !loadError ? (
          <StateCard icon={<IconCubeOutline16 />} title={t('deepseekLoading')} />
        ) : disabled ? (
          <StateCard
            icon={<IconCubeOutline16 />}
            title={t('deepseekDisabledTitle')}
            text={t('deepseekDisabledDescription')}
          />
        ) : config ? (
          <>
            <div className={`${styles.statGrid} ${styles.cols4}`}>
              <StatCard
                tone="brand"
                icon={<IconCubeOutline16 />}
                label={t('deepseekStatStatus')}
                value={t('deepseekEnabledStatus')}
                caption={t('deepseekStatStatusCaption')}
              />
              <StatCard
                tone={configured ? 'green' : 'amber'}
                icon={<IconSettingsOutline16 />}
                label={t('deepseekStatKey')}
                value={configured ? t('deepseekKeyConfigured') : t('deepseekKeyUnconfigured')}
                caption={configured ? config.keyMasked || '—' : t('deepseekKeyCaptionEmpty')}
              />
              <StatCard
                tone="violet"
                icon={<IconCubeOutline16 />}
                label={t('deepseekStatModels')}
                value={2}
                unit={t('deepseekUnitCount')}
                caption={t('deepseekModelList')}
              />
              <StatCard
                tone="amber"
                icon={<IconRefreshOutline16 />}
                label={t('deepseekStatEndpoint')}
                value={hostOf(config.baseUrl)}
                caption={t('deepseekStatEndpointCaption')}
              />
            </div>

            <div className={styles.toolCard}>
              <span className={styles.toolIcon}>
                <IconSettingsOutline16 />
              </span>
              <div className={styles.toolMain}>
                <div className={styles.toolTitle}>{t('deepseekKeyCardTitle')}</div>
                <div className={styles.toolDesc}>
                  {configured
                    ? t('deepseekKeyCardDescConfigured')
                    : t('deepseekKeyCardDescUnconfigured')}
                </div>
              </div>
              <button
                type="button"
                className={styles.btn}
                onClick={(event) => openKey(event.currentTarget)}
              >
                {t('deepseekKeySettings')}
              </button>
            </div>
          </>
        ) : null}

        {loadError ? <p className={styles.formError}>{loadError}</p> : null}
      </div>

      {keyOpen
        ? createPortal(
            <div
              ref={keyFloatingRef}
              className={styles.paramPopover}
              style={keyPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
            >
              <div className={styles.popFields}>
                <label className={styles.popField}>
                  <span className={styles.popLabelRow}>
                    <span className={styles.popLabel}>{t('deepseekKeyLabel')}</span>
                    <span className={styles.popRange}>{t('deepseekKeyRange')}</span>
                  </span>
                  <input
                    className={styles.popInput}
                    type="password"
                    value={keyInput}
                    placeholder={
                      configured && config?.keyMasked ? config.keyMasked : t('deepseekKeyPlaceholder')
                    }
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                    onChange={(event) => {
                      setKeyInput(event.target.value)
                      setKeyError(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        void saveKey()
                      }
                    }}
                  />
                </label>
              </div>
              {keyError ? <div className={styles.popError}>{keyError}</div> : null}
              <div className={styles.popFooter}>
                {configured ? (
                  <button
                    type="button"
                    className={styles.popReset}
                    disabled={savingKey}
                    onClick={() => void clearKey()}
                  >
                    {t('deepseekKeyClear')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={styles.popPrimary}
                  disabled={savingKey}
                  onClick={() => void saveKey()}
                >
                  {savingKey ? <Spinner /> : null}
                  {savingKey ? t('deepseekKeyVerifying') : t('deepseekKeySave')}
                </button>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  )
}
