export const ASK_STEPS_MS = Object.freeze([1000, 1500, 2500, 3000])
export const ASK_AGAIN_MS = 30_000

export function createReportAsk({ ask, reload, read, reactive = o => o, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now() }) {
  const asked = reactive({})
  let turn = 0

  const confirmed = node => {
    const rep = read(node)
    return !asked[node] || Boolean(rep && !rep.error && rep.reportedAt && rep.reportedAt !== asked[node].before)
  }

  async function start(node) {
    const mine = ++turn
    if (asked[node] && confirmed(node) && now() - asked[node].at < ASK_AGAIN_MS) return
    const v = await ask(node)
    if (mine !== turn) return
    if (typeof v?.asked !== 'boolean') { delete asked[node]; return }
    asked[node] = { before: v.reported_at ?? '', at: now() }
    if (!v.asked) return
    for (const ms of ASK_STEPS_MS) {
      await sleep(ms)
      if (mine !== turn || confirmed(node)) return
      await reload(node)
    }
  }

  return { start, stop: () => { turn++ }, confirmed }
}
