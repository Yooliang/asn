import { t } from '../i18n/t.mjs'
import { AsnNote, AsnButton } from '../core/ui-kit.mjs'
import { BAR_PRIORITY } from '../status/bar-status.mjs'

export const bannerCloseText = () => t('common.close')

export const bannerKind = level => (level === 'danger' || level === 'warn' ? 'warn' : 'info')

export function createBannerHost({ setTimer = (f, ms) => setTimeout(f, ms), clearTimer = h => clearTimeout(h), log = (...a) => console.info(...a) } = {}) {
  const items = new Map()
  const subs = new Set()
  let seq = 0
  const emit = () => { for (const f of [...subs]) { try { f() } catch (e) { log('[ASN] 頂端橫幅：訂閱者出錯', String(e?.message ?? e)) } } }
  const drop = key => { const it = items.get(key); if (!it) return false; if (it.handle !== null) clearTimer(it.handle); items.delete(key); return true }
  const rank = it => (it.level === 'danger' ? 2 : it.handle !== null ? 1 : 0)
  const ordered = () => [...items.values()].sort((a, b) => rank(b) - rank(a) || b.priority - a.priority || b.seq - a.seq)

  function show(msg = {}) {
    const key = typeof msg.key === 'string' ? msg.key : ''
    const text = typeof msg.text === 'string' ? msg.text.trim() : ''
    if (!key || !text) { log('[ASN] 頂端橫幅：沒有鍵或沒有字，不顯示'); return false }
    const needsAction = msg.level === 'warn' || msg.level === 'danger'
    if (needsAction && !msg.action) { log('[ASN] 頂端橫幅：警告與危險一定要附動作，不顯示', key); return false }
    if (msg.action && typeof msg.onAction !== 'function') { log('[ASN] 頂端橫幅：有動作文字卻沒有動作，不顯示', key); return false }
    drop(key)
    const it = { key, text, level: msg.level, priority: Number.isFinite(msg.priority) ? msg.priority : BAR_PRIORITY.other, action: msg.action ?? '', actionBusy: typeof msg.actionBusy === 'string' ? msg.actionBusy : '', busy: msg.busy === true && typeof msg.actionBusy === 'string' && msg.actionBusy !== '', onClose: typeof msg.onClose === 'function' ? msg.onClose : null, onAction: typeof msg.onAction === 'function' ? msg.onAction : null, closable: msg.closable !== false, seq: ++seq, handle: null }
    if (Number.isFinite(msg.seconds) && msg.seconds > 0) it.handle = setTimer(() => { if (items.get(key) === it) { items.delete(key); emit() } }, Math.round(msg.seconds * 1000))
    items.set(key, it)
    emit()
    return true
  }
  const withdraw = key => { const had = drop(key); if (had) emit(); return had }
  const dismiss = key => {
    const it = items.get(key)
    if (!it || !it.closable) return false
    withdraw(key)
    if (it.onClose) { try { it.onClose() } catch (e) { log('[ASN] 頂端橫幅：關閉時的處理出錯', key, String(e?.message ?? e)) } }
    return true
  }
  const current = (only = '') => { const keys = String(only).split(/\s+/).filter(Boolean), list = ordered().filter(x => !keys.length || keys.includes(x.key)), it = list[0]; return it ? { key: it.key, text: it.text, level: it.level, kind: bannerKind(it.level), action: it.busy ? it.actionBusy : it.action, busy: it.busy, closable: it.closable, queued: list.length - 1 } : null }
  const act = key => { const it = items.get(key); if (!it?.onAction || it.busy) return false; it.onAction(); return true }
  const subscribe = f => { subs.add(f); return () => subs.delete(f) }
  return { show, withdraw, dismiss, current, act, subscribe, visible: () => items.size > 0, size: () => items.size }
}

export const bannerHost = createBannerHost()

export const AsnBannerHost = {
  name: 'AsnBannerHost',
  components: { AsnNote, AsnButton },
  props: { host: { type: Object, default: null }, only: { type: String, default: '' } },
  setup(props) {
    const { ref, onMounted, onBeforeUnmount } = globalThis.Vue
    const h = () => props.host ?? bannerHost
    const cur = ref(h().current(props.only))
    let off = null
    onMounted(() => { cur.value = h().current(props.only); const host = h()
      off = host.subscribe(() => { cur.value = host.current(props.only) }) })
    onBeforeUnmount(() => { if (off) off() })
    return { cur, run: key => h().act(key), close: key => h().dismiss(key), bannerCloseText }
  },
  template: `<asn-note v-if="cur" :kind="cur.kind" banner :key="cur.key">{{ cur.text }}<template v-if="cur.action || cur.closable" #action><asn-button v-if="cur.action" level="text" :disabled="cur.busy" @click="run(cur.key)">{{ cur.action }}</asn-button><asn-button v-if="cur.closable" level="text" @click="close(cur.key)">{{ bannerCloseText() }}</asn-button></template></asn-note>`,
}
