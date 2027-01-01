import { applyMention, mentionOptions, mentionQuery } from '../mention.mjs'
import { t } from '../../i18n/t.mjs'
import { SLASH_TEXT, SLASH_WAIT_MS, applySlash, slashDone, slashOptions, slashQuery } from '../slash.mjs'
import { partnerEngine } from '../../partner/partner-ops.mjs'

const { ref, watch, nextTick } = Vue

export function usePaneSuggest({ props, draft, composeEl, isRoom, replying, termCompose }) {
  const mention = ref(null)
  const menuEl = ref(null), mentionMore = ref(false)
  let asked = 0
  function syncMore() {
    const el = menuEl.value
    mentionMore.value = !!el && el.scrollHeight - el.scrollTop - el.clientHeight > 4
  }
  const afterMenu = () => nextTick(() => { syncMore(); menuEl.value?.querySelector('button.on')?.scrollIntoView({ block: 'nearest' }) })
  const close = () => { asked++; mention.value = null }
  const show = m => { mention.value = m; mentionMore.value = false; if (m) afterMenu() }
  const caretAt = () => composeEl.value?.selectionStart
  const canSlash = () => typeof props.commandsFor === 'function' && !replying.value && !termCompose.value && props.friend?.modLoaded === true && partnerEngine(props.friend) === 'claude'

  function openAt() {
    const q = mentionQuery(draft.value, caretAt(), props.friend?.mentionable), options = q ? mentionOptions(props.friend?.mentionable, q.query) : []
    show(q && options.length ? { kind: 'at', title: t('mention.pick'), q, options: options.map(o => ({ ...o, id: o.label, value: o.label })), idx: 0 } : null)
  }
  function openSlash() {
    const q = canSlash() ? slashQuery(draft.value, caretAt()) : null, mine = ++asked
    if (!q) return show(null)
    const put = list => {
      const options = slashOptions(list, q)
      show(options.length ? { kind: 'slash', title: SLASH_TEXT.pick, q, options, idx: 0 } : null)
    }
    const note = (text, retry) => show({ kind: 'slash', title: SLASH_TEXT.pick, q, options: [], idx: 0, note: text, retry })
    const got = props.commandsFor(props.friend)
    if (typeof got?.then !== 'function') return put(got)
    if (!mention.value?.note) show(null)
    const slow = setTimeout(() => { if (mine === asked) note(SLASH_TEXT.loading, '') }, SLASH_WAIT_MS)
    got.then(list => { if (mine === asked) put(list) }, () => { if (mine === asked) note(SLASH_TEXT.failed, SLASH_TEXT.retry) }).finally(() => clearTimeout(slow))
  }
  const onDraftInput = () => (isRoom.value ? openAt() : openSlash())
  function pickMention(o) {
    const m = mention.value, pick = o ?? m?.options[m.idx]
    if (!pick) return
    const r = (m.kind === 'slash' ? applySlash : applyMention)(draft.value, m.q, pick.value)
    draft.value = r.text; close()
    nextTick(() => { const el = composeEl.value; if (el) { el.focus(); el.setSelectionRange(r.caret, r.caret) } if (m.q.kind === 'command') openSlash() })
  }
  function onComposeKey(ev) {
    const m = mention.value, n = m?.options.length
    if (!m) return
    if (ev.key === 'Escape') { ev.stopPropagation(); close() }
    else if (!n) return
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); m.idx = (m.idx + (ev.key === 'ArrowDown' ? 1 : n - 1)) % n; afterMenu() }
    else if (ev.key === 'Tab') { ev.preventDefault(); pickMention() }
  }
  function takeEnter(sends) {
    const m = mention.value, on = m?.options[m.idx]
    if (!on || (sends && m.kind === 'slash' && slashDone(draft.value, m.q, on.value))) return false
    pickMention()
    return true
  }
  watch([draft, () => props.friend?.id, () => !!replying.value, termCompose], ([text, id, reply, term], [, before]) => {
    if (text === '' || id !== before || (mention.value?.kind === 'slash' && (reply || term))) close()
  })
  return { mention, menuEl, mentionMore, syncMore, closeMenu: close, onDraftInput, pickMention, onComposeKey, takeEnter }
}
