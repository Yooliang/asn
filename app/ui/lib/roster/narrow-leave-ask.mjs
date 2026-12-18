import { CLOUD_LEAVE_TEXT } from '../mobile/mobile-cloud.mjs'

export const narrowLeaveState = () => ({ open: false, run: null, leave: false, shown: false, text: CLOUD_LEAVE_TEXT })

export function createNarrowLeaveAsk({ st, open }) {
  let discard = null
  const needs = () => st.shown === true
  const setKey = (v, drop = null) => { st.shown = v === true; discard = st.shown ? drop : null }
  const dropKey = () => { const run = discard; setKey(false); run?.() }
  const ask = run => {
    if (st.open || !open()) return
    st.run = run
    st.leave = false
    st.open = true
  }
  const answer = leave => {
    if (!st.open) return
    st.leave = leave === true
    st.open = false
  }
  const finish = () => {
    const { leave, run } = st
    st.open = false
    st.run = null
    st.leave = false
    if (leave && run) run()
  }
  return { needs, setKey, dropKey, ask, answer, finish }
}
