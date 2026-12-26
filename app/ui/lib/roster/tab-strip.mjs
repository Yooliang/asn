const LINE_PX = 32

export function revealTab(bar) {
  const tab = bar?.querySelector('.ctab.on')
  if (!tab) return
  const b = bar.getBoundingClientRect(), t = tab.getBoundingClientRect()
  if (t.left < b.left) bar.scrollLeft += t.left - b.left
  else if (t.right > b.right) bar.scrollLeft += Math.min(t.right - b.right, t.left - b.left)
}

export function wheelTabs(e) {
  const bar = e.currentTarget
  if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || bar.scrollWidth <= bar.clientWidth) return
  e.preventDefault()
  bar.scrollLeft += e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaY
}

export function createTabStrip({ ref, watch, shown }) {
  const tabBar = ref(null)
  watch(() => [tabBar.value, ...shown()], (now, was) => { if (now.some((v, i) => v !== was[i])) revealTab(tabBar.value) }, { flush: 'post' })
  return { tabBar, wheelTabs }
}
