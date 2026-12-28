export function latestCall({ fetch, apply, fail }) {
  let seq = 0
  let going = 0
  let done = Promise.resolve()
  const run = (opts) => {
    const mine = ++seq
    const round = (async () => {
      going++
      try {
        const got = await fetch()
        if (mine !== seq) return done
        apply(got, opts)
      } catch (e) {
        if (mine !== seq) return done
        fail(e, opts)
      } finally { going-- }
    })()
    done = round
    return round
  }
  run.renew = () => (going > 0 ? run() : done)
  return run
}
