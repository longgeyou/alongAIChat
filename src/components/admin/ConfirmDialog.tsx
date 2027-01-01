import { useState, type ReactNode } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'

export type ConfirmOptions = {
  title: string
  message: ReactNode
  confirmLabel: string
  cancelLabel: string
  danger?: boolean
  onConfirm: () => void | Promise<void>
}

type ConfirmState = ConfirmOptions | null

/** 管理页通用的确认弹窗（替代原生 confirm，避免阻塞与样式不一致）。 */
export const useConfirm = () => {
  const [state, setState] = useState<ConfirmState>(null)
  const [busy, setBusy] = useState(false)

  const ask = (options: ConfirmOptions) => {
    if (busy) {
      return
    }
    setState(options)
  }

  const close = () => {
    if (!busy) {
      setState(null)
    }
  }

  const confirm = async () => {
    if (!state || busy) {
      return
    }
    setBusy(true)
    try {
      await state.onConfirm()
      setState(null)
    } finally {
      setBusy(false)
    }
  }

  const dialog = state ? (
    <Modal
      title={state.title}
      onClose={close}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="outlined" disabled={busy} onClick={close}>
            {state.cancelLabel}
          </Button>
          <Button
            variant={state.danger === false ? 'primary' : 'danger'}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {state.confirmLabel}
          </Button>
        </div>
      }
    >
      {state.message}
    </Modal>
  ) : null

  return { ask, dialog, busy }
}
