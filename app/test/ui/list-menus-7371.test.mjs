import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { ActionBar } from '../../ui/lib/chat/actionbar.mjs'

const PID = 'p_0123456789abcdef0123'
const friend = { id: `M1/${PID}`, node: 'M1', agent: '小牧', nick: '小牧', partnerId: PID, engine: 'claude', status: 'busy' }
const TWO = { ok: true, known: true, count: 2, items: [{ id: 'a', description: '查登入' }, { id: 'b', description: '寫測試' }] }
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function opened(query, run) {
  const api = { authStatus: async () => ({ signed_in: true }), launchers: async () => ({ machines: [] }), subagentsQuery: () => query.next() }
  const m = mountComponent(ActionBar, { friend, selfNode: 'M1', skin: 'aero', api })
  const press = async () => { await m.trigger(m.find('[data-slot="subs"]'), 'click'); await settle(m) }
  try {
    await settle(m)
    await press()
    await run({ text: () => m.find('.ab-subs').textContent.trim(), rows: () => m.findAll('.ab-sub-text').map(e => e.textContent), label: () => m.find('[data-slot="subs"]').getAttribute('aria-label'), again: async () => { await press(); await press() } })
  } finally { m.unmount() }
}
const always = v => ({ next: v })

test('#7371 子代理：還沒回來寫檢查中，查詢失敗與電腦端回不知道寫看不到，真的 0 個才寫沒有', async () => {
  const cases = [
    [() => new Promise(() => {}), '檢查中…'],
    [async () => { throw new Error('讀不到') }, '現在看不到子代理'],
    [async () => ({ ok: true, known: false, count: 0, items: [] }), '現在看不到子代理'],
    [async () => ({ ok: true, known: true, count: 0, items: [] }), '目前沒有子代理在執行'],
  ]
  for (const [answer, want] of cases) await opened(always(answer), async p => assert.equal(p.text(), want))
})

test('#7371 子代理：查到過之後有一次失敗，清單與數字留著；下一次查到就換新的', async () => {
  let answer = async () => TWO
  await opened({ next: () => answer() }, async p => {
    assert.deepEqual([p.rows(), p.label()], [['查登入', '寫測試'], '子代理 2'])
    answer = async () => { throw new Error('讀不到') }
    await p.again()
    assert.deepEqual([p.rows(), p.label()], [['查登入', '寫測試'], '子代理 2'])
    answer = async () => ({ ...TWO, count: 1, items: TWO.items.slice(1) })
    await p.again()
    assert.deepEqual(p.rows(), ['寫測試'])
  })
})

test('#7371 子代理與工作項目的清單有高度上限，超過在清單裡面捲', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/style.css', import.meta.url), 'utf8')
  const rule = css.match(/^\.ab-subs\{([^}]*)\}/m)?.[1] ?? ''
  assert.match(rule, /(^|;)max-height:\d+vh(;|$)/)
  assert.match(rule, /(^|;)overflow-y:auto(;|$)/)
  const src = fs.readFileSync(new URL('../../ui/lib/chat/actionbar.mjs', import.meta.url), 'utf8')
  assert.equal(src.match(/class="ab-menu ab-subs[^"]*"/g)?.length, 2, '兩個清單都要帶 ab-subs，才吃得到這條上限')
})
