export const DRAFT_FILE = 'drafts'
export const DRAFT_SAVE_MS = 1500
export const DRAFT_LOAD_WAIT_MS = 1000
export const DRAFTS_MAX = 200_000

export function fitDrafts(texts, max = DRAFTS_MAX) {
  let left = max
  return Object.fromEntries(Object.entries(texts).sort((a, b) => a[1].length - b[1].length).filter(([key, text]) => (left -= key.length + text.length) >= 0))
}

const savedTexts = saved => Object.entries(saved?.texts ?? {}).filter(([key, text]) => key && typeof text === 'string' && text)

export function keepDraftFile({ store, drafts, watch, screen, warn = console.warn, timers = globalThis }) {
  const touched = new Set()
  let timer = null, loaded = false, dirty = false, restoring = false
  const save = () => {
    timers.clearTimeout(timer)
    timer = null
    if (!loaded || !dirty) return
    dirty = false
    const texts = drafts.all(), kept = fitDrafts(texts), skipped = Object.keys(texts).length - Object.keys(kept).length
    if (skipped) warn(`[ASN] 打到一半的字太長，有 ${skipped} 段對話這次不存`)
    Promise.resolve().then(() => store.save({ texts: kept })).catch(e => warn(`[ASN] 打到一半的字存不進這台：${e?.message ?? e}`))
  }
  watch(drafts.all, (now, was) => {
    if (restoring) return
    const changed = Object.keys({ ...now, ...was }).filter(key => now[key] !== was[key])
    for (const key of changed) touched.add(key)
    dirty = true
    if (changed.some(key => !now[key])) { save(); return }
    timers.clearTimeout(timer)
    timer = timers.setTimeout(save, DRAFT_SAVE_MS)
  }, { flush: 'sync' })
  screen.onVisibility(() => { if (!screen.visible()) save() })
  const restored = Promise.resolve().then(() => store.load()).then(saved => {
    restoring = true
    try { for (const [key, text] of savedTexts(saved)) if (!touched.has(key)) drafts.write(key, text) } finally { restoring = false }
  }).catch(e => warn(`[ASN] 打到一半的字讀不回來：${e?.message ?? e}`)).then(() => { loaded = true; if (!timer) save() })
  return Promise.race([restored, new Promise(done => timers.setTimeout(done, DRAFT_LOAD_WAIT_MS))])
}
