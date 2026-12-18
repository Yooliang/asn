export const holdsNewKey = st => Boolean(st?.secret || (st?.busy && st.way === 'password'))

export function createKeyAcrossLayouts({ watch, nextTick, isWide, holding, hasKey, gone, toWide, toNarrow }) {
  let switching = false
  watch(hasKey, has => { if (!has) gone() })
  watch(isWide, wide => {
    switching = true
    void nextTick(() => { switching = false })
    if (!holding()) return
    if (wide) toWide()
    else toNarrow()
  })
  return () => switching && holding()
}
