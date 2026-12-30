import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss } from './anchored.js'
import { IconCheckOutline16 } from './icons.js'
import styles from './Menu.module.css'

export type MenuOption = {
  key: string
  label: string
  icon?: ReactNode
  danger?: boolean
  checked?: boolean
  disabled?: boolean
  /** 分组标题：不可点击、不触发菜单关闭 */
  heading?: boolean
  dividerBefore?: boolean
  onSelect?: () => void
}

/** 点击触发，向下展开；点外部或 Esc 关闭 */
export const Menu = ({
  options,
  children,
}: {
  options: MenuOption[]
  children: (props: { open: boolean; toggle: () => void }) => ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  // 左侧对齐并再左移 5px，让菜单文字与触发元素图标对齐
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLSpanElement, HTMLDivElement>(
    open,
    { align: 'start', alignOffset: -5, offset: 4 }
  )
  useDismiss(open, [anchorRef, floatingRef], close)

  return (
    <>
      <span ref={anchorRef} className={styles.anchor}>
        {children({ open, toggle: () => setOpen((value) => !value) })}
      </span>
      {open
        ? createPortal(
            <div
              ref={floatingRef}
              className={styles.menu}
              style={position ?? undefined}
              role="menu"
            >
              {options.map((option) =>
                option.heading ? (
                  <div
                    key={option.key}
                    className={clsx(styles.heading, option.dividerBefore && styles.divider)}
                  >
                    {option.label}
                  </div>
                ) : (
                  <div
                    key={option.key}
                    role="menuitem"
                    aria-checked={option.checked}
                    aria-disabled={option.disabled}
                    className={clsx(
                      styles.option,
                      option.danger && styles.danger,
                      option.checked && styles.checked,
                      option.disabled && styles.disabled,
                      option.dividerBefore && styles.divider
                    )}
                    onClick={() => {
                      if (option.disabled) {
                        return
                      }
                      setOpen(false)
                      option.onSelect?.()
                    }}
                  >
                    <span className={styles.icon}>{option.icon}</span>
                    <span className={styles.label}>{option.label}</span>
                    {option.checked ? (
                      <span className={styles.check}>
                        <IconCheckOutline16 />
                      </span>
                    ) : null}
                  </div>
                )
              )}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
