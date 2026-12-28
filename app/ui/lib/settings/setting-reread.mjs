import { createSyncLoop } from '../core/sync-loop.mjs'

export const SETTING_READ_MS = 15_000

export function createSettingReread({ read, ask, shown, onVisible, schedule = (f, ms) => setTimeout(f, ms), clear = id => clearTimeout(id), log = console.info }) {
  let busy = 0, edits = 0, open = 0
  const reread = async () => {
    if (busy) return
    const at = edits
    await read(() => busy === 0 && at === edits)
  }
  const loop = createSyncLoop({ schedule, clear, everyMs: SETTING_READ_MS, pull: reread, shown, onVisible })
  return {
    async during(run) {
      busy++
      edits++
      try { return await run() } finally { busy-- }
    },
    async show(on) {
      const mine = ++open
      loop.stop()
      if (!on) return
      loop.start()
      try { await ask() } catch (e) { log('[ASN] account security refresh failed', String(e?.message ?? e)); return }
      if (mine === open) await reread()
    },
  }
}
