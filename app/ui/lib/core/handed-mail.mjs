export const HANDED_DONE_KEEP = 500

export function createHandedMail() {
  let waiting = []
  const done = new Set()
  return {
    add: list => { waiting.push(...list) },
    waiting: () => waiting.length > 0,
    again: m => m.shared === true && done.has(m.id),
    take() {
      if (!waiting.length) return null
      const messages = waiting.filter(m => !done.has(m.id))
      waiting = []
      return { messages }
    },
    settled(ids) {
      for (const id of ids) done.add(id)
      for (const id of [...done].slice(0, -HANDED_DONE_KEEP)) done.delete(id)
    },
  }
}
