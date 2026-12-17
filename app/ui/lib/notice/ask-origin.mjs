import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

export const ORIGIN_WAIT_MS = 8_000

export function originOf(result) {
  const r = result && typeof result === 'object' ? result : {}
  if (typeof r.by_asn === 'boolean') return r.by_asn ? 'asn' : 'own'
  if (typeof r.opened_by === 'string') return /^asn$/i.test(r.opened_by) ? 'asn' : 'own'
  return 'unknown'
}

export function createAskOrigin({ ops, friend, needed, run = runPartnerOp, waitMs = ORIGIN_WAIT_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const { ref, watch } = globalThis.Vue
  const verdict = ref('')
  let seq = 0
  let timer = 0
  const settle = (mine, v) => { if (mine === seq) { clearTimer(timer); timer = 0; verdict.value = v } }
  const reset = () => { seq += 1; clearTimer(timer); timer = 0; verdict.value = '' }
  async function ask(f) {
    const mine = ++seq
    verdict.value = 'pending'
    timer = setTimer(() => {
      if (mine === seq) console.info('[ASN] 查不到這個視窗是不是 ASN 開的（等太久），照原樣給終端鈕', f.id)
      settle(mine, 'unknown')
    }, waitMs)
    try {
      const v = await run(ops, f, 'info', {}, { cancelled: () => mine !== seq })
      settle(mine, v?.phase === 'done' ? originOf(v.result) : 'unknown')
    } catch (e) {
      console.info('[ASN] 查這個視窗是不是 ASN 開的失敗', f.id, String(e?.message ?? e))
      settle(mine, 'unknown')
    }
  }
  watch(() => (needed() && friend() ? friend().id : ''), id => {
    if (!id || !ops) { reset(); return }
    void ask(friend())
  }, { immediate: true })
  return { verdict }
}
