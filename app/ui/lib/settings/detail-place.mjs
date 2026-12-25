export function keepListPlace(picked, rootOf) {
  const { watch, nextTick } = globalThis.Vue
  let box = null, place = 0
  watch(picked, (now, was) => {
    let el = rootOf()
    while (el && !(el.scrollTop > 0)) el = el.parentElement
    box = el ?? box
    if (!was) place = el?.scrollTop ?? 0
    const to = now ? 0 : place
    nextTick(() => { if (box) box.scrollTop = to })
  })
}
