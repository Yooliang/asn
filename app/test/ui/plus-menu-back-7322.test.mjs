import test from 'node:test'
import assert from 'node:assert/strict'
import { rig, settle } from '../helpers/narrow-sheet-rig.mjs'

const { usePlusMenu } = await import('../../ui/pages/list/use-plus-menu.mjs')

async function opened(t) {
  const r = rig({ column: 'list' })
  t.after(r.end)
  const picked = []
  const plus = usePlusMenu(r.sheetNav, op => picked.push([op, r.depth(), r.nav.sheet]))
  plus.toggle()
  await settle()
  assert.deepEqual([plus.open, r.depth(), r.nav.sheet], [true, 1, 'plus'])
  return { ...r, plus, picked, leave: async () => { await settle(); r.flush(); await settle() } }
}

test('#7322 「＋」選單開著按返回：只收掉選單，還留在名單', async t => {
  const r = await opened(t)
  r.press()
  await settle()
  assert.deepEqual([r.plus.open, r.depth(), r.pending()], [false, 0, 0])
})

for (const how of ['close', 'toggle']) {
  test(`#7322 選單自己關掉（${how}）：那一筆紀錄跟著退掉，不必多按一次返回`, async t => {
    const r = await opened(t)
    r.plus[how]()
    await r.leave()
    assert.deepEqual([r.plus.open, r.depth(), r.nav.sheet], [false, 0, ''])
  })
}

test('#7322 選了一項：等選單那一筆退掉才開下一個框，只開一次', async t => {
  const r = await opened(t)
  r.plus.pick('create')
  await settle()
  assert.deepEqual(r.picked, [])
  await r.leave()
  assert.deepEqual(r.picked, [['create', 0, '']])
})
