import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { notifyPlan } from '../../ui/lib/notice/notify-plan.mjs'
import { PLACE_NAME, MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')

test('#4433 新訊息提示判斷只有一份：notifyPlan 只在 notify-plan.mjs，三個消費者都用它', () => {
  const files = walk(UI).filter(f => /\.(mjs|js)$/.test(f))
  assert.ok(files.length > 100, '掃得到整個 ui')
  const defs = files.filter(f => /export (function|const) notifyPlan\b/.test(read(f))).map(f => path.relative(UI, f).replaceAll(path.sep, '/'))
  assert.deepEqual(defs, ['lib/notice/notify-plan.mjs'])
  for (const rel of ['pages/list/chat-open.mjs', 'pages/list/phone-vibrate.mjs', 'pages/list/use-narrow-chat.mjs']) {
    assert.match(read(path.join(UI, rel)), /import \{ notifyPlan \} from '[^']*lib\/notice\/notify-plan\.mjs'/, `${rel} 要用同一份判斷`)
  }
  for (const f of files) assert.ok(!/\b(BANNER_MS|CONTEXT_BANNER_MS)\b/.test(read(f)), `${path.relative(UI, f).replaceAll(path.sep, '/')} 不再有自己的橫幅秒數，秒數跟訊息表走`)
})

test('#4433 F 是右下角小視窗（電腦）／新訊息橫幅（手機），秒數與優先序在表上', () => {
  assert.equal(PLACE_NAME.F, '右下角小視窗（電腦）／新訊息橫幅（手機）')
  const fRows = MESSAGES.filter(r => r.place.includes('F'))
  assert.ok(fRows.length >= 6, 'F 列都在表上')
  for (const r of fRows) assert.equal(r.seconds, 4, `${r.key} 秒數照表`)
  assert.deepEqual(MESSAGES.find(r => r.key === 'context_near_full').place, ['F', 'A'], '手機出口是 F 不可見時落 A')
})

test('#4433 一份判斷同時給電腦與手機，行為照舊', () => {
  const msg = { kind: 'msg', friend: { id: 'A', nick: '甲', status: 'online', hue: 1 }, line: '嗨', sound: 'msg', toast: true }
  const desk = notifyPlan(msg, { caps: capsDesktop, notifyPrefs: { toast: true, msg: true }, status: 'online' })
  assert.deepEqual([desk.sound, desk.toast, desk.vibrate], ['msg', true, 0])
  const phone = notifyPlan(msg, { caps: capsAndroid, phonePrefs: { vibrateMsg: true, vibrateNudge: true } })
  assert.deepEqual([phone.sound, phone.toast, phone.vibrate], [null, false, 60])
  const ctx = notifyPlan({ kind: 'context', friend: msg.friend, line: 'x' }, { caps: capsAndroid, foreground: true })
  assert.equal(ctx.banner.handover, true)
  assert.equal(ctx.banner.ms, undefined, '橫幅秒數由訊息表決定，判斷不帶自己的毫秒')
  assert.equal(notifyPlan({ kind: 'context', friend: msg.friend, line: 'x' }, { caps: capsAndroid, foreground: false }).banner, null)
})
