import { createCursorFollow, cursorScrollTop } from './term-cursor.mjs'

export function createCursorView({ host, term }) {
  let follow = createCursorFollow(), ro = null, scrollEl = null, lastSize = ''
  const sizeChanged = el => {
    const now = el.clientWidth + 'x' + el.clientHeight
    const changed = lastSize !== '' && now !== lastSize
    lastSize = now
    return changed
  }
  const target = on => {
    const el = host.value, t = term(), screen = el?.querySelector?.('.xterm-screen')
    if (!el || !screen || !t?.rows) return undefined
    const offset = screen.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
    return cursorScrollTop({ cursorRow: t.buffer?.active?.cursorY, rowHeight: screen.clientHeight / t.rows, viewHeight: el.clientHeight, scrollTop: el.scrollTop, maxScroll: Math.max(0, el.scrollHeight - el.clientHeight), follow: on, offset })
  }
  const keep = () => {
    const top = target(!follow.away())
    if (top === null || top === undefined) return
    follow.onProgrammatic(top)
    host.value.scrollTop = top
  }
  const onScroll = () => {
    const el = host.value
    if (!el) return
    if (sizeChanged(el)) { follow.onLayout(el.scrollTop); keep(); return }
    const top = target(true)
    if (top !== undefined) follow.onScroll(el.scrollTop, { cursorVisible: top === null })
  }
  const onResize = () => {
    const el = host.value
    if (el && sizeChanged(el)) follow.onLayout(el.scrollTop)
    keep()
  }
  const detach = () => {
    ro?.disconnect?.(); ro = null
    scrollEl?.removeEventListener?.('scroll', onScroll); scrollEl = null
  }
  const attach = () => {
    detach()
    follow = createCursorFollow()
    scrollEl = host.value
    lastSize = ''; if (scrollEl) sizeChanged(scrollEl)
    scrollEl?.addEventListener?.('scroll', onScroll, { passive: true })
    if (typeof ResizeObserver === 'function' && scrollEl) { ro = new ResizeObserver(onResize); ro.observe(scrollEl) }
  }
  const back = () => { follow.reset(); keep() }
  return { attach, detach, keep, back }
}
