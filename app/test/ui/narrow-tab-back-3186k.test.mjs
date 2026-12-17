import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rig, settle } from '../helpers/narrow-sheet-rig.mjs'
import { createNarrowTabBack } from '../../ui/lib/roster/narrow-tab-back.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function tabRig({ narrow = true } = {}) {
  const t = rig({ narrow, column: 'list' })
  const at = { top: 'partners' }
  const tabBack = createNarrowTabBack({
    history: t.history, others: t.sheetNav.gate, column: () => (t.env.narrow ? t.env.column : ''),
    top: () => at.top, goHome: () => { at.top = 'partners' },
  })
  t.onPop(tabBack.onPop)
  const go = top => { at.top = top; tabBack.sync() }
  const run = async () => { t.flush(); await settle() }
  return { ...t, at, go, run, sync: tabBack.sync }
}

for (const top of ['settings', 'notice']) {
  test(`#3186 k 窄版切到「${top}」：按返回回到夥伴名單，再按才離開`, async () => {
    const t = tabRig()
    try {
      t.go(top)
      assert.equal(t.depth(), 1)
      t.press()
      await settle()
      assert.deepEqual([t.at.top, t.depth(), t.pending()], ['partners', 0, 0])
    } finally { t.end() }
  })
}

test('#3186 k 「設定」「通知」之間互換不加記錄；點回夥伴把那一筆退掉', async () => {
  const t = tabRig()
  try {
    t.go('settings')
    t.go('notice')
    t.go('settings')
    assert.equal(t.depth(), 1)
    t.go('partners')
    await t.run()
    assert.deepEqual([t.at.top, t.depth()], ['partners', 0])
    t.go('notice')
    assert.equal(t.depth(), 1, '退掉之後再切過去照樣推')
  } finally { t.end() }
})

test('#3186 k 從「通知」開對話：返回先回名單（還在通知），再返回到夥伴', async () => {
  const t = tabRig()
  try {
    t.go('notice')
    t.back.enter()
    t.sync()
    assert.deepEqual([t.env.column, t.depth()], ['chat', 2])
    t.press()
    await settle()
    assert.deepEqual([t.env.column, t.at.top, t.depth()], ['list', 'notice', 1])
    t.press()
    await settle()
    assert.deepEqual([t.at.top, t.depth()], ['partners', 0])
  } finally { t.end() }
})

test('#3186 k 對話開著時改點夥伴：回名單後那一筆一起退掉，不留空按一下', async () => {
  const t = tabRig()
  try {
    t.go('settings')
    t.back.enter()
    t.at.top = 'partners'
    t.back.back()
    t.sync()
    await t.run()
    await t.run()
    assert.deepEqual([t.env.column, t.depth(), t.pending()], ['list', 0, 0])
  } finally { t.end() }
})

test('#3186 k 「設定」開了內頁：返回先收內頁、還在設定，再返回到夥伴', async () => {
  const t = tabRig()
  try {
    t.go('settings')
    assert.equal(t.fourth.open({ kind: 'setting', cat: 'notify' }), true)
    const inner = t.depth()
    assert.ok(inner > 1, '內頁疊在分頁那一筆上面')
    for (let i = 1; i < inner; i++) { t.press(); await settle() }
    assert.deepEqual([t.fourthSt.viewing, t.at.top, t.depth()], [false, 'settings', 1])
    t.press()
    await settle()
    assert.deepEqual([t.at.top, t.depth()], ['partners', 0])
  } finally { t.end() }
})

test('#3186 k 寬版不推記錄', () => {
  const t = tabRig({ narrow: false })
  try {
    t.go('settings')
    assert.equal(t.depth(), 0)
  } finally { t.end() }
})

test('#3186 k 清單頁真的接上：分頁或窗格一變就對一次，返回也交給它', () => {
  const src = read('../../ui/pages/list/use-devices-voice.mjs')
  assert.match(src, /createNarrowTabBack\(\{ history: window\.history, others: narrowSheetGate,/)
  assert.match(src, /watch\(\(\) => \[paneOnly\.value, topOf\(tab\.value\)\], tabBack\.sync, \{ immediate: true \}\)/)
  assert.match(src, /window\.addEventListener\('popstate', e => tabBack\.onPop\(e\.state\)\)/)
})
