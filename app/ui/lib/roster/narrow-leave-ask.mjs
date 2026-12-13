import { CLOUD_LEAVE_TEXT } from '../mobile/mobile-cloud.mjs'

export const narrowLeaveState = () => ({ open: false, run: null, leave: false, text: CLOUD_LEAVE_TEXT })

export function createNarrowLeaveAsk({ st, open }) {
  let shown = false
  const needs = () => shown
  const setKey = v => { shown = v === true }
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
  return { needs, setKey, ask, answer, finish }
}
