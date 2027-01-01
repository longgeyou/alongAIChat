import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconGlobeLanguageOutline14,
  IconPaperclipOutline16,
  IconSendOutline16,
  IconStopFill16,
} from '../base/icons.js'
import {
  MAX_TOKENS_LIMIT,
  MODELS,
  setMaxTokens,
  setModel,
  setOllamaModel,
  setOllamaThink,
  setProvider,
  setReasoningEffort,
  setSearch,
  setTemperature,
  useSettings,
} from '../../services/settings.js'
import { fetchOllamaOverview, type OllamaOverview } from '../../services/ollama.js'
import type { ChatModel, ReasoningEffort } from '../../services/api/types.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { IconButton } from '../base/IconButton.js'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

const MODEL_LABELS: Record<ChatModel, string> = {
  'deepseek-flash': 'DeepSeek-V4.1-Flash',
  'deepseek-v4-pro': 'DeepSeek-V4-Pro',
}

const REASONING_OPTIONS: readonly ReasoningEffort[] = ['none', 'low', 'high', 'max']

/** 输入框：自适应高度的文本框 + 语音 / 上传 / 智能搜索 + 模型选择与发送 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const reasoningEffort = useSettings((state) => state.reasoningEffort)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const model = useSettings((state) => state.model)
  const provider = useSettings((state) => state.provider)
  const ollamaModel = useSettings((state) => state.ollamaModel)
  const ollamaThink = useSettings((state) => state.ollamaThink)
  const ollamaDisabled = useSettings((state) => state.ollamaDisabled)
  const deepseekDisabled = useSettings((state) => state.deepseekDisabled)
  const search = useSettings((state) => state.search)
  const usingOllama = provider === 'ollama' && !ollamaDisabled
  const usingDeepseek = provider === 'deepseek' && !deepseekDisabled
  const ollamaFileToolEnabled = useSettings((state) => state.ollamaFileToolEnabled)
  const ollamaWebSearchEnabled = useSettings((state) => state.ollamaWebSearchEnabled)
  const searchUnavailable = usingOllama ? !ollamaWebSearchEnabled : model === 'deepseek-v4-pro'
  const attachmentsUnavailable = usingOllama
    ? !ollamaFileToolEnabled
    : model === 'deepseek-v4-pro'
  const attachmentsUnavailableText = t(
    usingOllama ? 'attachmentsUnavailableOllamaTool' : 'attachmentsUnavailablePro'
  )
  const searchUnavailableText = usingOllama
    ? t('searchUnavailableOllama')
    : t('searchUnavailablePro')
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [modelMenuView, setModelMenuView] = useState<
    'root' | 'model' | 'effort' | 'advanced' | 'local'
  >('root')
  const menuView =
    (ollamaDisabled && modelMenuView === 'local') ||
    (deepseekDisabled &&
      (modelMenuView === 'model' ||
        modelMenuView === 'effort' ||
        modelMenuView === 'advanced'))
      ? 'root'
      : modelMenuView
  const [localOverview, setLocalOverview] = useState<OllamaOverview | null>(null)
  const [localLoading, setLocalLoading] = useState(false)
  const openLocalModels = () => {
    if (useSettings.getState().ollamaDisabled) {
      return
    }
    setModelMenuView('local')
    setLocalLoading(true)
    void fetchOllamaOverview()
      .then((overview) => setLocalOverview(overview))
      .catch(() => setLocalOverview(null))
      .finally(() => setLocalLoading(false))
  }
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)
  const {
    anchorRef: modelAnchorRef,
    floatingRef: modelFloatingRef,
    position: modelMenuPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(modelMenuOpen, {
    side: 'top',
    align: 'end',
    offset: 8,
    // 本地模型子菜单从加载态切换为列表时高度会变化，需在绘制前同步重新测量，避免位置闪动
    measureKey: `${modelMenuView}:${localLoading ? 'loading' : 'ready'}:${
      localOverview ? `${localOverview.online ? 'online' : 'offline'}:${localOverview.models.length}` : 'none'
    }`,
  })
  const closeModelMenu = () => {
    setModelMenuOpen(false)
    setModelMenuView('root')
  }
  useDismiss(modelMenuOpen, [modelAnchorRef, modelFloatingRef], closeModelMenu)
  useEffect(() => {
    if (ollamaDisabled && modelMenuView === 'local') {
      setModelMenuView('root')
    }
    if (
      deepseekDisabled &&
      (modelMenuView === 'model' ||
        modelMenuView === 'effort' ||
        modelMenuView === 'advanced')
    ) {
      setModelMenuView('root')
    }
  }, [ollamaDisabled, deepseekDisabled, modelMenuView])
  const effortLabel = (effort: ReasoningEffort) =>
    t(
      effort === 'none'
        ? 'reasoningEffortNone'
        : effort === 'low'
          ? 'reasoningEffortLow'
          : effort === 'high'
            ? 'reasoningEffortHigh'
            : 'reasoningEffortMax'
    )

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t])

  // DeepSeek V4 Pro 不支持服务端工具；切换模型后同步关闭搜索，避免开关显示与请求不一致。
  useEffect(() => {
    if (!usingOllama && model === 'deepseek-v4-pro' && search) {
      setSearch(false)
    }
  }, [search, usingOllama, model])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0) {
      return
    }
    if (attachmentsUnavailable) {
      showToast({
        key: usingOllama ? 'attachmentsUnavailableOllamaTool' : 'attachmentsUnavailablePro',
      })
      return
    }
    if (useChatStore.getState().importingHistory) {
      return
    }
    if (!usingOllama) {
      if (deepseekDisabled) {
        showToast({ key: 'deepseekDisabledToast' })
        return
      }
      if (!ensureApiKey()) {
        return
      }
    }
    const error = addDraftFiles(
      sessionId,
      files,
      useSettings.getState().apiKey ?? '',
      usingOllama
    )
    if (error) {
      showToast(error)
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      if (
        !useChatStore.getState().importingHistory &&
        (usingOllama || (!deepseekDisabled && ensureApiKey()))
      ) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '', usingOllama)
      }
    },
    [sessionId, usingOllama, deepseekDisabled]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  // 移动端录音时用频谱替代输入框内容
  const recording = voice.status === 'recording'

  // 排队、上传中或上传失败的附件都留在输入框，全部上传成功后才能发送。
  // v4-pro 不支持附件；切换模型后若草稿里还有附件，先阻止发送。
  const attachmentsBlocked = attachmentsUnavailable && attachments.length > 0
  const canSend =
    !importingHistory && !streaming && voice.status === 'idle' && draftReady && !attachmentsBlocked

  const send = () => {
    if (attachmentsBlocked) {
      showToast({
        key: usingOllama ? 'attachmentsUnavailableOllamaTool' : 'attachmentsUnavailablePro',
      })
      return
    }
    if (
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    ) {
      return
    }
    if (usingOllama) {
      if (!ollamaModel) {
        showToast({ key: 'ollamaSelectModelFirst' })
        return
      }
    } else if (!usingDeepseek) {
      showToast({ key: 'deepseekDisabledToast' })
      return
    } else if (!ensureApiKey()) {
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={clsx(styles.textarea, recording && isMobile && styles.textareaHidden)}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        {recording && isMobile ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 左侧：语音输入 / 上传文件 / 联网搜索 */}
        <div ref={togglesRef} className={styles.toggles}>
          <VoiceButton
            status={voice.status}
            disabled={!voice.available}
            seconds={voice.seconds}
            onClick={() => {
              if (
                voice.status !== 'idle' ||
                (!useChatStore.getState().importingHistory && ensureApiKey())
              ) {
                void voice.toggle()
              }
            }}
          />
          <IconButton
            size="m"
            tone="primary"
            icon={<IconPaperclipOutline16 />}
            tooltip={attachmentsUnavailable ? attachmentsUnavailableText : t('uploadFile')}
            disabled={importingHistory || attachmentsUnavailable}
            onClick={() => (usingOllama || (!deepseekDisabled && ensureApiKey())) && fileInputRef.current?.click()}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={ACCEPT}
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          <Tooltip
            content={
              searchUnavailable
                ? searchUnavailableText
                : t('deactivatedSearchTooltip')
            }
          >
            <button
              type="button"
              className={clsx(
                styles.toggle,
                search && !searchUnavailable && styles.selected,
                searchUnavailable && styles.toggleUnavailable
              )}
              aria-label={t('search')}
              aria-pressed={search && !searchUnavailable}
              aria-disabled={searchUnavailable}
              onClick={() => {
                if (!searchUnavailable) {
                  setSearch(!search)
                }
              }}
            >
              <IconGlobeLanguageOutline14 />
              <span className={styles.toggleLabel}>{t('search')}</span>
            </button>
          </Tooltip>
        </div>
        {/* 右侧：模型选择和参数 + 提交 */}
        <div className={styles.right}>
          <button
            ref={modelAnchorRef}
            type="button"
            className={clsx(styles.modelTrigger, modelMenuOpen && styles.modelTriggerOpen)}
            aria-haspopup="menu"
            aria-expanded={modelMenuOpen}
            onClick={() => {
              if (modelMenuOpen) {
                closeModelMenu()
              } else {
                setModelMenuView('root')
                setModelMenuOpen(true)
              }
            }}
          >
            <span className={styles.modelTriggerName}>
              {usingOllama ? ollamaModel || t('modelMenuLocalModel') : MODEL_LABELS[model]}
            </span>
            <span className={styles.modelTriggerEffort}>
              {usingOllama
                ? ollamaThink
                  ? t('ollamaThinkOn')
                  : t('ollamaThinkOff')
                : effortLabel(reasoningEffort)}
            </span>
            <span className={styles.modelTriggerArrow}>
              <IconChevronDownOutline14 />
            </span>
          </button>
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {modelMenuOpen
        ? createPortal(
            <div
              ref={modelFloatingRef}
              className={styles.modelMenu}
              style={modelMenuPosition ?? { top: 0, left: 0, visibility: 'hidden' }}
              role="menu"
            >
              {menuView === 'root' ? (
                <>
                  {ollamaDisabled && deepseekDisabled ? (
                    <div className={styles.modelMenuStatus}>{t('modelMenuAllDisabled')}</div>
                  ) : null}
                  {!deepseekDisabled ? (
                    <>
                  <div className={styles.modelMenuSection}>{t('providerDeepseek')}</div>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.modelMenuRow}
                    onClick={() => setModelMenuView('model')}
                  >
                    <span>{t('modelMenuModel')}</span>
                    <span className={styles.modelMenuValue}>
                      {MODEL_LABELS[model]}
                      <IconChevronRightOutline14 />
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.modelMenuRow}
                    onClick={() => setModelMenuView('effort')}
                  >
                    <span>{t('modelMenuReasoning')}</span>
                    <span className={styles.modelMenuValue}>
                      {effortLabel(reasoningEffort)}
                      <IconChevronRightOutline14 />
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={styles.modelMenuRow}
                    onClick={() => setModelMenuView('advanced')}
                  >
                    <span>{t('modelMenuAdvanced')}</span>
                    <span className={styles.modelMenuValue}>
                      <IconChevronRightOutline14 />
                    </span>
                  </button>
                    </>
                  ) : null}
                  {!ollamaDisabled ? (
                    <>
                      <div className={styles.modelMenuSection}>{t('providerOllama')}</div>
                      <button
                        type="button"
                        role="menuitem"
                        className={styles.modelMenuRow}
                        onClick={openLocalModels}
                      >
                        <span>{t('modelMenuLocalModel')}</span>
                        <span className={styles.modelMenuValue}>
                          {ollamaModel || t('modelMenuNotSelected')}
                          <IconChevronRightOutline14 />
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className={clsx(styles.modelMenuRow, styles.modelMenuRowSwitch)}
                        onClick={() => setOllamaThink(!ollamaThink)}
                      >
                        <span>{t('modelMenuThink')}</span>
                        <span
                          className={clsx(
                            styles.modelMenuSwitch,
                            ollamaThink && styles.modelMenuSwitchOn
                          )}
                          aria-hidden="true"
                        >
                          <span />
                        </span>
                      </button>
                    </>
                  ) : null}
                </>
              ) : menuView === 'model' ? (
                <div className={styles.modelMenuList}>
                  {MODELS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="menuitem"
                      className={clsx(
                        styles.modelMenuRow,
                        !usingOllama && model === item && styles.modelMenuRowActive
                      )}
                      onClick={() => {
                        setModel(item)
                        setProvider('deepseek')
                        if (item === 'deepseek-v4-pro') {
                          setSearch(false)
                        }
                        closeModelMenu()
                      }}
                    >
                      <span>{MODEL_LABELS[item]}</span>
                      {!usingOllama && model === item ? <IconCheckOutline16 /> : null}
                    </button>
                  ))}
                </div>
              ) : menuView === 'effort' ? (
                <div className={styles.modelMenuList}>
                  {REASONING_OPTIONS.map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="menuitem"
                      className={clsx(
                        styles.modelMenuRow,
                        reasoningEffort === item && styles.modelMenuRowActive
                      )}
                      onClick={() => {
                        setReasoningEffort(item)
                        closeModelMenu()
                      }}
                    >
                      <span>{effortLabel(item)}</span>
                      {reasoningEffort === item ? <IconCheckOutline16 /> : null}
                    </button>
                  ))}
                </div>
              ) : menuView === 'local' ? (
                <div className={styles.modelMenuList}>
                  {localLoading ? (
                    <div className={styles.modelMenuStatus}>{t('localModelsLoading')}</div>
                  ) : !localOverview || !localOverview.online ? (
                    <div className={styles.modelMenuStatus}>
                      <span>{t('localModelsOffline')}</span>
                      <button
                        type="button"
                        className={styles.modelMenuRetry}
                        onClick={openLocalModels}
                      >
                        {t('retry')}
                      </button>
                    </div>
                  ) : localOverview.models.length === 0 ? (
                    <div className={styles.modelMenuStatus}>{t('localModelsEmpty')}</div>
                  ) : (
                    localOverview.models.map((item) => (
                      <button
                        key={item.name}
                        type="button"
                        role="menuitem"
                        className={clsx(
                          styles.modelMenuRow,
                          usingOllama && ollamaModel === item.name && styles.modelMenuRowActive
                        )}
                        onClick={() => {
                          setOllamaModel(item.name)
                          setProvider('ollama')
                          closeModelMenu()
                        }}
                      >
                        <span className={styles.modelMenuModelName}>
                          {item.name}
                          {item.running ? (
                            <span className={styles.modelMenuRunning}>
                              {t('localModelsRunning')}
                            </span>
                          ) : null}
                        </span>
                        {usingOllama && ollamaModel === item.name ? <IconCheckOutline16 /> : null}
                      </button>
                    ))
                  )}
                </div>
              ) : (
                <AdvancedParameters />
              )}
            </div>,
            document.body
          )
        : null}
      {dragging ? <DragMask /> : null}
    </div>
  )
}

/**
 * 模型菜单里的高级参数：最大输出与温度。数值输入允许暂时留空或输入一半，
 * 只有合法值才写入设置；失焦后恢复为当前实际生效的值。
 */
const AdvancedParameters = () => {
  const t = useTranslate()
  const model = useSettings((state) => state.model)
  const maxTokens = useSettings((state) => state.maxTokens)
  const temperature = useSettings((state) => state.temperature)
  const [maxTokensText, setMaxTokensText] = useState(maxTokens?.toString() ?? '')
  const [temperatureText, setTemperatureText] = useState(temperature?.toString() ?? '')
  const [maxTokensInvalid, setMaxTokensInvalid] = useState(false)
  const [temperatureInvalid, setTemperatureInvalid] = useState(false)

  const changeMaxTokens = (value: string) => {
    setMaxTokensText(value)
    if (value.trim() === '') {
      setMaxTokens(null)
      setMaxTokensInvalid(false)
      return
    }
    const parsed = Number(value)
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_TOKENS_LIMIT) {
      setMaxTokens(parsed)
      setMaxTokensInvalid(false)
    } else {
      setMaxTokensInvalid(true)
    }
  }

  const changeTemperature = (value: string) => {
    setTemperatureText(value)
    if (value.trim() === '') {
      setTemperature(null)
      setTemperatureInvalid(false)
      return
    }
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 2) {
      setTemperature(parsed)
      setTemperatureInvalid(false)
    } else {
      setTemperatureInvalid(true)
    }
  }

  const reset = () => {
    setMaxTokens(null)
    setTemperature(null)
    setMaxTokensText('')
    setTemperatureText('')
    setMaxTokensInvalid(false)
    setTemperatureInvalid(false)
  }

  return (
    <div className={styles.advancedPanel}>
      <div className={styles.parameterGrid}>
        <label className={styles.parameterField}>
          <span className={styles.parameterLabelRow}>
            <span className={styles.parameterLabel}>{t('maxTokensLabel')}</span>
            <span className={styles.parameterRange}>{t('maxTokensRange')}</span>
          </span>
          <input
            className={clsx(styles.parameterControl, maxTokensInvalid && styles.parameterInvalid)}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_TOKENS_LIMIT}
            step={1}
            value={maxTokensText}
            placeholder={t('maxTokensPlaceholder')}
            aria-invalid={maxTokensInvalid}
            onChange={(event) => changeMaxTokens(event.target.value)}
            onBlur={() => {
              setMaxTokensText(maxTokens === null ? '' : String(maxTokens))
              setMaxTokensInvalid(false)
            }}
          />
        </label>
        <label className={styles.parameterField}>
          <span className={styles.parameterLabelRow}>
            <span className={styles.parameterLabel}>{t('temperatureLabel')}</span>
            <span className={styles.parameterRange}>{t('temperatureRange')}</span>
          </span>
          <input
            className={clsx(styles.parameterControl, temperatureInvalid && styles.parameterInvalid)}
            type="number"
            inputMode="decimal"
            min={0}
            max={2}
            step={0.1}
            value={temperatureText}
            placeholder={t('temperaturePlaceholder')}
            aria-invalid={temperatureInvalid}
            onChange={(event) => changeTemperature(event.target.value)}
            onBlur={() => {
              setTemperatureText(temperature === null ? '' : String(temperature))
              setTemperatureInvalid(false)
            }}
          />
        </label>
      </div>
      {model === 'deepseek-v4-pro' ? (
        <div className={styles.parameterNotice}>{t('proModelNotice')}</div>
      ) : null}
      <div className={styles.parameterFooter}>
        <button type="button" className={styles.parameterReset} onClick={reset}>
          {t('resetParameters')}
        </button>
      </div>
    </div>
  )
}
