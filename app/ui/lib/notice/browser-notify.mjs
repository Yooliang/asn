import { getLocal, setLocal } from '../settings/local-prefs.mjs'

export const BROWSER_NOTIFY_KEY = 'asnBrowserNotify'
export const BROWSER_NOTIFY_TEXT = Object.freeze({
  label: '瀏覽器通知',
  help: '分頁開著、但你在看別的分頁或別的視窗時，一對一的新訊息會跳出瀏覽器通知；群組的不會跳。分頁關掉就不會有。',
  denied: '瀏覽器擋下了通知。請在瀏覽器的網站設定允許這個網站顯示通知，再打開這個開關。',
  dismissed: '還沒允許瀏覽器通知。想打開的話再按一次開關，瀏覽器會再問一次。',
  unsupported: '這個瀏覽器不支援通知。',
  failed: '瀏覽器通知沒能打開，請重新整理頁面再試一次。',
  fallbackTitle: 'ASN',
})

const androidChromium = ua => /\bAndroid\b/.test(ua) && /\bChrome\//.test(ua)

export function permissionOf(N = globalThis.Notification, ua = globalThis.navigator?.userAgent ?? '') {
  if (typeof N !== 'function' || typeof N.requestPermission !== 'function' || androidChromium(ua)) return 'unsupported'
  return N.permission === 'granted' || N.permission === 'denied' ? N.permission : 'default'
}

export const pageAway = doc => doc?.visibilityState === 'hidden' || (typeof doc?.hasFocus === 'function' && doc.hasFocus() === false)

export const readBrowserNotify = storage => getLocal(BROWSER_NOTIFY_KEY, storage) === '1'

export function browserNotifyView(on, N = globalThis.Notification) {
  const perm = permissionOf(N)
  const note = perm === 'denied' ? BROWSER_NOTIFY_TEXT.denied : perm === 'unsupported' ? BROWSER_NOTIFY_TEXT.unsupported : ''
  return { checked: on === true && perm === 'granted', note }
}

export async function setBrowserNotify(want, { N = globalThis.Notification, storage = undefined } = {}) {
  const save = on => setLocal(BROWSER_NOTIFY_KEY, on ? '1' : '0', storage)
  if (want !== true) { save(false); return { on: false, note: '' } }
  const perm = permissionOf(N)
  if (perm === 'unsupported') { save(false); return { on: false, note: BROWSER_NOTIFY_TEXT.unsupported } }
  const got = perm === 'granted' ? perm : await N.requestPermission()
  const ok = got === 'granted'
  save(ok)
  return { on: ok, note: ok ? '' : got === 'denied' ? BROWSER_NOTIFY_TEXT.denied : BROWSER_NOTIFY_TEXT.dismissed }
}

export function showBrowserNotify(b, { N = globalThis.Notification, focus = () => globalThis.focus?.(), open = () => {}, log = m => console.warn('[ASN]', m) } = {}) {
  if (!b || permissionOf(N) !== 'granted') return null
  let note
  try {
    note = new N(b.nick || BROWSER_NOTIFY_TEXT.fallbackTitle, { body: String(b.line ?? ''), tag: `asn-${b.id}`, renotify: true })
  } catch (e) {
    log(`瀏覽器通知畫不出來：${String(e?.message ?? e)}`)
    return null
  }
  note.onclick = () => {
    focus()
    const fail = e => log(`點瀏覽器通知打不開對話：${String(e?.message ?? e)}`)
    try {
      const r = open(b.id)
      if (typeof r?.catch === 'function') r.catch(fail)
    } catch (e) { fail(e) }
    note.close?.()
  }
  return note
}

export function createBrowserNotify({ reactive = o => o, N = () => globalThis.Notification, storage = undefined, log = m => console.warn('[ASN]', m) } = {}) {
  const st = reactive({ on: readBrowserNotify(storage), note: '' })
  return {
    isOn: () => st.on === true && permissionOf(N()) === 'granted',
    view: () => { const v = browserNotifyView(st.on, N()); return { checked: v.checked, note: st.note || v.note } },
    show(b, { open = () => {} } = {}) {
      if (!b || st.on !== true) return null
      const note = showBrowserNotify(b, { N: N(), open, log })
      if (note === null && permissionOf(N()) === 'granted') { setLocal(BROWSER_NOTIFY_KEY, '0', storage); st.on = false; st.note = BROWSER_NOTIFY_TEXT.unsupported }
      return note
    },
    reread() { st.on = readBrowserNotify(storage); st.note = '' },
    async set(want) {
      try {
        const r = await setBrowserNotify(want, { N: N(), storage })
        st.on = r.on; st.note = r.note
      } catch (e) {
        log(`瀏覽器通知開關失敗：${String(e?.message ?? e)}`)
        setLocal(BROWSER_NOTIFY_KEY, '0', storage)
        st.on = false; st.note = BROWSER_NOTIFY_TEXT.failed
      }
    },
  }
}
