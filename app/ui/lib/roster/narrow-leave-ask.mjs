import { CLOUD_LEAVE_TEXT } from '../mobile/mobile-cloud.mjs'

export const cloudKeyScreen = { shown: false }

export const narrowLeaveState = () => ({ open: false, run: null, text: CLOUD_LEAVE_TEXT })

export function createNarrowLeaveAsk({ st, needs = () => cloudKeyScreen.shown }) {
  const ask = run => {
    st.open = true
    st.run = run
  }
  const cancel = () => {
    st.open = false
    st.run = null
  }
  const answer = leave => {
    const run = st.run
    cancel()
    if (leave === true && run) run()
  }
  return { needs, ask, cancel, answer, asking: () => st.open }
}
