const MOVES = Object.freeze({
  ArrowRight: (at, n) => Math.min(n - 1, at + 1),
  ArrowLeft: at => Math.max(0, at - 1),
  Home: () => 0,
  End: (at, n) => n - 1,
})

export function createTabKeys({ ids, active, open, close, canClose }) {
  const { computed, nextTick, ref } = globalThis.Vue
  const held = ref('')
  const stop = computed(() => [held.value, active(), ids()[0]].find(id => ids().includes(id)) ?? '')

  function focusTab(row, id) {
    held.value = id
    ;[...(row?.children ?? [])].find(el => el.dataset.tab === id)?.focus()
  }
  function closeHere(row, id) {
    const at = ids().indexOf(id)
    close(id)
    void nextTick(() => {
      const left = ids()
      if (left.length && !left.includes(id)) focusTab(row, left[Math.min(at, left.length - 1)])
    })
  }
  function onKeydown(id, e) {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
    const row = e.currentTarget.parentElement
    const at = ids().indexOf(id)
    if (e.key === 'Enter' || e.key === ' ') open(id)
    else if (e.key === 'Delete' && canClose(id)) closeHere(row, id)
    else if (Object.hasOwn(MOVES, e.key) && at >= 0) focusTab(row, ids()[MOVES[e.key](at, ids().length)])
    else return
    e.preventDefault()
  }

  const indexOf = id => (stop.value === id ? 0 : -1)
  const bind = id => ({
    tabindex: indexOf(id),
    onKeydown: e => onKeydown(id, e),
    onFocus: () => { held.value = id },
    onBlur: () => { if (held.value === id) held.value = '' },
  })
  const over = (id, base) => { const own = bind(id); return { ...base, ...own, onKeydown: e => { base.onKeydown(e); if (!e.defaultPrevented) own.onKeydown(e) } } }
  return { bind, over, indexOf }
}
