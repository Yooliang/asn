import { createNarrowFourth, narrowFourthLabel, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'

export function fakeHistory({ sync }) {
  const entries = [{ state: null }]
  let index = 0
  let escaped = 0
  const queue = []
  const h = {
    get state() { return entries[index].state },
    get index() { return index },
    get size() { return entries.length },
    get escaped() { return escaped },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go(d) {
      const land = () => {
        const to = index + d
        if (to < 0) { escaped++; return }
        if (to >= entries.length) return
        index = to
        h.onpop(entries[index].state)
      }
      if (sync) land(); else queue.push(land)
    },
    back() { h.go(-1) },
    forward() { h.go(1) },
    flush() { while (queue.length) queue.shift()() },
  }
  return h
}

export function build({ sync = true, narrow = true, column = 'list' } = {}) {
  const st = narrowFourthState()
  const env = { narrow, column, clock: 1_000_000 }
  const history = fakeHistory({ sync })
  const ctl = createNarrowFourth({
    history, st, isNarrow: () => env.narrow, column: () => (env.narrow ? env.column : ''),
    showList: () => { env.column = 'list' }, now: () => env.clock,
  })
  history.onpop = state => ctl.onPop(state)
  return { st, env, history, ctl, label: () => narrowFourthLabel(st.fourth) }
}
