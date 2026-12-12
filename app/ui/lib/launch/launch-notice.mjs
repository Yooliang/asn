import { LAUNCH_KIND } from '../notice/notice-local.mjs'
import { appearedIn } from '../mobile/mobile-launch.mjs'

export function createLaunchNotice({ reactive = x => x, goRoster }) {
  const st = reactive({ pending: null, unseen: false })
  const clear = () => { st.pending = null; st.unseen = false }
  return {
    st,
    started: clear,
    gaveUp({ id, node, name }, { stopped, watching, friends }) {
      if (!stopped || watching || appearedIn(friends, node, name)) return
      st.pending = { id, node, name }
      st.unseen = true
    },
    roster(friends) { if (st.pending && appearedIn(friends, st.pending.node, st.pending.name)) clear() },
    viewing(tab) { if (tab === 'notice') st.unseen = false },
    dismiss(row) { if (row?.kind === LAUNCH_KIND) clear() },
    act(row, id) { if (row?.kind === LAUNCH_KIND && id === 'roster') goRoster() },
  }
}
