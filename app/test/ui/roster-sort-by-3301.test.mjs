import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DEFAULT_SORT_BY, SORT_BYS, dimsToSave, loadDims, normalizeSortBy, sortByChoices, sortByUsedBy, withTabDim } from '../../ui/lib/roster/dims.mjs'
import { rosterOrder, rosterShownGroups, sortFriends } from '../../ui/lib/chat/search.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { LOOK_CUSTOM } from '../../ui/lib/settings/look-info.mjs'
import { ME_FIELDS_DESKTOP } from '../../ui/lib/core/storage-keys.mjs'
import { settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { PID, fid } from '../fake-relay.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const D = 86_400_000, NOW = Date.UTC(2026, 11, 17)
const F = (nick, lastAt, activity, o = {}) => ({ id: fid('H', nick), partnerId: PID('H', nick), node: 'H', device: '家用機', nick, agent: nick, status: activity === 'offline' ? 'offline' : 'online', activity, engine: 'claude', lastAt, ...o })
const pins = ids => ({ pins: ids.map((id, i) => ({ id: fid('H', id), at: 1000 + i })), unpinned: [], rev: 1 })
const friends = () => [F('丙', NOW - 1 * D, 'offline'), F('甲', NOW - 5 * D, 'active'), F('戊釘', NOW - 9 * D, 'idle'), F('乙', NOW - 2 * D, 'idle'), F('丁', NOW - 3 * D, 'active')]
const names = list => list.map(f => f.nick)
const byName = list => [...list].sort((a, b) => a.localeCompare(b, 'zh-Hant'))

test('#3301 排序依三個選項，預設最後對話；不認得的值回預設', () => {
  assert.deepEqual(SORT_BYS.map(s => [s.key, s.label]), [['recent', '最後對話'], ['name', '名字'], ['status', '狀態']])
  assert.equal(DEFAULT_SORT_BY, 'recent')
  assert.equal(normalizeSortBy('name'), 'name')
  assert.equal(normalizeSortBy('status'), 'status')
  assert.equal(normalizeSortBy('xx'), 'recent')
  assert.equal(normalizeSortBy(undefined), 'recent')
})

test('#3301 組內照排序依排，釘選的三種都在最上面', () => {
  const p = pins(['戊釘'])
  assert.deepEqual(names(sortFriends(friends(), rosterOrder(p, 'recent'))), ['戊釘', '丙', '乙', '丁', '甲'])
  assert.deepEqual(names(sortFriends(friends(), rosterOrder(p, 'name'))), ['戊釘', ...byName(['甲', '乙', '丙', '丁'])])
  assert.deepEqual(names(sortFriends(friends(), rosterOrder(p, 'status'))), ['戊釘', '丁', '甲', '乙', '丙'], '活躍、閒置、離線，同級照最後對話')
  assert.deepEqual(names(sortFriends(friends(), rosterOrder(p, undefined))), names(sortFriends(friends(), rosterOrder(p, 'recent'))), '沒存過就是最後對話')
})

test('#3301 還沒讀到釘選時，排序依照樣生效；最後對話維持原本的固定順序', () => {
  assert.equal(rosterOrder(null, 'recent'), null)
  assert.deepEqual(names(sortFriends(friends(), rosterOrder(null, 'name'))), byName(['甲', '乙', '丙', '丁', '戊釘']))
  assert.deepEqual(names(sortFriends(friends(), rosterOrder(null, 'status'))), ['丁', '甲', '乙', '戊釘', '丙'])
})

test('#3301 名單分組照排序依排組內，分組依設備、廠商、不分組都一樣；搜尋結果也照它', () => {
  const base = { tabDim: 'device', tabKey: 'H', selfNode: 'H', selfName: '家用機', deviceOrder: [], query: '', plainText: s => s, pins: pins(['戊釘']), sortBy: 'name' }
  const want = ['戊釘', ...byName(['甲', '乙', '丙', '丁'])]
  for (const groupDim of ['device', 'engine', 'none']) assert.deepEqual(names(rosterShownGroups(friends(), { ...base, groupDim })[0].items), want, groupDim)
  assert.deepEqual(names(rosterShownGroups(friends(), { ...base, groupDim: 'device', query: ' ' }).flatMap(g => g.items)), want)
  const searched = rosterShownGroups(friends(), { ...base, groupDim: 'device', query: '丙', sortBy: 'status' }).flatMap(g => g.items)
  assert.deepEqual(names(searched), ['丙'])
  const many = [F('小丙', NOW - 2 * D, 'offline'), F('小甲', NOW - D, 'idle'), F('小乙', NOW - 5 * D, 'active')]
  assert.deepEqual(names(rosterShownGroups(many, { ...base, groupDim: 'none', query: '小' })[0].items), byName(['小甲', '小乙', '小丙']))
  assert.deepEqual(names(rosterShownGroups(many, { ...base, groupDim: 'device', query: '小', sortBy: 'status' }).flatMap(g => g.items)), ['小乙', '小甲', '小丙'])
  const status = rosterShownGroups(friends(), { ...base, groupDim: 'none', sortBy: 'status' })[0].items
  assert.deepEqual(names(status), ['戊釘', '丁', '甲', '乙', '丙'])
})

test('#3301 排序依每台各自存：寫回 asn-me.json，讀回同一份；舊存檔沒有這欄畫面不變', () => {
  assert.equal(dimsToSave({ tabDim: 'device', groupDim: 'status', sortBy: 'name' }).sortBy, 'name')
  assert.equal(dimsToSave({ tabDim: 'device', groupDim: 'status' }).sortBy, 'recent')
  assert.equal(dimsToSave({ tabDim: 'device', groupDim: 'status', sortBy: 'xx' }).sortBy, 'recent')
  assert.equal(loadDims(dimsToSave({ tabDim: 'device', groupDim: 'status', sortBy: 'status' })).sortBy, 'status')
  assert.deepEqual(loadDims({ tabDim: 'device', groupDim: 'status' }), { tabDim: 'device', groupDim: 'status' })
  assert.equal(withTabDim({ tabDim: 'device', groupDim: 'status', sortBy: 'name' }, 'engine').sortBy, 'name', '換分頁依不洗掉排序依')
  assert.ok(ME_FIELDS_DESKTOP.includes('sortBy'))
  assert.deepEqual(settingNeeds('sortBy'), [])
})

test('#3301 外觀頁名單區有排序依，寬版窄版都有，按了送出 sortBy', async () => {
  for (const [caps, custom, layout] of [[capsDesktop, LOOK_CUSTOM.desktop, 'split'], [capsAndroid, LOOK_CUSTOM.mobile, 'stack']]) {
    const m = mountComponent(AsnLookPanel, { items: lookItems(caps, custom), skin: 'aero', layout, values: { skin: 'aero', tabDim: 'device', groupDim: 'engine', groupOrder: [], sortBy: 'status' } })
    try {
      const seg = m.find('.asn-segmented[aria-label="排序依"]')
      assert.ok(seg, layout)
      assert.deepEqual([...seg.querySelectorAll('.asn-seg')].map(b => b.textContent.trim()), ['最後對話', '名字', '狀態'])
      assert.equal(seg.querySelector('.asn-seg[data-value="status"]').getAttribute('aria-checked'), 'true')
      await m.trigger(seg.querySelector('.asn-seg[data-value="name"]'), 'click')
      assert.deepEqual(m.emitted('pick').at(-1)[0], { key: 'sortBy', value: 'name' })
    } finally { m.unmount() }
  }
})

test('#3301 排序依接線：名單用 dims.sortBy，設定快照帶它，指令寫回 dims，操作清單有登記', () => {
  assert.match(read('../../ui/pages/list/use-tabs-prefs.mjs'), /sortBy: dims\.sortBy/)
  assert.match(jsSource('ui/pages/list/list.js'), /sortBy: normalizeSortBy\(dims\.sortBy\)/)
  assert.match(jsSource('ui/pages/list/list.js'), /case 'groupDim': case 'groupOrder': case 'sortBy': Object\.assign\(dims, rosterPick\(dims, op, value, \{ skin: skin\.value \}\)\); break/)
  assert.match(read('../../ui/lib/settings/settings-panel.mjs'), /'sortBy'/)
})

test('#3301 同名夥伴照名字排時不跳位：同名再比最後對話，再比代號，跟原本的陣列順序無關', () => {
  const a = F('claude', NOW - 1 * D, 'active', { id: fid('A', 'claude'), node: 'A' }), b = F('claude', NOW - 3 * D, 'active', { id: fid('B', 'claude'), node: 'B' })
  const c = F('claude', NOW - 3 * D, 'idle', { id: fid('C', 'claude'), node: 'C' })
  for (const by of ['name', 'status']) {
    const one = sortFriends([a, b, c], rosterOrder(null, by)).map(f => f.id)
    assert.deepEqual(sortFriends([c, b, a], rosterOrder(null, by)).map(f => f.id), one, by)
    assert.deepEqual(sortFriends([b, c, a], rosterOrder(null, by)).map(f => f.id), one, by)
  }
  assert.deepEqual(sortFriends([c, b, a], rosterOrder(null, 'name')).map(f => f.id), [a.id, ...[b.id, c.id].sort()])
})

test('#3301 分頁依或分組依已經照活躍度分時，排序依的「狀態」反灰並說明用在哪', () => {
  assert.equal(sortByUsedBy({ tabDim: 'status', groupDim: 'device' }), '分頁依')
  assert.equal(sortByUsedBy({ tabDim: 'device', groupDim: 'status' }), '分組依')
  assert.equal(sortByUsedBy({ tabDim: 'device', groupDim: 'engine' }), '')
  assert.deepEqual(sortByChoices('分組依').map(o => [o.value, o.disabled, o.title]), [['recent', false, ''], ['name', false, ''], ['status', true, '已用在分組依']])
  const seg = (values, skin, layout) => {
    const m = mountComponent(AsnLookPanel, { items: lookItems(capsDesktop, LOOK_CUSTOM.desktop), skin, layout, values: { skin, groupOrder: [], groupPicked: true, ...values } })
    try {
      const b = m.find('.asn-segmented[aria-label="排序依"] .asn-seg[data-value="status"]')
      return [b.hasAttribute('disabled'), b.getAttribute('title') ?? '']
    } finally { m.unmount() }
  }
  assert.deepEqual(seg({ tabDim: 'status', groupDim: 'device' }, 'aero', 'split'), [true, '已用在分頁依'])
  assert.deepEqual(seg({ tabDim: 'device', groupDim: 'status' }, 'aero', 'split'), [true, '已用在分組依'])
  assert.deepEqual(seg({ tabDim: 'device', groupDim: 'engine' }, 'aero', 'split'), [false, ''])
  assert.deepEqual(seg({ tabDim: 'status', groupDim: 'device' }, 'line', 'split'), [false, ''], 'LINE 沒有分頁，分頁依藏起來就不算')
  assert.deepEqual(seg({ tabDim: 'status', groupDim: 'device' }, 'aero', 'stack'), [false, ''], '窄版沒有分頁，分頁依不算')
  assert.deepEqual(seg({ tabDim: 'device', groupDim: 'status' }, 'aero', 'stack'), [true, '已用在分組依'])
})

test('#3301 設定首頁外觀那一列的摘要列出排序依，名單頁把 dims.sortBy 傳進摘要', () => {
  const st = { skin: 'aero', frame: 'custom', mode: 'merged', dpMode: 'right', toolbar: 'bottom', bubble: 'color', tabDim: 'engine', groupDim: 'status' }
  assert.match(catSummary('look', st), /分組依活躍度、排序依最後對話$/)
  assert.match(catSummary('look', { ...st, sortBy: 'name' }), /排序依名字$/)
  assert.match(catSummary('look', { ...st, sortBy: 'xx' }, { narrow: true }), /排序依最後對話$/)
  assert.match(read('../../ui/pages/list/use-devices-voice.mjs'), /sortBy: dims\.sortBy/)
})
