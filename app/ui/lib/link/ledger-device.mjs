import { invoke } from '../core/tauri.mjs'

export function createDeviceLedger({ call = invoke } = {}) {
  return {
    read: (room, { from, to }) => call('android_ledger_read', { room, from, to }),
    take: (room, page) => call('android_ledger_take', { room, page }),
    land: (room, messages) => call('android_ledger_land', { room, messages }),
    drop: room => call('android_ledger_leave', { room }),
    clear: () => {},
  }
}
