export function createQuotaDrawer({ bind = null, afterRecord = null } = {}) {
  const { reactive } = globalThis.Vue
  const st = reactive({ key: '' })
  let choosing = false
  const sheet = bind ? bind({ isOpen: () => st.key !== '', onBack: () => { st.key = '' } }) : null
  return {
    st,
    open(key) {
      if (choosing || (sheet && !sheet.open())) return
      st.key = key
    },
    close() { st.key = '' },
    choose(run) {
      const key = st.key
      if (!key) return
      st.key = ''
      if (!afterRecord) { run(key); return }
      choosing = true
      afterRecord(() => { choosing = false; run(key) })
    },
  }
}
