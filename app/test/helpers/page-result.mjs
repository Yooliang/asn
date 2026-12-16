import { registerSink } from '../../ui/lib/notice/notify.mjs'

const NONE = Object.freeze({ kind: 'ok', text: '' })
let cur = NONE

registerSink('A', {
  visible: () => true,
  show: m => { cur = { kind: m.tone === 'fail' ? 'fail' : 'ok', text: m.text } },
  withdraw: () => { cur = NONE },
})

export const currentResult = () => ({ ...cur })
export const dismissResult = () => { cur = NONE }
