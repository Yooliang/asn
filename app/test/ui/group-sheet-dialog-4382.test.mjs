import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as groups from '../../ui/lib/rooms/groups.mjs'
import { createGroupFlow } from '../../ui/lib/rooms/group-flow.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

let GroupSheet
{
  const warm = mountComponent({ render: () => null })
  try { ({ GroupSheet } = await import('../../ui/lib/rooms/group-sheet.mjs')) } finally { warm.unmount() }
}

const FRIEND = { id: 'H/財務', node: 'H', agent: '財務', nick: '財務', status: 'online', device: '家用機' }
const ROOM = { id: 'g1', name: '財務小組', is_host: true, members: [{ key: '~u:me', label: '牧陽', member_kind: 'human', role: 'owner', mine: true }] }
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

function mountSheet() {
  let flow
  const m = mountComponent(GroupSheet, Vue => {
    flow = createGroupFlow({
      api: groups.createGroupApi(async () => ({})), copy: async () => {}, openRoom() {}, refreshRooms: async () => {},
      getFriends: () => [FRIEND], getRoom: id => (id === ROOM.id ? ROOM : undefined), logOf: () => [], reactive: Vue.reactive,
    })
    return { flow }
  })
  return { m, flow }
}
const panelOf = m => m.document.body.querySelector('.dlg-back > .dlg.gs-panel')
const reopen = async (t, open) => { open(t.flow); await t.m.nextTick() }

test('#4382 群組對話框的外殼是共用 AsnDialog：搬到 body、標題與 ✕ 在共用標題列，沒有自刻的遮罩、面板、標題列', async () => {
  const t = mountSheet()
  try {
    await reopen(t, f => f.openCreate())
    const panel = panelOf(t.m)
    assert.ok(panel, '面板是共用對話框 .dlg，帶 gs-panel')
    assert.equal(panel.getAttribute('role'), 'dialog')
    assert.equal(panel.getAttribute('aria-label'), '建立群組')
    assert.equal(panel.querySelector('.dlg-head h3').textContent.trim(), '建立群組')
    assert.ok(panel.querySelector('.dlg-head .dlg-x'), '關閉鈕是共用的 ✕')
    assert.ok(panel.querySelector('.dlg-body > .gs-body') && panel.querySelector('.dlg-body > .gs-foot'), '內容區與按鈕列放在共用外殼裡')
    for (const sel of ['.gs-back', '.gs-head', '.gs-title', '.gs-x']) assertNoEl(t.m.document.body, sel, `沒有自刻的 ${sel}`)
    assert.equal(t.m.document.body.querySelectorAll('[role="dialog"]').length, 1, '只有一層對話框')
  } finally { t.m.unmount() }
})

test('#4382 Esc、點遮罩、按 ✕ 都照 AsnDialog 的規矩收掉群組對話框', async () => {
  const t = mountSheet()
  try {
    await reopen(t, f => f.openJoin())
    await t.m.trigger(t.m.document.body, 'keydown', { key: 'Escape' })
    assert.equal(t.flow.state.view, '', '焦點不在對話框裡按 Esc 也收掉')
    await reopen(t, f => f.openManage('g1'))
    assert.equal(panelOf(t.m).getAttribute('aria-label'), '財務小組：成員與設定')
    await t.m.trigger(panelOf(t.m), 'mousedown')
    assert.equal(t.flow.state.view, 'manage', '點框裡面不收')
    await t.m.trigger(panelOf(t.m).parentElement, 'mousedown')
    assert.equal(t.flow.state.view, '', '點遮罩收掉')
    await reopen(t, f => f.openCreate())
    await t.m.trigger(panelOf(t.m).querySelector('.dlg-x'), 'click')
    assert.equal(t.flow.state.view, '', '按 ✕ 收掉')
    assertNoEl(t.m.document.body, '.dlg-back', '收掉後外殼整個不在')
  } finally { t.m.unmount() }
})

test('#4382 隱私說明只有一個常數：建立、邀請「？」、加入、成員與設定用的都是 PRIVACY_NOTE', async () => {
  assert.equal(groups.PRIVACY_NOTE, '群組內的人與他們的 AI 都看得到你在群組說的話。')
  assert.ok(!('INVITE_HELP' in groups), 'groups.mjs 不再有第二個隱私說明常數')
  const said = Object.values(groups).filter(v => typeof v === 'string' && v.includes('看得到你在群組說的話'))
  assert.equal(said.length, 1, 'groups.mjs 只有一句隱私說明')
  const sheet = read('../../ui/lib/rooms/group-sheet.mjs')
  assert.doesNotMatch(sheet, /INVITE_HELP|看得到你在群組說的話/)
  assert.equal((sheet.match(/PRIVACY_NOTE/g) ?? []).length, 6, '匯入一次、交給樣板一次、樣板裡四處；加入那一處在共用的邀請說明（#4409）')
  const preview = read('../../ui/lib/rooms/invite-preview.mjs')
  assert.doesNotMatch(preview, /看得到你在群組說的話/)
  assert.equal((preview.match(/PRIVACY_NOTE/g) ?? []).length, 3, '邀請說明：匯入、交給樣板、樣板裡一處')

  const t = mountSheet()
  const notes = () => [...t.m.document.body.querySelectorAll('.gs-body .asn-note')].map(n => n.textContent.trim())
  const help = async () => {
    t.m.document.body.querySelector('.gs-seedrow .asn-help').click(); await t.m.nextTick()
    return t.m.document.body.querySelector('.gs-seedrow .asn-note').textContent.trim()
  }
  try {
    await reopen(t, f => f.openCreate())
    assert.ok(notes().includes(groups.PRIVACY_NOTE), '建立')
    await reopen(t, f => f.openManage('g1'))
    assert.ok(notes().includes(groups.PRIVACY_NOTE), '成員與設定')
    await reopen(t, f => f.openInvite({ type: 'room', roomId: 'g1' }))
    assert.equal(await help(), groups.PRIVACY_NOTE, '邀請進群組的「？」')
    t.flow.close(); await reopen(t, f => f.openInvite({ type: 'friend', friend: FRIEND }))
    assert.equal(await help(), '原本的一對一對話不受影響；' + groups.PRIVACY_NOTE, '一對一邀請的「？」')
  } finally { t.m.unmount() }
})

const THEMES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui', 'themes')
const readCss = rel => fs.readFileSync(path.join(THEMES, rel), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

function cssRules(text) {
  const top = []
  const media = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('{', i)
    if (open < 0) break
    const head = text.slice(i, open).trim()
    if (head.startsWith('@media')) {
      let depth = 1, j = open + 1
      while (j < text.length && depth > 0) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++ }
      for (const r of cssRules(text.slice(open + 1, j - 1)).top) media.push({ ...r, media: head })
      i = j
      continue
    }
    const close = text.indexOf('}', open)
    top.push({ selectors: head.split(',').map(s => s.trim()), body: text.slice(open + 1, close) })
    i = close + 1
  }
  return { top, media }
}

function specificity(sel) {
  const s = sel.replace(/:has\([^)]*\)/g, '')
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length
  const types = (s.replace(/\[[^\]]*\]|[.#:][\w-]+/g, ' ').match(/[a-z][\w-]*/gi) ?? []).length
  return ids * 10000 + cls * 100 + types
}

const declOf = (body, prop) => body.match(new RegExp(`(?:^|;)${prop}:([^;]+)`))?.[1]?.trim() ?? null
const bestFor = (rules, match, prop) => rules
  .flatMap(r => r.selectors.filter(match).map(sel => ({ sel, spec: specificity(sel), value: declOf(r.body, prop) })))
  .filter(x => x.value !== null)
  .sort((a, b) => b.spec - a.spec)[0] ?? null

test('#4382 現代與 LINE 外觀下，窄版群組對話框仍是上方兩角圓、只有上框；寬版維持 10px 四角', () => {
  const skin = cssRules(readCss('shared/skin-common.css'))
  const group = cssRules(readCss('base/group.css'))
  const onDlg = sel => /\.dlg$/.test(sel)
  const onPanel = sel => /\.gs-panel$/.test(sel)
  const skinRadius = bestFor(skin.top, onDlg, 'border-radius')
  const skinBorder = bestFor(skin.top, onDlg, 'border')
  assert.ok(skinRadius && skinBorder, '外觀檔應該有替 .dlg 設圓角與框線的規則')
  const narrowRadius = bestFor(group.top, onPanel, 'border-radius')
  const narrowWidth = bestFor(group.top, onPanel, 'border-width')
  assert.ok(narrowRadius.spec > skinRadius.spec, `窄版圓角的選擇器 ${narrowRadius.sel} 權重要高過外觀的 ${skinRadius.sel}`)
  assert.ok(narrowWidth.spec > skinBorder.spec, `窄版框線的選擇器 ${narrowWidth.sel} 權重要高過外觀的 ${skinBorder.sel}`)
  assert.equal(narrowRadius.value, '14px 14px 0 0')
  assert.equal(narrowWidth.value, '1px 0 0')
  const wideRules = group.media.filter(r => /min-width:\s*780px/.test(r.media))
  const wideRadius = bestFor(wideRules, onPanel, 'border-radius')
  const wideWidth = bestFor(wideRules, onPanel, 'border-width')
  assert.ok(wideRadius.spec >= narrowRadius.spec, '寬版圓角要蓋得過窄版那條')
  assert.ok(wideWidth.spec >= narrowWidth.spec, '寬版框線要蓋得過窄版那條')
  assert.equal(wideRadius.value, '10px')
  assert.equal(wideWidth.value, '1px')
})
