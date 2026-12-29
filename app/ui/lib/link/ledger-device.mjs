import { invoke } from '../core/tauri.mjs'

export function createDeviceLedger({ call = invoke } = {}) {
  return {
    read: (room, { from, to }) => call('ledger_screen_read', { room, from, to }),
    take: (room, page) => call('ledger_screen_take', { room, page }),
    land: (room, messages) => call('ledger_screen_land', { room, messages }),
    drop: room => call('ledger_screen_leave', { room }),
    clear: () => {},
  }
}
