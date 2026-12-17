export function createHistoryGate(history) {
  let pending = null
  let waiters = []
  const busy = () => !!pending
  const back = then => { pending = then; history.back() }
  const go = (then, delta) => { pending = then; history.go(delta) }
  const take = () => { const then = pending; pending = null; return then }
  const settle = () => { if (pending) return; const w = waiters; waiters = []; for (const f of w) f() }
  const whenSettled = () => (pending ? new Promise(r => waiters.push(r)) : Promise.resolve())
  return { busy, back, go, take, settle, whenSettled }
}
