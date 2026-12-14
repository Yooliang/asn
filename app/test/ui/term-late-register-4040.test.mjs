import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { TERM_WAIT_POLL_MS } from '../../ui/lib/term/term-entry.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }

async function withPane(first, run) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const term = { answer: first, asked: 0 }
  let m = null, P = null, mounted = false
  const unmount = () => { if (mounted) { mounted = false; m.unmount() } }
  try {
    m = mountComponent(ChatPane, V => (P = V.reactive({
      friend: { id: 'M1/p1', node: 'M1', partnerId: 'p1', agent: '新夥伴', nick: '新夥伴', engine: 'claude', status: 'idle' },
      log: [], active: true, selfNode: 'M1', toolbar: true,
      agentApi: { partnerConsoleQuery: async () => ({ state: 'none' }) },
      termViewApi: { state: async () => { term.asked++; return term.answer() } },
    })))
    mounted = true
    const button = () => m.findAll('[data-slot="window"]').some(b => b.textContent.includes('終端'))
    const tick = async () => { mock.timers.tick(TERM_WAIT_POLL_MS); await flush() }
    await flush()
    assert.equal(term.asked > 0, true)
    assert.equal(button(), false)
    await run({ term, props: P, button, tick, unmount })
  } finally {
    unmount()
    mock.timers.reset()
  }
}

const gone = () => ({ state: 'gone' })

async function appearsThenStops({ term, button, tick }) {
  term.answer = () => ({ state: 'ok' })
  await tick()
  assert.equal(button(), true)
  const settled = term.asked
  await tick()
  await tick()
  assert.equal(term.asked, settled)
}

async function stopsAfter(leave, { term, tick }, props) {
  const before = term.asked
  await tick()
  assert.equal(term.asked > before, true)
  await leave(props)
  await flush()
  const left = term.asked
  await tick()
  await tick()
  assert.equal(term.asked, left)
}

test('#4040 進對話時終端服務還沒認到新夥伴：認到後不用切走，「終端」鈕自己出現，出現後不再重問', () =>
  withPane(gone, appearsThenStops))

test('#4040 進對話時查終端狀態失敗：之後查得到，「終端」鈕自己出現', () =>
  withPane(() => { throw new Error('查不到') }, appearsThenStops))

test('#4040 切到別的對話就不再重查', () =>
  withPane(gone, pane => stopsAfter(() => { pane.props.active = false }, pane)))

test('#4040 對話窗格卸載就不再重查', () =>
  withPane(gone, pane => stopsAfter(() => pane.unmount(), pane)))
