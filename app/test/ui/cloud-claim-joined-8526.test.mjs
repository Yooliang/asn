import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { AsnCloudClaim } from '../../ui/parts/cloud-claim.mjs'

const flush = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

test('#8526 配對雲端的框：這組碼剛才已經加好，畫面說加好的是哪一位，按完成就關掉，不再送一次', async () => {
  const sent = []
  const peek = { kind: 'cloud', name: '麻糬', age_s: 60, joined: { id: 'n-c1', name: '小麻糬', account: { vendor: 'claude', email: 'me@example.test' } } }
  const api = { peek: async code => { sent.push(code); return peek }, claim: async () => assert.fail('不該再送') }
  let flow
  const m = mountComponent(AsnCloudClaim, Vue => { flow = createCloudClaim({ api, reactive: Vue.reactive }); return { flow } })
  try {
    flow.show({ vendor: 'claude', account: 'me@example.test' })
    flow.next()
    flow.input(0, 'ABCD2345')
    await flush()
    await flush()
    const box = m.document.querySelector('.cc-body')
    assert.match(box.textContent, /已讓雲端代理「小麻糬」加入（節點代號 n-c1）/)
    assert.equal(box.querySelectorAll('input, .is-fail').length, 0)
    const buttons = [...box.querySelectorAll('.cc-btns button')]
    assert.deepEqual(buttons.map(b => b.textContent.trim()), ['完成'])
    buttons[0].click()
    await flush()
    assert.deepEqual([flow.state.open, sent], [false, ['ABCD-2345']])
  } finally { m.unmount() }
})
