export const LINK_REPLACED_EVENT = 'link-replaced'

export function createLinkReplacedWatch({ read, retry, reactive = x => x, log = console.warn }) {
  const st = reactive({ show: false })
  let heard = false
  return {
    st,
    async start(hub) {
      hub.subscribe(LINK_REPLACED_EVENT, e => { heard = true; st.show = e?.on === true })
      try {
        const on = await read()
        if (!heard) st.show = on === true
      } catch (e) { log('[ASN]', `讀不到即時連線的狀態：${String(e?.message ?? e)}`) }
    },
    async retry() {
      st.show = false
      try { await retry() } catch (e) {
        log('[ASN]', `重新連線沒有送出：${String(e?.message ?? e)}`)
        st.show = true
      }
    },
  }
}
