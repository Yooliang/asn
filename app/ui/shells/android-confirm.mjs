import { onShellEvent } from '../lib/mobile/shell-events.mjs'

const RESULTS = ['ok', 'cancel', 'no_lock']
const METHODS = ['confirmViewer', 'confirmWithToken']
let seq = 0

export async function shellConfirm(win, timeoutMs, method, token, { log = m => console.info('[ASN]', m) } = {}) {
  const bridge = win?.AsnAndroid
  if (!METHODS.includes(method)) { log(`本人確認：不認得的外殼方法 ${method}，當作取消`); return 'cancel' }
  if (!bridge || typeof bridge[method] !== 'function') return 'cancel'
  const id = `cv${Date.now().toString(36)}-${++seq}`
  return new Promise(resolve => {
    let done = false
    let timer = null
    let off = null
    const finish = r => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      off?.()
      resolve(RESULTS.includes(r) ? r : 'cancel')
    }
    off = onShellEvent(win, 'shell:confirm', ({ id: cbId, result }) => { if (cbId === id) finish(result) })
    if (!off) { log(`本人確認（${method}）：外殼事件沒有接上事件中心，當作取消`); finish('cancel'); return }
    timer = setTimeout(() => finish('cancel'), timeoutMs)
    try { if (token === undefined) bridge[method](id); else bridge[method](id, token) } catch (e) { log(`本人確認（${method}）：外殼方法出錯，當作取消：${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`); finish('cancel') }
  })
}
