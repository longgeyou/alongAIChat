import { apiJson } from './backend.js'

export type LanConfig = { enabled: boolean; host: string; port: number }
export type LanInterface = { address: string; label: string }
export type LanPayload = {
  config: LanConfig
  interfaces: LanInterface[]
  current: { host: string; port: number }
  localPort?: number
}

export const fetchLanConfig = () => apiJson<LanPayload>('GET', '/api/lan')

export const restartLanServer = () =>
  apiJson<{ ok: boolean; restarting: boolean; port: number }>('POST', '/api/lan/restart', {})

export const saveLanConfig = (input: LanConfig) =>
  apiJson<{ config: LanConfig; interfaces: LanInterface[]; restartRequired: boolean }>(
    'PUT',
    '/api/lan',
    input
  )
