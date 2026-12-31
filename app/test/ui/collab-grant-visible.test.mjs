import test from 'node:test'
import assert from 'node:assert/strict'
import { COLLAB_TEXT } from '../../ui/lib/rooms/collab.mjs'
import { AsnCollabPanel } from '../../ui/parts/collab-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'

const row = i => ({ member: `x:${i}`, name: `朋友${i}`, ai_name: '財務', partner_id: 'p_00000000000000000001', ask: 0, exec: 3, empty: ['ask'], empty_at: null, room: 'g1' })
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

async function panel({ refuse = null } = {}) {
  const calls = []
  const api = { act: async (action, body) => {
    calls.push([action, body])
    if (action === 'group_card_empty_list') return { defaults: { ask: 10, exec: 3 }, rows: [1, 2, 3].map(row) }
    if (refuse) throw new Error(refuse)
    return { ask: body.ask, exec: body.exec }
  } }
  const m = mountComponent(AsnCollabPanel, { api })
  await settle(m)
  const text = () => m.container.textContent
  const grantButton = label => m.findAll('.collab-grant button').find(b => b.textContent.trim() === label)
  return { m, calls, text, grantButton }
}

test('按「補卡」：填張數的那一塊捲進畫面，鍵盤焦點也移過去', async () => {
  const { m } = await panel()
  const seen = []
  const proto = m.document.defaultView.HTMLElement.prototype
  const old = proto.scrollIntoView
  proto.scrollIntoView = function (o) { seen.push([this.className, o?.block]) }
  try {
    await m.trigger(m.find('[aria-label="補卡：朋友1 · 問「財務」"]'), 'click')
    await settle(m)
    assert.deepEqual(seen, [['set-card collab-grant', 'nearest']])
    assert.ok(m.document.activeElement === m.find('.collab-grant'))
  } finally { proto.scrollIntoView = old; m.unmount() }
})

test('補卡張數打錯後改對：打字當下就收掉那句原因，按鈕不會在按下去時跳走；還沒打對時原因留著', async () => {
  const { m, text, grantButton } = await panel()
  try {
    await m.trigger(m.find('[aria-label="補卡：朋友1 · 問「財務」"]'), 'click')
    await settle(m)
    const input = m.find('.collab-grant input')
    await m.trigger(input, 'change', { value: '0' })
    await m.trigger(grantButton(COLLAB_TEXT.grantSubmit), 'click')
    assert.ok(text().includes(COLLAB_TEXT.badCount))
    await m.trigger(input, 'input', { value: '' })
    assert.ok(text().includes(COLLAB_TEXT.badCount))
    await m.trigger(input, 'input', { value: '5' })
    assert.ok(!text().includes(COLLAB_TEXT.badCount))
    assert.equal(input.value, '5')
  } finally { m.unmount() }
})

test('預設張數：打字當下「存檔」就能按、上一次的原因收掉；清空還沒打完不會被改回去', async () => {
  const { m, calls, text } = await panel({ refuse: 'bad_request' })
  try {
    const ask = m.findAll('.collab-defaults input')[0]
    const save = () => m.findAll('.collab-defaults button').find(b => b.textContent.trim() === COLLAB_TEXT.save)
    assert.equal(save().disabled, true)
    await m.trigger(ask, 'input', { value: '500' })
    assert.equal(save().disabled, false)
    await m.trigger(save(), 'click')
    await settle(m)
    assert.ok(text().includes(COLLAB_TEXT.badDefault))
    await m.trigger(ask, 'input', { value: '' })
    assert.equal(ask.value, '')
    await m.trigger(ask, 'input', { value: '20' })
    assert.ok(!text().includes(COLLAB_TEXT.badDefault))
    assert.deepEqual(calls.at(-1), ['group_card_default_set', { ask: 500, exec: 3 }])
  } finally { m.unmount() }
})

test('預設張數：一格一格刪掉後離開，格子回到上次存好的張數，「存檔」不能按，不會存成刪到一半的數字', async () => {
  const { m, calls, text } = await panel()
  try {
    const save = () => m.findAll('.collab-defaults button').find(b => b.textContent.trim() === COLLAB_TEXT.save)
    for (const [i, saved] of [[0, '10'], [1, '3']]) {
      const input = m.findAll('.collab-defaults input')[i]
      await m.trigger(input, 'input', { value: '1' })
      assert.equal(save().disabled, false)
      await m.trigger(input, 'input', { value: '' })
      await m.trigger(input, 'change', { value: '' })
      assert.equal(input.value, saved)
      assert.equal(save().disabled, true)
      assert.ok(text().includes(COLLAB_TEXT.badDefault))
    }
    assert.ok(calls.every(([action]) => action !== 'group_card_default_set'))
  } finally { m.unmount() }
})
