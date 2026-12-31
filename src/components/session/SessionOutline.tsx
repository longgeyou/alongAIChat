import clsx from 'clsx'
import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  OUTLINE_WIDTH_MAX,
  OUTLINE_WIDTH_MIN,
  setOutlineWidth,
  useSettings,
} from '../../services/settings.js'
import type { Session } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { IconEyeOffOutline16, IconEyeOutline16, IconPanelRightOutline16 } from '../base/icons.js'
import styles from './SessionView.module.css'

const QUESTION_LIMIT = 48

const questionLabel = (content: string): string => {
  const line = content.trim().split('\n')[0]?.replace(/\s+/g, ' ').trim() ?? ''
  const chars = Array.from(line)
  return chars.length > QUESTION_LIMIT ? `${chars.slice(0, QUESTION_LIMIT).join('')}…` : line
}

/** 会话右侧的问答大纲：点击问题快速跳到对应轮次，滚动时高亮当前问题。 */
export const SessionOutline = ({ session }: { session: Session }) => {
  const t = useTranslate()
  const questions = useMemo(
    () =>
      getVisibleMessages(session)
        .filter((message) => message.role === 'user')
        .map((message, index) => ({
          id: message.id,
          label:
            questionLabel(message.content) ||
            message.files[0]?.name ||
            t('sessionOutlineQuestion', { index: index + 1 }),
        })),
    [session, t]
  )
  const outlineEnabled = useSettings((state) => state.outlineEnabled)
  const defaultCollapsed = useSettings((state) => state.outlineDefaultCollapsed)
  const outlineWidth = useSettings((state) => state.outlineWidth)
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [contentHidden, setContentHidden] = useState(false)
  const [resizingWidth, setResizingWidth] = useState<number | null>(null)
  const [activeId, setActiveId] = useState<string | null>(questions[0]?.id ?? null)

  // 设置里的“默认状态”变化时，当前会话立即跟随，而不是等下次打开。
  useEffect(() => {
    setCollapsed(defaultCollapsed)
  }, [defaultCollapsed, session.id])

  useEffect(() => {
    setContentHidden(false)
  }, [session.id])

  useEffect(() => {
    if (!outlineEnabled || collapsed || questions.length === 0) {
      return
    }
    const nodes = questions
      .map((question) =>
        document.querySelector<HTMLElement>(
          `[data-question-id="${CSS.escape(question.id)}"]`
        )
      )
      .filter((node): node is HTMLElement => node !== null)
    const scroller = nodes[0]?.closest<HTMLElement>('[data-message-scroll]')
    if (!scroller) {
      return
    }
    const updateActive = () => {
      const threshold = scroller.getBoundingClientRect().top + 96
      let current = questions[0].id
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= threshold) {
          current = node.dataset.questionId ?? current
        }
      }
      setActiveId(current)
    }
    updateActive()
    scroller.addEventListener('scroll', updateActive, { passive: true })
    return () => scroller.removeEventListener('scroll', updateActive)
  }, [collapsed, outlineEnabled, questions])

  if (!outlineEnabled || questions.length === 0) {
    return null
  }

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (collapsed) {
      return
    }
    event.preventDefault()
    const startX = event.clientX
    const startWidth = resizingWidth ?? outlineWidth
    let latest = startWidth
    const onMove = (moveEvent: PointerEvent) => {
      latest = Math.min(
        OUTLINE_WIDTH_MAX,
        Math.max(OUTLINE_WIDTH_MIN, Math.round(startWidth + startX - moveEvent.clientX))
      )
      setResizingWidth(latest)
    }
    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.style.removeProperty('cursor')
      document.body.style.removeProperty('user-select')
      setResizingWidth(null)
      setOutlineWidth(latest)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  return (
    <>
      <aside
        className={clsx(
          styles.outline,
          collapsed && styles.outlineCollapsed,
          resizingWidth !== null && styles.outlineResizing
        )}
        style={collapsed ? undefined : { width: resizingWidth ?? outlineWidth }}
        aria-label={t('sessionOutline')}
        aria-hidden={collapsed || undefined}
      >
        {collapsed ? null : (
          <div
            className={clsx(
              styles.outlineResizeHandle,
              resizingWidth !== null && styles.outlineResizeHandleActive
            )}
            role="separator"
            aria-orientation="vertical"
            aria-label={t('resizeSidebar')}
            onPointerDown={startResize}
          />
        )}
        <div className={styles.outlineExpanded}>
          <div className={styles.outlineHeader}>
            <IconButton
              size="m"
              icon={<IconPanelRightOutline16 />}
              tooltip={t('collapseSiderbarButton')}
              tooltipPlacement="bottom"
              onClick={() => setCollapsed(true)}
            />
          </div>
          <nav className={styles.outlineNav}>
            {questions.map((question, index) => (
              <button
                key={question.id}
                type="button"
                className={clsx(
                  styles.outlineItem,
                  question.id === activeId && styles.outlineItemActive
                )}
                aria-current={question.id === activeId ? 'true' : undefined}
                title={question.label}
                onClick={() => {
                  const node = document.querySelector<HTMLElement>(
                    `[data-question-id="${CSS.escape(question.id)}"]`
                  )
                  node?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  setActiveId(question.id)
                }}
              >
                <span className={styles.outlineIndex}>{index + 1}</span>
                <span className={styles.outlineLabel}>{question.label}</span>
              </button>
            ))}
          </nav>
        </div>
      </aside>
      {contentHidden ? <div className={styles.outlineHiddenMask} aria-hidden="true" /> : null}
      {collapsed ? (
        <div className={styles.outlineCollapsedGroup}>
          <IconButton
            size="m"
            tone="primary"
            icon={<IconPanelRightOutline16 />}
            tooltip={t('expandSiderbarButton')}
            tooltipPlacement="bottom"
            onClick={() => {
              setContentHidden(false)
              setCollapsed(false)
            }}
          />
          <IconButton
            size="m"
            tone="primary"
            icon={contentHidden ? <IconEyeOutline16 /> : <IconEyeOffOutline16 />}
            tooltip={contentHidden ? t('outlineShow') : t('outlineHide')}
            tooltipPlacement="bottom"
            onClick={() => setContentHidden((value) => !value)}
          />
        </div>
      ) : null}
    </>
  )
}
