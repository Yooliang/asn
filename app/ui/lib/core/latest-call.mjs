export function latestCall({ fetch, apply, fail }) {
  let seq = 0
  let done = Promise.resolve()
  return (opts) => {
    const mine = ++seq
    const round = (async () => {
      try {
        const got = await fetch()
        if (mine !== seq) return done
        apply(got, opts)
      } catch (e) {
        if (mine !== seq) return done
        fail(e, opts)
      }
    })()
    done = round
    return round
  }
}
