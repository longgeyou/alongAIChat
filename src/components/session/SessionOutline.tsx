import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { useSettings } from '../../services/settings.js'
import type { Session } from '../../services/chat/types.js'
import { IconChevronRightOutline14 } from '../base/icons.js'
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
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [activeId, setActiveId] = useState<string | null>(questions[0]?.id ?? null)

  // 设置里的“默认状态”变化时，当前会话立即跟随，而不是等下次打开。
  useEffect(() => {
    setCollapsed(defaultCollapsed)
  }, [defaultCollapsed, session.id])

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

  if (collapsed) {
    return (
      <aside
        className={clsx(styles.outline, styles.outlineCollapsed)}
        aria-label={t('sessionOutline')}
      >
        <button
          type="button"
          className={styles.outlineExpand}
          aria-label={t('outlineExpandRail')}
          title={t('outlineExpandRail')}
          onClick={() => setCollapsed(false)}
        >
          <span className={styles.outlineExpandIcon}>
            <IconChevronRightOutline14 />
          </span>
          <span className={styles.outlineExpandText}>{t('sessionOutline')}</span>
        </button>
      </aside>
    )
  }

  return (
    <aside className={styles.outline} aria-label={t('sessionOutline')}>
      <div className={styles.outlineHeader}>
        <div className={styles.outlineTitle}>{t('sessionOutline')}</div>
        <button
          type="button"
          className={styles.outlineToggle}
          aria-label={t('outlineCollapse')}
          title={t('outlineCollapse')}
          onClick={() => setCollapsed(true)}
        >
          {t('outlineCollapse')}
          <IconChevronRightOutline14 />
        </button>
      </div>
      <nav className={styles.outlineNav}>
        {questions.map((question, index) => (
          <button
            key={question.id}
            type="button"
            className={clsx(styles.outlineItem, question.id === activeId && styles.outlineItemActive)}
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
    </aside>
  )
}
