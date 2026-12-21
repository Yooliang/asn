// #2983（甲）手機設備詳情重整的行為：夥伴清單（和手機名單同一套）、先列 4 位可展開、版本列、平台標誌、「第一次見到」。
// 資料走真的 acctDeviceTree，畫面掛真的 AsnDeviceDetail，夥伴列用 m.html 裡真的那段插槽。
// 點夥伴進對話後的返回，在冒煙 m-dvbuddy 用真的瀏覽記錄走一遍（test/smoke/probes/mdvbuddy.mjs）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnDeviceDetail } from '../../ui/parts/device-detail.mjs'
import { acctDeviceTree } from '../../ui/lib/mobile/mobile-acct.mjs'
import { canRemoveRow } from '../../ui/lib/device/device-order.mjs'
import { DeviceIdentity, platformIcon } from '../../ui/lib/device/device-identity.mjs'
import { nameplateView } from '../../ui/lib/chat/actionbar.mjs'
import { EMPTY_PINS, pinChat } from '../../ui/lib/chat/chat-pins.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { fid } from '../fake-relay.mjs'

const HTML = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
const NARROW_PANEL = /<settings-panel v-if="narrowSet\.panel"[^\n]*/.exec(HTML)?.[0] ?? ''
const WIRE = [/:avatar-of="[^"]*"/, /@buddy="[^"]*"/].map(re => re.exec(NARROW_PANEL)?.[0] ?? '').join(' ')
const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const friend = (node, name, o = {}) => ({ id: fid(node, name), node, agent: name, nick: name, status: 'online', kind: 'claude', lastAt: 0, ...o })
const treeOf = (o = {}) => acctDeviceTree({ selfNode: 'P', now: NOW, ...o })
const rowOf = (o, key) => treeOf(o).find(d => d.key === key)

const mountPhone = (first, props = {}) => {
  const picked = []
  const box = {}
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      box.dev = globalThis.Vue.shallowRef(first)
      return { dev: box.dev, extra: props, narrowDevice: { openBuddy: id => picked.push(id) }, avOf: () => '' }
    },
    template: `<div><asn-device-detail layout="stack" :dev="dev" v-bind="extra" ${WIRE}></asn-device-detail></div>`,
  }
  const m = mountComponent(Host)
  return {
    m, picked,
    show: async dev => { box.dev.value = dev; await m.nextTick() },
    heads: () => m.findAll('h4.m-dv-sech').map(h => h.textContent.trim()),
    nicks: () => m.findAll('.m-group .m-buddy .b-nick').map(e => e.textContent),
    more: () => m.find('.m-group .m-dv-btns button'),
  }
}

test('#2983 詳情的夥伴＝手機名單上這台那一組：封存、通知、併走、ASN 自己不算；釘選在前，其餘照最新訊息', () => {
  const friends = [
    friend('Q', '舊訊息', { lastAt: 100 }), friend('Q', '新訊息', { lastAt: 300 }), friend('Q', '釘住的'),
    friend('Q', '封存的', { archived: true, lastAt: 900 }), friend('Q', '程式本身', { engine: 'asn' }),
    friend('Q', '通知', { isNotice: true }), friend('Q', '併走的', { mergedInto: 'x' }),
    friend('R', '別台的', { lastAt: 999 }), friend('P', '手機上的'),
  ]
  const pins = pinChat(EMPTY_PINS, fid('Q', '釘住的'), 1).state
  const args = { friends, pins, nodeOrder: ['P', 'Q', 'R'], machines: { Q: { platform: 'windows' }, R: { platform: 'macos' } } }
  assert.deepEqual(rowOf(args, 'Q').buddies.map(f => f.nick), ['釘住的', '新訊息', '舊訊息'])
  assert.deepEqual(rowOf(args, 'R').buddies.map(f => f.nick), ['別台的'])
  assert.equal(rowOf(args, 'P').buddies, null, '手機類設備沒有夥伴這一區')
})

test('#2983 夥伴先列 4 位，「全部 N 位」展開、「收合」收回；換一台就收回；點哪一位就開哪一位', async () => {
  const names = ['甲', '乙', '丙', '丁', '戊', '己']
  const friends = [...names.map((n, i) => friend('Q', n, { lastAt: 100 - i, status: i === 1 ? 'offline' : 'online' })), friend('R', '別台的')]
  const args = { friends, nodeOrder: ['P', 'Q', 'R'] }
  const v = mountPhone(rowOf(args, 'Q'))
  try {
    assert.ok(v.heads().includes('夥伴 6'))
    assert.deepEqual(v.nicks(), names.slice(0, 4))
    assert.equal(v.more().textContent.trim(), '全部 6 位')
    assert.equal(v.more().getAttribute('aria-expanded'), 'false')
    await v.m.trigger(v.more(), 'click')
    assert.deepEqual(v.nicks(), names)
    assert.equal(v.more().textContent.trim(), '收合')
    await v.m.trigger(v.more(), 'click')
    assert.deepEqual(v.nicks(), names.slice(0, 4))
    const rows = v.m.findAll('.m-group .m-buddy')
    assert.equal(rows[1].classList.contains('offline'), true, '離線的列和名單一樣淡')
    assert.equal(rows[1].querySelector('.b-st').textContent.trim(), nameplateView(friends[1]).state)
    await v.m.trigger(rows[2], 'click')
    assert.deepEqual(v.picked, [fid('Q', '丙')])
    await v.m.trigger(v.more(), 'click')
    await v.show(rowOf(args, 'R'))
    assert.deepEqual(v.nicks(), ['別台的'])
    assert.ok(!v.more(), '4 位以內沒有展開鈕')   // 找節點的斷言一律 ok(!…)：equal(節點, null) 失敗時要印整棵樹，會卡住不紅
    await v.show(rowOf(args, 'Q'))
    assert.equal(v.nicks().length, 4, '回到這台是收合的')
  } finally { v.m.unmount() }
})

test('#2983 一台沒有夥伴寫「這台沒有夥伴」；手機類設備整區不畫', async () => {
  const args = { friends: [friend('P', '手機上的')], nodeOrder: ['P', 'E'] }
  const v = mountPhone(rowOf(args, 'E'))
  try {
    assert.ok(v.heads().includes('夥伴 0'))
    assert.equal(v.m.find('.m-group .m-card').textContent.trim(), '這台沒有夥伴')
    await v.show(rowOf(args, 'P'))
    assert.ok(!v.m.find('.m-group'))
    assert.ok(!v.heads().some(h => h.startsWith('夥伴')))
  } finally { v.m.unmount() }
})

test('#2983 在線判斷看 ASN 回報：只有 ASN 在線、沒有夥伴的電腦算在線，移除鈕不能按', async () => {
  const args = { friends: [], nodeOrder: ['E'] }
  const on = rowOf({ ...args, asn: { E: [{ version: '0.3.8', status: 'online' }] } }, 'E')
  const off = rowOf(args, 'E')
  assert.deepEqual([on.online, canRemoveRow(on)], [true, false])
  assert.deepEqual([off.online, canRemoveRow(off)], [false, true])
  const v = mountPhone(on)
  const remove = () => v.m.find('.m-dv-actions .m-dv-danger')
  try {
    assert.equal(remove().disabled, true)
    await v.show(off)
    assert.equal(remove().disabled, false)
  } finally { v.m.unmount() }
})

// 雲端代理：後台把節點標成雲端、也從沒送過帳號回報。刻意讓它離線——沒排除雲端的話它會寫「離線中」
const cloudFriend = friend('C', 'c', { cloudNode: true, status: 'offline' })
const NEVER_REPORTED = { loading: false, asnOnline: false, reportedAt: '', msg: '', list: [] }

test('#2983 版本列：有回報寫版本（多個取最新）；#5510 離線、雲端、在線沒回報都寫「尚未回報版本」、雲端也畫版本區', async () => {
  const friends = [friend('Q', 'a'), friend('G', 'b', { status: 'offline' }), cloudFriend, friend('N', 'd')]
  const args = {
    friends, nodeOrder: ['P', 'Q', 'G', 'C', 'N'], reports: { C: NEVER_REPORTED },
    asn: { Q: [{ version: '0.3.7', status: 'away' }, { version: '0.3.8', status: 'online' }] },
  }
  const v = mountPhone(rowOf(args, 'Q'))
  const asnCard = () => v.m.findAll('h4.m-dv-sech').find(h => h.textContent.trim() === 'ASN')?.nextElementSibling.textContent.trim() ?? null
  try {
    assert.equal(asnCard(), '0.3.8')
    await v.show(rowOf(args, 'G'))
    assert.equal(asnCard(), '尚未回報版本', '#5510 離線沒版本寫尚未回報版本')
    await v.show(rowOf(args, 'C'))
    assert.equal(rowOf(args, 'C').cloud, true, '前提：這台是雲端')
    assert.equal(asnCard(), '尚未回報版本', '#5510 雲端也畫 ASN 版本區')
    await v.show(rowOf(args, 'N'))
    assert.equal(asnCard(), '尚未回報版本', '讀不到不整塊消失')
  } finally { v.m.unmount() }
})

test('#2983 新電腦引導卡已經講了沒有夥伴，就不再寫「這台沒有夥伴」；有夥伴照列', async () => {
  const args = { friends: [friend('Q', 'a')], nodeOrder: ['Q', 'E'] }
  const v = mountPhone(rowOf(args, 'E'), { guided: true })
  try {
    assert.ok(!v.m.find('.m-group'))
    await v.show(rowOf(args, 'Q'))
    assert.deepEqual(v.nicks(), ['a'])
  } finally { v.m.unmount() }
})

test('#2983 指紋區：有認得紀錄的別台才有；雲端不列', async () => {
  const args = { friends: [friend('Q', 'a'), cloudFriend], nodeOrder: ['P', 'Q', 'C'], reports: { C: NEVER_REPORTED } }
  const v = mountPhone(rowOf(args, 'Q'), { known: { firstSeenMs: 0 } })
  try {
    assert.ok(v.heads().includes('指紋'))
    assert.equal(rowOf(args, 'C').cloud, true, '前提：這台是雲端')
    await v.show(rowOf(args, 'C'))
    assert.ok(!v.heads().includes('指紋'))
    await v.show(rowOf(args, 'P'))
    assert.ok(!v.heads().includes('指紋'), '手機自己沒有')
  } finally { v.m.unmount() }
})

test('#2983 平台標誌：七種各有一張；雲端用雲，不確定是不是雲端照平台，認不得用螢幕圖', () => {
  const icons = ['windows', 'macos', 'linux', 'android', 'ios'].map(platform => platformIcon({ platform }))
  const all = [...icons, platformIcon({ cloud: true }), platformIcon({})]
  assert.equal(new Set(all.map(i => JSON.stringify(i))).size, 7)
  assert.equal(platformIcon({ platform: 'linux', cloud: true }), platformIcon({ cloud: true }))
  assert.equal(platformIcon({ platform: 'Windows', cloud: null }), platformIcon({ platform: 'windows' }))
  assert.equal(platformIcon({ platform: 'plan9' }), platformIcon({}))
})

test('#2983 平台區：畫出這個平台的標誌與幾行字；「第一次見到」只寫到日，沒有紀錄就沒有那一行', async () => {
  const identity = rowOf({ friends: [friend('Q', 'a')], nodeOrder: ['Q'], machines: { Q: { platform: 'windows' } }, nodeFacts: { Q: { createdMs: NOW - 86_400_000 } } }, 'Q').identity
  const mark = { platform: 'windows', cloud: false, kind: '電腦' }
  const m = mountComponent(DeviceIdentity, { identity, mark, firstSeenMs: Date.parse('2026-10-03T22:15:00+08:00') })
  try {
    const svg = m.find('.m-dv-logo svg')
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24')
    assert.equal(svg.querySelector('path').getAttribute('d'), platformIcon(mark)[0][1].d)
    assert.equal(m.find('.dvid-platform').textContent, 'Windows')
    assert.match(m.find('.dvid-first').textContent, /^第一次見到 2026\/10\/0[34]$/)
    assert.match(m.find('.dvid-created').textContent, /^建立時間 2026\//)
  } finally { m.unmount() }
  const none = mountComponent(DeviceIdentity, { identity, mark: { platform: '', cloud: true, kind: '雲端' } })
  try {
    assert.ok(!none.find('.dvid-first'))
    assert.equal(none.find('.dvid-platform').textContent, '雲端', '沒有平台名時寫類別')
  } finally { none.unmount() }
})
