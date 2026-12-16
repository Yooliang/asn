import { createTellHost } from '../../lib/chat/chatpane/pane-bar.mjs'

export function createTermTell({ ref }) {
  const tick = ref(0)
  const { bar, tell, untell } = createTellHost({ usageOn: () => true, record: () => {}, fid: () => '', onChange: () => { tick.value++ } })
  const api = Object.freeze({ tell, untell })
  const current = () => {
    void tick.value
    const m = bar.current()
    return m ? { text: m.text, kind: m.tone === 'fail' ? 'fail' : 'ok' } : null
  }
  return { bar, api, current }
}
