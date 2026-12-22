import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnWebSessions } from '../../ui/parts/web-sessions.mjs'
import { AsnDeviceRow } from '../../ui/parts/device-list.mjs'
import { WEB_SESSIONS_TEXT, sessionRowOf, sessionsView } from '../../ui/lib/device/web-sessions.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
const tagOf = (src, cls) => src.match(new RegExp(`<asn-button\\b[^>]*class="${cls}"[^>]*>`))?.[0] ?? ''
const classCount = selector => (selector.match(/\.[\w-]+/g) ?? []).length

test('#5856 網頁登入每一列用設備列表的同一個列元件 AsnDeviceRow，不另寫列', () => {
  assert.equal(AsnWebSessions.components.AsnDeviceRow, AsnDeviceRow)
  assert.match(AsnWebSessions.template, /<asn-device-row :layout="layout" :d="r\.d" :line="r\.line">/)
  for (const own of ['ws-row', 'ws-line', 'ws-name', 'ws-ago', 'ws-cur']) assert.ok(!AsnWebSessions.template.includes(own), `網頁登入不該再自己畫列（${own}）`)
  assert.equal(Object.keys(AsnWebSessions.props).includes('layout'), true)
})

test('#5856 設備列右側按鈕是 action 插槽：兩種版面預設都還是詳情，網頁登入放登出', () => {
  const slots = [...AsnDeviceRow.template.matchAll(/<slot name="action">([\s\S]*?)<\/slot>/g)].map(m => m[1])
  assert.equal(slots.length, 2)
  for (const inner of slots) assert.match(inner, /\$emit\('open', d\.key\)">\{\{ DEVICE_TEXT\.detail \}\}<\/asn-button>/)
  assert.match(AsnWebSessions.template, /<template #action><asn-button v-if="!r\.current && state\.ask !== r\.d\.key" fixed class="ws-out"/)
  assert.match(AsnWebSessions.template, /<\/asn-button><span v-else class="ws-no-out"><\/span><\/template>/, '沒有登出鈕的列（這個瀏覽器、正在問的那列）插槽也要有東西，不然會掉回預設的詳情鈕')
})

test('#5856 重新整理與全部登出收成一組，一直在清單上方同一個位置，沒有清單時全部登出變灰不消失', () => {
  const group = AsnWebSessions.template.match(/<asn-actions class="ws-actions">([\s\S]*?)<\/asn-actions>/)?.[1] ?? ''
  for (const cls of ['ws-refresh', 'ws-all']) {
    assert.ok(tagOf(group, cls), `${cls} 要在按鈕組裡`)
    assert.ok(!/\bv-if=/.test(tagOf(group, cls)), `${cls} 不能跟著清單出現或消失`)
  }
  assert.match(tagOf(group, 'ws-all'), /:disabled="[^"]*!rows\.length/)
  assert.ok(AsnWebSessions.template.indexOf('ws-actions') < AsnWebSessions.template.indexOf('<ul'), '按鈕組在清單上方')
  assert.equal((AsnWebSessions.template.match(/class="ws-refresh"|class="ws-all"/g) ?? []).length, 2, '兩顆鈕各只有一處')
})

test('#5856 一筆網頁登入變成一列：名稱、最後使用在第二行、這個瀏覽器標出來，不帶拖曳把手', () => {
  const now = Date.parse('2026-12-21T12:00:00Z')
  const rows = sessionsView({ sessions: [
    { node: 'w_self0001', browser: 'Chrome（Windows）', last_seen_at: '2026-12-21T11:59:30Z', signed_out_at: null, current: true },
    { node: 'w_other002', browser: 'Safari（iPhone）', last_seen_at: '2026-12-21T09:00:00Z', signed_out_at: null, current: false },
  ] }, now).map(sessionRowOf)
  assert.deepEqual(rows.map(r => r.d.label), [`Chrome（Windows）${WEB_SESSIONS_TEXT.current}`, 'Safari（iPhone）'])
  assert.deepEqual(rows.map(r => r.label), ['Chrome（Windows）', 'Safari（iPhone）'])
  assert.deepEqual(rows.map(r => r.d.key), ['w_self0001', 'w_other002'])
  assert.ok(rows.every(r => r.d.self === true && r.d.online === true && r.d.hidden === false && r.d.reportTag === ''))
  assert.deepEqual(rows.map(r => r.current), [true, false])
  assert.ok(rows.every(r => r.line.startsWith('最後使用：')))
})

test('#5856 設備頁把清單的版面交給網頁登入，窄版就畫窄版的列', () => {
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /<asn-web-sessions v-if="hostReady\(\)" :layout="deviceListLayout"><template #idle><asn-web-idle :layout="deviceListLayout"><\/asn-web-idle><\/template><\/asn-web-sessions>/)
})

test('#5856 窄版設備列的詳情鈕不再用固定寬，照字的寬度', () => {
  const rule = read('../../ui/themes/base/mobile.css').match(/^([^{\n]*\.m-dv-detail[^{\n]*)\{width:auto\}$/m)
  assert.ok(rule, '窄版詳情鈕要有 width:auto')
  const kit = read('../../ui/themes/base/kit.css')
  const fixed = [/^(\.asn-btn\.fixed)\{width:92px\}$/m, /^(\.m-body \.asn-btn\.fixed)\{width:100px\}$/m].map(re => kit.match(re)?.[1])
  assert.ok(fixed.every(Boolean), '前提：固定寬的兩條都在 kit.css')
  for (const f of fixed) assert.ok(classCount(rule[1]) > classCount(f), `詳情鈕的規則要比「${f}」更具體，才蓋得過`)
  assert.ok(!/\.m-body/.test(rule[1]), '清單頁窄版的設定不在 .m-body 底下，規則不能靠它')
})
