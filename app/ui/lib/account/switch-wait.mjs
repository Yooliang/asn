import { createPollMemory } from '../partner/poll-trouble.mjs'

export const SWITCH_TAKEN_MS = 10 * 60_000

export async function* switchRounds({ id, read, sleep, pollMs, pollMax }) {
  const poll = createPollMemory()
  let from = pollMax * pollMs, taken = false
  for (let waited = pollMs; ; waited += pollMs) {
    await sleep(pollMs)
    const row = await poll.read(async () => ((await read())?.switches ?? []).find(x => x.id === id))
    const lost = poll.fails > 0
    if (row?.status === 'taken' && !taken) { taken = true; from = waited }
    const last = waited >= from + (taken || lost ? SWITCH_TAKEN_MS : 0)
    yield { st: row ?? (lost ? { status: 'pending' } : null), waited, last, tell: poll.note, trouble: poll.trouble(), why: lost ? poll.why : '' }
    if (last) return
  }
}
