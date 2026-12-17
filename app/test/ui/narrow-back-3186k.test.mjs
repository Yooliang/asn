import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { reactive, rig, settle, usageRig } from '../helpers/narrow-sheet-rig.mjs'

const { bindNarrowBoxBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#3186 k 窄版群組離線名單：返回鍵只收名單、人還在對話', async () => {
  const t = usageRig()
  try {
    const base = t.depth()
    t.api.toggleOffline()
    await settle()
    assert.deepEqual([t.api.offlineOpen.value, t.nav.sheet, t.depth(), t.records('offline')], [true, 'offline', base + 1, 1], '開名單多一筆記錄')
    t.press()
    await settle()
    assert.deepEqual([t.api.offlineOpen.value, t.nav.sheet, t.depth(), t.pending(), t.env.column], [false, '', base, 0, 'chat'])
  } finally { t.end() }
})

test('#3186 k 窄版群組離線名單：再按一次收起時退掉那一筆；選人等記錄退完才跳過去', async () => {
  const t = usageRig()
  try {
    const base = t.depth()
    t.api.toggleOffline()
    await settle()
    t.api.toggleOffline()
    await settle()
    assert.deepEqual([t.api.offlineOpen.value, t.pending()], [false, 1], '收起時叫了退一筆')
    t.flush()
    await settle()
    assert.deepEqual([t.nav.sheet, t.depth(), t.env.column], ['', base, 'chat'])
    const jumped = []
    t.paneState.jumpMember = key => jumped.push([key, t.nav.sheet, t.depth()])
    t.api.toggleOffline()
    await settle()
    t.api.pickOffline({ key: 'k1', label: '小乙' })
    await settle()
    assert.deepEqual(jumped, [], '記錄還沒退完不跳')
    t.flush()
    await settle()
    assert.deepEqual(jumped, [['k1', '', base]])
  } finally { t.end() }
})

function newPartnerRig() {
  const t = rig()
  const dlg = reactive({ open: false, busy: false })
  bindNarrowBoxBack('new-partner', { state: dlg, hide() { if (!dlg.busy) dlg.open = false } }, t.sheetNav)
  t.back.enter()
  return { ...t, dlg }
}

test('#3186 k 窄版開新夥伴框：返回鍵只關框；正在開的時候關不掉、記錄補回去', async () => {
  const t = newPartnerRig()
  try {
    const base = t.depth()
    t.dlg.open = true
    await settle()
    assert.deepEqual([t.nav.sheet, t.depth()], ['new-partner', base + 1])
    t.dlg.busy = true
    t.press()
    await settle()
    assert.deepEqual([t.dlg.open, t.nav.sheet, t.depth()], [true, 'new-partner', base + 1], '忙的時候按返回，框與記錄都留著')
    t.dlg.busy = false
    t.press()
    await settle()
    assert.deepEqual([t.dlg.open, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
  } finally { t.end() }
})

test('#3186 k 清單頁真的接上：開新夥伴框用窄版那一份返回記錄', () => {
  assert.match(read('../../ui/pages/list/list.js'), /bindNarrowBoxBack\('new-partner', \{ state: partnerDlg, hide: dismissPartnerDlg \}, \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}\)/)
})
