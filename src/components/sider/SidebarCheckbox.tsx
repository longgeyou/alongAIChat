import clsx from 'clsx'
import type { MouseEvent } from 'react'
import styles from './SidebarCheckbox.module.css'

/** 侧边栏多选复选框，支持全选时的半选状态 */
export const SidebarCheckbox = ({
  checked,
  indeterminate = false,
  label,
  onChange,
}: {
  checked: boolean
  indeterminate?: boolean
  label: string
  onChange: () => void
}) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={indeterminate ? 'mixed' : checked}
    aria-label={label}
    className={clsx(
      styles.checkbox,
      (checked || indeterminate) && styles.checked,
      indeterminate && styles.indeterminate
    )}
    onClick={(event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      onChange()
    }}
    onDragStart={(event) => event.preventDefault()}
  >
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      {indeterminate ? (
        <path d="M2.5 6H9.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      ) : (
        <path
          className={styles.mark}
          d="M2.2 6.2L4.9 8.9L9.8 3.4"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  </button>
)
