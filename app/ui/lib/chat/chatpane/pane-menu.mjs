import { createRowPress } from '../../roster/row-press.mjs'
import { shellShareText } from '../../../shells/android-bridge.mjs'
import { quotable, replyTarget } from '../reply-quote.mjs'
import { copyOut } from '../copy-actions.mjs'
import { draftWithMention, msgMenuItems, selectAll, selectedIn } from '../msg-menu.mjs'
import { selfNameIn } from '../../mobile/mobile-rooms.mjs'

export const PANE_MENU_PROPS = Object.freeze({ menuHold: { type: Function, default: null } })

const webShare = () => (typeof globalThis.navigator?.share === 'function' ? text => globalThis.navigator.share({ text }) : null)

export function usePaneMenu({ props, draft, replying, composeEl, isRoom, canReply, startReply, copyMsg, shownBody, bodyHtml, lay, isLine, tell }) {
  const { computed, nextTick, onBeforeUnmount, shallowRef, watch } = globalThis.Vue
  const msgMenu = shallowRef(null)
  const share = shellShareText(globalThis.window) ?? webShare()
  const menuTargets = computed(() => (isRoom.value ? props.friend?.mentionable ?? [] : []))
  const menuItems = computed(() => msgMenuItems({ room: isRoom.value, targets: menuTargets.value, canShare: !!share, words: !msgMenu.value || !!shownBody(msgMenu.value.m).text }))
  let pointer = '', picked = '', bubble = null, release = null, returnFocus = null
  const roving = shallowRef(null)

  function closeMenu() {
    if (!msgMenu.value) return
    msgMenu.value = null
    release?.()
    release = null
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    returnFocus = null
  }
  const hasMenu = m => canReply(m) && !!(shownBody(m).text || m.photos?.length)
  const bubbleIn = row => row?.querySelector('.m-body') ?? row?.querySelector('.photos .att-frame, .photos .filecard') ?? null
  const tabMsg = computed(() => (roving.value && props.log.includes(roving.value) && hasMenu(roving.value) ? roving.value : [...props.log].reverse().find(hasMenu) ?? null))
  const menuTab = m => (hasMenu(m) ? (m === tabMsg.value ? 0 : -1) : null)
  const innerTab = m => (!hasMenu(m) || m === tabMsg.value ? 0 : -1)
  const menuFocus = (m, e) => { if (e.target === e.currentTarget && hasMenu(m)) roving.value = m }
  const bubbleOf = target => {
    if (target?.closest?.('.msg-ref, .md-copy')) return null
    return target?.closest?.('.msg .m-body') ?? bubbleIn(target?.closest?.('.att-frame, .filecard')?.closest('.msg'))
  }
  function open(m, at) {
    if (!bubble?.isConnected || !hasMenu(m)) return
    const { left, top, width, height } = bubble.getBoundingClientRect()
    const touch = pointer === 'touch' || pointer === 'pen'
    closeMenu()
    held = touch
    if (touch) globalThis.getSelection?.()?.removeAllRanges()
    msgMenu.value = { m, picked: touch ? '' : picked, mode: touch ? 'touch' : 'mouse', at: { x: at.clientX, y: at.clientY }, rect: { left, top, width, height }, align: `al-${lay(m.k).align}`, tone: `tone-${lay(m.k).tone}`, mine: m.k === 'me', cont: !!bubble.closest('.msg')?.classList.contains('l-cont'), line: isLine.value, html: bodyHtml(shownBody(m).text || quotable(m), m, -1), selecting: false }
    release = props.menuHold?.(closeMenu) ?? null
  }
  const press = createRowPress({ onLong: ({ m }, at) => open(m, at) })

  function menuDown(m, e) {
    pointer = e.pointerType
    const el = bubbleOf(e.target)
    picked = el ? selectedIn(el) : ''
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
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      const rows = [...(e.currentTarget.closest('.msgs')?.querySelectorAll('.msg.has-menu') ?? [])]
      const at = rows.indexOf(e.currentTarget)
      if (at < 0 || rows.length < 2) return
      e.preventDefault()
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
      roving.value = props.log[Number(rows[to].dataset.i)] ?? roving.value
      rows[to].focus()
      return
    }
    if (e.key !== 'Enter' && e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
    const el = bubbleIn(e.currentTarget)
    if (!el || !hasMenu(m)) return
    e.preventDefault()
    bubble = el
    pointer = 'mouse'
    picked = selectedIn(el)
    returnFocus = e.currentTarget
    const r = el.getBoundingClientRect()
    open(m, { clientX: r.left, clientY: r.bottom })
  }
  let held = false
  const menuTouched = () => { held = false }
  const menuRelease = e => { if (held && e.detail > 0) menuSwallow(e) }
  function menuBody(e, open) {
    if (!e.target?.closest?.('a[href], .msg-ref')) return
    open(e)
    closeMenu()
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
    else if (key === 'copy') await (s.picked ? copyOut(s.picked, { tell }) : copyMsg(s.m))
    else if (key === 'share') await shareOut(shownBody(s.m).full ?? shownBody(s.m).text)
  }
  function menuTag(label) {
    const s = msgMenu.value
    if (!s) return
    returnFocus = null
    closeMenu()
    const target = replyTarget(s.m, { friend: props.friend, meName: selfNameIn(props.friend, props.me), index: props.log.indexOf(s.m) })
    if (!target) return
    replying.value = { ...target, seq: undefined, mention: '', quiet: true }
    draft.value = draftWithMention(draft.value, label, menuTargets.value)
    nextTick(() => { const box = composeEl.value; box?.focus(); box?.setSelectionRange?.(box.value.length, box.value.length) })
  }

  watch(() => props.friend?.id, () => { closeMenu(); roving.value = null })
  watch(() => props.viewActive ?? props.active, on => { if (!on) closeMenu() })
  onBeforeUnmount(closeMenu)

  return { msgMenu, menuItems, menuTargets, hasMenu, menuDown, menuMove: e => press.move(e), menuUp: () => press.up(), menuContext, menuKey, menuTab, innerTab, menuFocus, menuSwallow, menuTouched, menuRelease, menuBody, menuPick, menuTag, closeMenu }
}
