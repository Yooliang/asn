import { CLOUD_LEAVE_TEXT } from '../mobile/mobile-cloud.mjs'

export const cloudKeyScreen = { shown: false }

export const narrowLeaveState = () => ({ open: false, run: null, leave: false, text: CLOUD_LEAVE_TEXT })

const KEY = 'asnSheet'

export function createSheetRecords({ history, nav }) {
  return {
    push(record) {
      history.pushState({ [KEY]: record }, '')
      nav.sheet = record
    },
    onPop(state) {
      if (nav.sheet && state?.[KEY] !== nav.sheet) nav.sheet = ''
    },
  }
}

export function createNarrowLeaveAsk({ st, open, needs = () => cloudKeyScreen.shown }) {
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
  return { needs, ask, answer, finish }
}
