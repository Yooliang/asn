import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { quoteLine } from '../../ui/lib/chat/reply-quote.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const soon = globalThis.setTimeout
const flashStays = { requestAnimationFrame: f => soon(f), setTimeout: (f, ms = 0, ...a) => (ms >= 1000 ? 0 : soon(f, ms, ...a)) }

const PAL = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '小黑', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }
const SAID = `看這份 [會議紀錄](https://example.com/${'a'.repeat(60)}) 再決定`

test('#8427 一對一畫面：舊記錄沒寫哪一台送的、自己又改過名字，回覆自己的那則看得到原文、點了跳得過去', async () => {
  const log = [{ k: 'me', text: SAID, t: 1 }, { k: 'them', text: '好', t: 2 }, { k: 'me', text: `${quoteLine('舊名字', SAID)}\n改成十一點`, t: 3 }]
  const m = mountComponent(ChatPane, V => V.reactive({ friend: PAL, me: { nick: '改過的名字', status: 'online' }, log, noBar: true, active: true }), { globals: flashStays })
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  m.window.HTMLElement.prototype.scrollIntoView = () => {}
  try {
    await settle()
    assert.match(m.find('.quote').textContent, /看這份 會議紀錄 再決定/)
    await m.trigger(m.find('.quote'), 'click')
    await settle()
    assert.equal(m.find('.msg.flash')?.getAttribute('data-i'), '0')
  } finally { m.unmount() }
})
