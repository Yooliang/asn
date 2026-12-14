import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import '../helpers/saved-loc-pane.mjs'
import { TERM_WAIT_POLL_MS } from '../../ui/lib/term/term-entry.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r)) }

async function lateRegister(first) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  let answer = first, asked = 0
  let m = null
  try {
    m = mountComponent(ChatPane, V => ({
      friend: V.reactive({ id: 'M1/p1', node: 'M1', partnerId: 'p1', agent: '新夥伴', nick: '新夥伴', engine: 'claude', status: 'idle' }),
      log: [], active: true, selfNode: 'M1', toolbar: true,
      agentApi: { partnerConsoleQuery: async () => ({ state: 'none' }) },
      termViewApi: { state: async () => { asked++; return answer() } },
    }))
    const button = () => m.findAll('[data-slot="window"]').some(b => b.textContent.includes('終端'))
    const tick = async () => { mock.timers.tick(TERM_WAIT_POLL_MS); await flush() }
    await flush()
    assert.equal(asked > 0, true)
    assert.equal(button(), false)
    answer = () => ({ state: 'ok' })
    await tick()
    assert.equal(button(), true)
    const settled = asked
    await tick()
    await tick()
    assert.equal(asked, settled)
  } finally {
    m?.unmount()
    mock.timers.reset()
  }
}

test('#4040 進對話時終端服務還沒認到新夥伴：認到後不用切走，「終端」鈕自己出現，出現後不再重問', () =>
  lateRegister(() => ({ state: 'gone' })))

test('#4040 進對話時查終端狀態失敗：之後查得到，「終端」鈕自己出現', () =>
  lateRegister(() => { throw new Error('查不到') }))
