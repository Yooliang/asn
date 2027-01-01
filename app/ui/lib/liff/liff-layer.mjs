import { createHistoryGate } from '../core/history-gate.mjs'

export function createBackLayer({ push, history }) {
  const gate = createHistoryGate(history)
  let close = null
  return {
    open(onBack) {
      if (!close) push()
      close = onBack
    },
    closed() {
      if (!close) return
      close = null
      gate.back(() => {})
    },
    leave(then) { if (!gate.busy()) gate.back(then) },
    popped() {
      if (gate.busy()) {
        gate.take()()
        gate.settle()
        return true
      }
      if (!close) return false
      const run = close
      close = null
      run()
      return true
    },
  }
}
