const KEY = 'asnNarrowSheet'

export function createNarrowSheetNav({ history, reactive, gates }) {
  const nav = reactive({ sheet: '' })
  const push = record => {
    history.pushState({ [KEY]: record }, '')
    nav.sheet = record
  }
  const onPop = state => {
    const record = state?.[KEY]
    nav.sheet = typeof record === 'string' ? record : ''
  }
  const gate = {
    busy: () => gates.some(g => g.busy()),
    whenSettled: () => Promise.all(gates.map(g => g.whenSettled())).then(() => {}),
  }
  return { nav, push, onPop, gate }
}
