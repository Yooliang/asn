// #3027：夥伴管理的「重開」改叫「喚醒」。使用者只看到一個詞；底下仍是兩種操作（內建通道送 restart、其他送 resume）。
// 用真的 menuItems／buildPartnerMenu／確認框文字／進度文字，把每一種夥伴在每個入口看到的列掃一遍。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { OP_LABEL, menuItems, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { DETAIL_TEXT, PLATE_LABEL, STATUS_LABEL } from '../../ui/lib/partner/partner-status.mjs'
import { statusText } from '../../ui/lib/tasks/task-manager.mjs'
import { CHATPANE_TEMPLATE } from '../../ui/lib/chat/chatpane/template.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { PID, fid } from '../fake-relay.mjs'

const LAUNCHER = { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\work'] }
const ctx = { machines: machinesByNode({ machines: [{ node: 'H', launcher: LAUNCHER, online: true }] }), loaded: true, signedIn: true, asn: { H: [{ window_name: 'H-ASN' }] } }
const friend = (engine, status, extra = {}) => ({ id: fid('H', engine), node: 'H', partnerId: PID('H', engine), agent: engine, nick: engine, status, engine, ...extra })

// [名稱, 夥伴, 喚醒列應該是哪個操作（null＝不列）, 能不能按]
const CASES = [
  ['Claude 離線', friend('claude', 'offline'), 'resume', true],
  ['Claude 在線', friend('claude', 'online'), null],
  ['pi 離線', friend('pi', 'offline'), 'resume'],
  ['pi 在線', friend('pi', 'online'), null],
  ['內建通道在線', friend('gemini', 'online'), 'restart', true],
  ['內建通道忙碌', friend('gemini', 'busy'), 'restart', true],
  ['內建通道已停止', friend('gemini', 'stopped'), 'restart', true],
  ['內建通道離線', friend('gemini', 'offline'), 'restart', false],
  ['雲端代理', friend('cloud', 'online'), null],
  ['其他引擎在線', friend('codex', 'online'), null],
]

const SURFACES = ['context', 'panel', 'more', 'phone']
const rowsOf = (f, surface) => buildPartnerMenu(f, ctx, surface, { slots: { window: { wake: true, ok: true } } })

test('#3027 每一個入口最多一列「喚醒」，沒有任何一列叫「重開」或叫人按「重開」', () => {
  for (const [name, f] of CASES) {
    for (const surface of SURFACES) {
      const rows = rowsOf(f, surface)
      const wake = rows.filter(r => r.label.startsWith('喚醒'))
      assert.ok(wake.length <= 1, `${name}／${surface}：出現 ${wake.length} 列喚醒`)
      for (const r of rows) assert.ok(!`${r.label}${r.reason}`.includes('重開'), `${name}／${surface}：「${r.label}｜${r.reason}」`)
    }
  }
})

test('#3027 喚醒那一列背後的操作與能不能按照舊：內建通道送 restart，其他送 resume，用不到就不列', () => {
  for (const [name, f, op, ok] of CASES) {
    for (const surface of ['context', 'phone']) {
      const wake = rowsOf(f, surface).filter(r => r.label.startsWith('喚醒'))
      assert.deepEqual(wake.map(r => r.key.replace(/^p:/, '')), op ? [op] : [], `${name}／${surface}`)
      if (op && ok !== undefined) assert.equal(wake[0].ok, ok, `${name}／${surface} 能不能按`)
    }
  }
})

test('#3027 兩種操作在畫面上都叫「喚醒」：按鈕、確認框、結果句', () => {
  assert.equal(OP_LABEL.restart, '喚醒')
  assert.equal(OP_LABEL.resume, '喚醒')
  const d = opDialogText('restart', 'Gemini', '家用機', 'acp')
  assert.deepEqual([d.title, d.ok, d.auto], ['喚醒', '喚醒', false])
  assert.ok(d.lead.startsWith('要喚醒「Gemini」'), d.lead)
  assert.equal(opProgressView({ status: 'ok' }, { op: 'restart' }).text, '已喚醒，對話保留。')
  assert.equal(opProgressView({ status: 'ok', result: { kind: 'acp' } }, { op: 'close' }).text, '已關閉，名單上顯示「離線」，按「喚醒」可恢復')
})

test('#3027 「關閉」不分視窗或內建通道同一個詞：按鈕、確認框', () => {
  for (const [name, engine] of [['Claude 在線', 'claude'], ['pi 在線', 'pi'], ['內建通道在線', 'gemini']]) {
    for (const surface of SURFACES) {
      const rows = rowsOf(friend(engine, 'online'), surface)
      for (const r of rows) assert.ok(!`${r.label}${r.reason}`.includes('關閉視窗'), `${name}／${surface}：「${r.label}｜${r.reason}」`)
    }
    assert.equal(menuItems(friend(engine, 'online'), ctx).find(i => i.key === 'close').label, '關閉', name)
  }
  for (const engine of ['claude', 'pi', 'acp']) {
    const d = opDialogText('close', '小幫手', '家用機', engine)
    assert.deepEqual([d.title, d.ok], ['關閉', '關閉'], engine)
    assert.ok(!d.lead.includes('暫時看不到'), `${engine}：${d.lead}`)
  }
})

test('#3027 按下關閉到有結果之間寫「關閉中…」；其他操作照舊', () => {
  for (const status of ['pending', 'taken']) {
    assert.equal(opProgressView({ status }, { op: 'close' }).text, '關閉中…', status)
    assert.notEqual(opProgressView({ status }, { op: 'info' }).text, '關閉中…', status)
  }
})

test('#3027 關閉後的內建通道在畫面上就是「離線」，而且仍然喚得醒', () => {
  assert.equal(PLATE_LABEL.stopped, PLATE_LABEL.offline)
  assert.equal(STATUS_LABEL.stopped, STATUS_LABEL.offline)
  assert.equal(DETAIL_TEXT.stopped, '離線')
  assert.equal(statusText('stopped'), '離線')
  const items = menuItems(friend('gemini', 'stopped'), ctx)
  assert.equal(items.find(i => i.key === 'restart').ok, true, '值仍是 stopped，喚醒要能按')
  assert.equal(items.find(i => i.key === 'rename').reason, '已離線，先按「喚醒」才能「改名」')
  for (const i of items) assert.ok(!i.reason.includes('已停止'), `${i.key}：${i.reason}`)
  assert.ok(!CHATPANE_TEMPLATE.includes('已停止'), '黃條不再寫「已停止」')
})

test('#3027 工作管理員會看到的喚醒灰字（內建通道）不再自相矛盾', () => {
  const it = menuItems(friend('gemini', 'offline'), ctx).find(i => i.key === 'resume')
  assert.equal(it.ok, false)
  assert.equal(it.reason, '這個夥伴由 ASN 內建通道執行，請在夥伴管理按「喚醒」')
})
