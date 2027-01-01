const ASK_MS = 30000
const ASK_SLOW_MS = 300000
const ANSWER_MS = 8000
const UNANSWERED_MAX = 2

export function createFarDoing({ who, ask, onRuns, onCut, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), log = console.warn }) {
  let on = false
  let turn = 0
  let next = null
  let waiting = null
  let unanswered = 0
  let known = false
  let answered = false

  const quiet = () => { clearTimer(next); clearTimer(waiting); next = waiting = null }
  const askAgain = (fresh, ms) => { clearTimer(next); next = setTimer(() => { void poll(fresh) }, ms) }
  const heard = () => {
    if (unanswered >= UNANSWERED_MAX && next !== null) askAgain(false, ASK_MS)
    clearTimer(waiting); waiting = null; unanswered = 0; known = answered = true; onCut(false)
  }
  const missed = () => { waiting = null; unanswered += 1; if (known) onCut(true) }

  async function poll(fresh) {
    quiet()
    const mine = ++turn
    let reached = false
    answered = false
    try { reached = (await ask({ ...who, fresh }))?.reached === true } catch (e) { log('[ASN]', 'partner steps on another device not reachable:', String(e?.message ?? e)) }
    if (!on || mine !== turn) return
    if (!reached) onCut(true)
    else if (!answered) waiting = setTimer(missed, ANSWER_MS)
    askAgain(!reached, unanswered >= UNANSWERED_MAX ? ASK_SLOW_MS : ASK_MS)
  }

  return {
    start() { if (!on) { on = true; void poll(true) } },
    stop() { on = false; turn += 1; quiet() },
    hear(news) {
      if (!on) return
      if (news.up === false) { onCut(true); return }
      if (news.up === true) { void poll(true); return }
      if (news.partner_id !== who.partnerId || news.node !== who.node) return
      heard()
      onRuns(news.runs, news.all === true)
    },
  }
}
