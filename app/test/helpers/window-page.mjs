import { waitFor } from './wait-for.mjs'
import { openPage } from './whole-page.mjs'

const [path, query] = process.argv.slice(2)
const g = globalThis, answers = new Map(), held = [], waits = [], later = g.setTimeout
g.setTimeout = (fn, ms, ...more) => { if (ms >= 100_000) waits.push(ms); return later(fn, ms, ...more) }
const answer = async (cmd, args, next) => {
  if (!answers.has(cmd)) return next(cmd, args)
  if (answers.get(cmd) === 'wait') await new Promise(r => held.push(r))
  const v = answers.get(cmd)
  if (v?.fail) throw v.fail
  return structuredClone(v)
}
const deliver = ({ event, payload }) => { for (const fn of [...(g.__smokeListeners?.[event] ?? [])]) fn({ event, payload }) }
let W
const texts = sel => [...W.document.querySelectorAll(sel)].map(e => e.textContent.trim())
const acts = {
  event: deliver,
  answer: ({ cmd, value }) => { answers.set(cmd, value); for (const go of held.splice(0)) go() },
  say: async ({ text }) => {
    const box = await waitFor(() => W.document.querySelector('textarea'), { what: '輸入框' })
    box.value = text
    box.dispatchEvent(new W.Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 20))
    box.dispatchEvent(new W.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  },
  pick: ({ name, size }) => {
    const box = W.document.querySelector('input[type="file"][multiple]')
    Object.defineProperty(box, 'files', { value: [new File([new Uint8Array(size).fill(65)], name, { type: 'text/plain' })], configurable: true })
    box.dispatchEvent(new W.Event('change', { bubbles: true }))
  },
  type: ({ sel, text }) => { const box = W.document.querySelector(sel); box.value = text; box.dispatchEvent(new W.Event('input', { bubbles: true })) },
  press: ({ sel }) => W.document.querySelector(sel).dispatchEvent(new W.Event('click', { bubbles: true })),
  seen: ({ ask, sel }) => process.send({ ask, look: texts(sel) }),
  waits: ({ ask }) => process.send({ ask, look: waits.splice(0) }),
  look: ({ ask }) => process.send({ ask, look: { empty: texts('.empty-chat')[0] ?? '', rows: texts('.msg:not(.unsent) .m-body'), unsent: texts('.msg.unsent') } }),
}
process.on('disconnect', () => process.exit(0))
process.on('message', async m => {
  if (m.act !== 'start') return void acts[m.act](m)
  for (const [cmd, v] of Object.entries(m.answers ?? {})) answers.set(cmd, v)
  W = openPage(path, { source: m.source, query, wire: () => {
    g.__smokeAround.push(answer)
    g.__TAURI__.event.emit = async (event, payload) => { process.send({ event, payload: JSON.parse(JSON.stringify(payload ?? null)) }) }
  } }).W
  await import(new URL(`../../ui/${path.replace('.html', '.js')}`, import.meta.url))
  process.send({ ready: true })
})
