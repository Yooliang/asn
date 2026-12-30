import test from 'node:test'
import assert from 'node:assert/strict'
import { FILE_A, FILE_B, IMG_C, act, backend, cardAria, cardSub, clickCard, file, mountPane, settle, viewer } from '../helpers/saved-loc-pane.mjs'
import { phoneStack } from '../helpers/phone-shell.mjs'
import { t as words } from '../../ui/lib/i18n/t.mjs'

const BUSY = words('photo.downloading')
const NOTE = file('88888888-8888-4888-8888-888888888888', '會議記錄.md', { mime: 'text/markdown' })

function slow(api) {
  const real = api.save, asked = []
  api.save = (id, name) => new Promise((ok, no) => { asked.push({ id, go: () => real(id, name).then(ok, no), fail: no, cancel: () => ok(null) }) })
  return asked
}
const openPane = async (t, ...a) => { const m = await mountPane(...a); t.after(() => m.unmount()); return m }
const shells = { 電腦: () => backend(), 手機: () => phoneStack(), LINE: () => { const { api } = backend(); return { api: { fetch: api.fetch, save: async (...a) => { await api.save(...a); return '' } } } } }

for (const [where, make] of Object.entries(shells)) {
  test(`#8486 ${where}：下載要一陣子時卡片寫下載中，再點不會多存一份；存好就恢復`, async t => {
    const b = make(), asked = slow(b.api)
    const m = await openPane(t, b, [FILE_A], { phone: where !== '電腦' })
    const before = cardSub(m, FILE_A)
    await clickCard(m, FILE_A)
    assert.ok(cardSub(m, FILE_A).includes(BUSY), cardSub(m, FILE_A))
    assert.ok(cardAria(m, FILE_A).includes(BUSY))
    await clickCard(m, FILE_A); await clickCard(m, FILE_A); await settle(m)
    assert.equal(asked.length, 1)
    asked[0].go(); await settle(m)
    assert.ok(!cardSub(m, FILE_A).includes(BUSY))
    if (where === '電腦') assert.match(cardSub(m, FILE_A), /點一下開啟/)
    else assert.equal(cardSub(m, FILE_A), before)
  })
}

test('#8486 沒下載成功、在另存視窗按取消：卡片都恢復，可以再點', async t => {
  const b = backend(), asked = slow(b.api)
  const m = await openPane(t, b, [FILE_A])
  const before = cardSub(m, FILE_A)
  for (const end of ['fail', 'cancel']) {
    await clickCard(m, FILE_A)
    assert.ok(cardSub(m, FILE_A).includes(BUSY), end)
    asked.at(-1)[end](new Error('下載失敗')); await settle(m)
    assert.equal(cardSub(m, FILE_A), before, end)
  }
  await clickCard(m, FILE_A)
  assert.equal(asked.length, 3)
  asked[2].cancel(); await settle(m)
})

test('#8486 不同的檔案可以同時下載，各寫各的', async t => {
  const b = backend(), asked = slow(b.api)
  const m = await openPane(t, b, [FILE_A, FILE_B])
  await clickCard(m, FILE_A); await clickCard(m, FILE_B)
  assert.deepEqual(asked.map(a => a.id), [FILE_A.id, FILE_B.id])
  asked[0].cancel(); await settle(m)
  assert.deepEqual([FILE_A, FILE_B].map(f => cardSub(m, f).includes(BUSY)), [false, true])
  asked[1].cancel(); await settle(m)
})

test('#8486 下載到一半離開對話再回來：還是寫下載中，再點不會多存一份', async t => {
  const b = phoneStack(), asked = slow(b.api)
  const first = await mountPane(b, [FILE_A], { phone: true })
  await clickCard(first, FILE_A)
  first.unmount()
  const m = await openPane(t, b, [FILE_A], { phone: true })
  assert.ok(cardSub(m, FILE_A).includes(BUSY))
  await clickCard(m, FILE_A)
  assert.equal(asked.length, 1)
  asked[0].go(); await settle(m)
  assert.ok(!cardSub(m, FILE_A).includes(BUSY))
})

test('#8486 卡片與照片下面的另存鈕：下載中反灰、按了不多存；預覽裡的另存也不多存', async t => {
  const b = backend(), asked = slow(b.api)
  b.api.fetch = async () => ({ name: 'x', mime: 'text/markdown', data_url: `data:text/markdown;base64,${Buffer.from('# 記錄').toString('base64')}` })
  const m = await openPane(t, b, [NOTE, IMG_C])
  for (const a of [NOTE, IMG_C]) {
    const at = asked.length
    await m.trigger(act(m, a, 'saveas'), 'click')
    assert.equal(act(m, a, 'saveas').getAttribute('aria-disabled'), 'true', a.name)
    await m.trigger(act(m, a, 'saveas'), 'click')
    assert.equal(asked.length, at + 1, a.name)
  }
  await clickCard(m, NOTE); await settle(m)
  const save = viewer(m).querySelector('.pv-save')
  assert.equal(save.disabled, true)
  for (const a of asked) a.cancel()
  await settle(m)
  assert.equal(viewer(m).querySelector('.pv-save').disabled, false)
})
