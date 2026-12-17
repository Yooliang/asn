import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reactive, settle, usageRig } from '../helpers/narrow-sheet-rig.mjs'

const { bindNarrowBoxBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function opsRig() {
  const ran = []
  const dlg = reactive({ open: false })
  const t = usageRig({ runOp: (f, key) => { ran.push(key); dlg.open = true } })
  bindNarrowBoxBack('partner-op', { state: dlg, hide() { dlg.open = false } }, t.sheetNav)
  return { ...t, dlg, ran }
}
const drain = async t => { for (let i = 0; i < 3; i++) { await settle(); t.flush() } await settle() }

test('#4532 窄版「⋯」選單：返回鍵只收選單、人還在對話；點外面收起時退掉那一筆記錄', async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    assert.deepEqual([t.api.opsOpen.value, t.nav.sheet, t.depth(), t.records('ops')], [true, 'ops', base + 1, 1], '開選單多一筆記錄')
    t.press()
    await settle()
    assert.deepEqual([t.api.opsOpen.value, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
    t.api.openOps()
    await settle()
    t.api.closeOps()
    await drain(t)
    assert.deepEqual([t.nav.sheet, t.depth(), t.records('ops'), t.env.column], ['', base, 0, 'chat'])
  } finally { t.end() }
})

test('#4532 窄版「⋯」選單接著開操作框：等選單那一筆退完才開，框開著按返回只關框', async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    t.api.pickOps({ kind: 'op', key: 'rename' })
    assert.deepEqual(t.ran, [], '選單那一筆還沒退完，先不開')
    await drain(t)
    assert.deepEqual([t.ran, t.dlg.open, t.nav.sheet, t.depth()], [['rename'], true, 'partner-op', base + 1])
    t.press()
    await settle()
    assert.deepEqual([t.dlg.open, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
  } finally { t.end() }
})

test('#4532 窄版「⋯」選單接著開用量抽屜：抽屜照樣開得起來，返回鍵只收抽屜', async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    t.api.pickOps({ kind: 'usage', key: 'usage' })
    await drain(t)
    assert.deepEqual([t.api.usageOpen.value, t.nav.sheet, t.depth()], [true, 'usage', base + 1])
    t.press()
    await settle()
    assert.deepEqual([t.api.usageOpen.value, t.depth(), t.env.column], [false, base, 'chat'])
  } finally { t.end() }
})

test('#4532 清單頁真的接上：群組四個框用窄版那一份返回記錄', () => {
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /bindNarrowGroupBack\(\{ flow: groupFlow, sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \} \}\)/)
})

test('#3041 窄版「⋯」選單連點兩次：記錄退完只做一次、只開一個框', { todo: '#4853 窄版選單連點兩次會做兩次' }, async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    t.api.pickOps({ kind: 'op', key: 'rename' })
    t.api.pickOps({ kind: 'op', key: 'rename' })
    await drain(t)
    assert.deepEqual([t.ran, t.dlg.open, t.nav.sheet, t.depth()], [['rename'], true, 'partner-op', base + 1])
  } finally { t.end() }
})
