import { createRowPress } from '../../roster/row-press.mjs'
import { shellShareText } from '../../mobile/mobile.mjs'
import { replyTarget } from '../reply-quote.mjs'
import { draftWithMention, msgMenuItems, selectAll } from '../msg-menu.mjs'

export const PANE_MENU_PROPS = Object.freeze({ menuHold: { type: Function, default: null } })

const webShare = () => (typeof globalThis.navigator?.share === 'function' ? text => globalThis.navigator.share({ text }) : null)

export function usePaneMenu({ props, draft, replying, composeEl, isRoom, canReply, startReply, copyMsg, shownBody, bodyHtml, lay, isLine, tell }) {
  const { computed, nextTick, onBeforeUnmount, shallowRef, watch } = globalThis.Vue
  const msgMenu = shallowRef(null)
  const share = shellShareText(globalThis.window) ?? webShare()
  const menuTargets = computed(() => (isRoom.value ? props.friend?.mentionable ?? [] : []))
  const menuItems = computed(() => msgMenuItems({ room: isRoom.value, targets: menuTargets.value, canShare: !!share }))
  let pointer = '', bubble = null, release = null, returnFocus = null

  function closeMenu() {
    if (!msgMenu.value) return
    msgMenu.value = null
    release?.()
    release = null
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    returnFocus = null
  }
  const hasMenu = m => canReply(m) && !!shownBody(m).text
  const bubbleOf = target => (target?.closest?.('.msg-ref, .md-copy') ? null : target?.closest?.('.m-body') ?? target?.closest?.('.msg')?.querySelector('.m-body') ?? null)
  function open(m, at) {
    if (!bubble?.isConnected || !hasMenu(m)) return
    const { left, top, width, height } = bubble.getBoundingClientRect()
    const touch = pointer === 'touch' || pointer === 'pen'
    closeMenu()
    if (touch) globalThis.getSelection?.()?.removeAllRanges()
    msgMenu.value = { m, mode: touch ? 'touch' : 'mouse', at: { x: at.clientX, y: at.clientY }, rect: { left, top, width, height }, align: `al-${lay(m.k).align}`, tone: `tone-${lay(m.k).tone}`, mine: m.k === 'me', cont: !!bubble.closest('.msg')?.classList.contains('l-cont'), line: isLine.value, html: bodyHtml(shownBody(m).text), selecting: false }
    release = props.menuHold?.(closeMenu) ?? null
  }
  const press = createRowPress({ onLong: ({ m }, at) => open(m, at) })

  function menuDown(m, e) {
    pointer = e.pointerType
    const el = bubbleOf(e.target)
    if (!el || !hasMenu(m)) return
    bubble = el
    press.down({ m }, e)
  }
  function menuContext(m, e) {
    const el = bubbleOf(e.target)
    if (!el || !hasMenu(m)) return
    e.preventDefault()
    bubble = el
    press.menu({ m }, e)
  }
  function menuKey(m, e) {
    if (e.target !== e.currentTarget || e.isComposing) return
    if (e.key !== 'Enter' && e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
    const el = bubbleOf(e.currentTarget)
    if (!el || !hasMenu(m)) return
    e.preventDefault()
    bubble = el
    pointer = 'mouse'
    returnFocus = e.currentTarget
    const r = el.getBoundingClientRect()
    open(m, { clientX: r.left, clientY: r.bottom })
  }
  const menuSwallow = e => { if (press.swallowClick()) { e.stopImmediatePropagation(); e.preventDefault() } }

  async function shareOut(text) {
    try {
      await share(text)
    } catch (e) {
      if (e?.name === 'AbortError') return
      console.info('[ASN] 分享訊息失敗', e?.message ?? e)
      tell('share_failed')
    }
  }
  async function menuPick(key) {
    const s = msgMenu.value
    if (!s) return
    if (key === 'select' && s.mode === 'touch') { msgMenu.value = { ...s, selecting: true }; return }
    returnFocus = null
    closeMenu()
    if (key === 'select') selectAll(bubble)
    else if (key === 'reply') startReply(s.m, props.log.indexOf(s.m))
    else if (key === 'copy') await copyMsg(s.m)
    else if (key === 'share') await shareOut(shownBody(s.m).text)
  }
  function menuTag(label) {
    const s = msgMenu.value
    if (!s) return
    returnFocus = null
    closeMenu()
    const target = replyTarget(s.m, { friend: props.friend, meName: props.me.nick, index: props.log.indexOf(s.m) })
    if (!target) return
    replying.value = { ...target, seq: undefined, mention: '' }
    draft.value = draftWithMention(draft.value, label)
    nextTick(() => { const box = composeEl.value; box?.focus(); box?.setSelectionRange?.(box.value.length, box.value.length) })
  }

  watch(() => props.friend?.id, closeMenu)
  watch(() => props.viewActive ?? props.active, on => { if (!on) closeMenu() })
  onBeforeUnmount(closeMenu)

  return { msgMenu, menuItems, menuTargets, hasMenu, menuDown, menuMove: e => press.move(e), menuUp: () => press.up(), menuContext, menuKey, menuSwallow, menuPick, menuTag, closeMenu }
}
