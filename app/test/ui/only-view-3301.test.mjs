import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { keepOnlyView, narrowRosterPlan, onlyEmptyText, onlyViewOptions, searchEmptyText, ONLY_ALL_LABEL } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { pageTabs } from '../../ui/lib/roster/dims.mjs'
import { rosterShownGroups } from '../../ui/lib/chat/search.mjs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const friends = [
  { id: 'Q/demo', node: 'Q', device: '辦公室', nick: 'demo', status: 'online', engine: 'claude' },
  { id: 'R/阿明', node: 'R', device: '書房電腦', nick: '阿明', status: 'online', engine: 'codex' },
  { id: 'R/小乙', node: 'R', device: '書房電腦', nick: '小乙', status: 'offline', engine: 'claude' },
]
const tabsOf = (dim, list = friends) => pageTabs(list, dim, { selfNode: 'Q', selfName: '辦公室', nodeNames: new Map([['R', '書房電腦']]) }).all
const shownNicks = (plan, { list = friends, tabDim = 'device', query = '' } = {}) => rosterShownGroups(list, { tabDim, ...plan, searchKey: plan.flat ? plan.tabKey : null, selfNode: 'Q', selfName: '辦公室', query, plainText: s => s })
  .map(g => [g.label, g.items.map(f => f.nick)])

test('#3301 只看：分頁依設備時列「全部」加各台設備，跟寬版左欄同一份頁籤', () => {
  assert.deepEqual(onlyViewOptions('device', tabsOf('device')), [{ value: '', label: ONLY_ALL_LABEL }, { value: 'Q', label: '辦公室' }, { value: 'R', label: '書房電腦' }])
  assert.deepEqual(onlyViewOptions('engine', tabsOf('engine')).map(o => o.value), ['', 'claude', 'codex'], '分頁依廠商就列廠商，跟左欄一樣')
})

test('#3301 只看：分頁依不分、或只有一頁時不顯示', () => {
  assert.deepEqual(onlyViewOptions('none', tabsOf('none')), [])
  assert.deepEqual(onlyViewOptions('device', tabsOf('device', friends.slice(0, 1))), [], '只有本機一台')
})

test('#3301 只看：窄版選了一台，名單只留那台的夥伴；選全部照舊列全部', () => {
  const plan = narrowRosterPlan({ narrow: true, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: 'Q', only: 'R' })
  assert.deepEqual(plan, { flat: true, tabKey: 'R', groupDim: 'device' })
  assert.deepEqual(shownNicks(plan), [['書房電腦', ['阿明', '小乙']]])
  const all = narrowRosterPlan({ narrow: true, skin: 'line', tabDim: 'device', groupDim: 'status', tab: 'Q', only: '' })
  assert.deepEqual(shownNicks(all), [['辦公室', ['demo']], ['書房電腦', ['阿明', '小乙']]])
})

test('#3301 只看：寬版不吃只看，左欄選的頁籤照舊；分頁依不分時也不篩', () => {
  assert.equal(narrowRosterPlan({ narrow: false, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: 'Q', only: 'R' }).tabKey, 'Q')
  assert.equal(narrowRosterPlan({ narrow: false, skin: 'line', tabDim: 'device', groupDim: 'status', tab: 'Q', only: 'R' }).tabKey, null)
  assert.equal(narrowRosterPlan({ narrow: true, skin: 'aero', tabDim: 'none', groupDim: 'status', tab: '', only: 'R' }).tabKey, null)
})

test('#3301 只看：選到的那頁不見了就回全部', () => {
  const opts = onlyViewOptions('device', tabsOf('device'))
  assert.equal(keepOnlyView('R', opts), 'R')
  assert.equal(keepOnlyView('Z', opts), '')
  assert.equal(keepOnlyView('R', []), '')
})

test('#3301 只看：分頁依廠商時只留那個廠商', () => {
  const plan = narrowRosterPlan({ narrow: true, skin: 'modern', tabDim: 'engine', groupDim: 'status', tab: '', only: 'codex' })
  assert.deepEqual(shownNicks(plan, { tabDim: 'engine' }).flatMap(([, n]) => n), ['阿明'])
})

test('#3301 只看：選了一台再打字搜尋，只搜那台；沒選照舊搜全部', () => {
  const list = [...friends, { id: 'Q/阿華', node: 'Q', device: '辦公室', nick: '阿華', status: 'online', engine: 'claude' }]
  const plan = narrowRosterPlan({ narrow: true, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: '', only: 'R' })
  assert.deepEqual(shownNicks(plan, { list, query: '阿' }), [['書房電腦', ['阿明']]])
  const all = narrowRosterPlan({ narrow: true, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: '', only: '' })
  assert.deepEqual(shownNicks(all, { list, query: '阿' }).flatMap(([, n]) => n).sort(), ['阿明', '阿華'].sort())
  const wide = narrowRosterPlan({ narrow: false, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: 'R', only: 'R' })
  assert.deepEqual(shownNicks(wide, { list, query: '阿' }).flatMap(([, n]) => n).sort(), ['阿明', '阿華'].sort(), '寬版左欄搜尋照舊搜全部')
})

test('#3301 只看：已封存的夥伴跟著只看篩', () => {
  const archived = [{ id: 'Q/舊', node: 'Q', device: '辦公室', nick: '舊', status: 'offline', engine: 'claude', archived: true }, { id: 'R/老', node: 'R', device: '書房電腦', nick: '老', status: 'offline', engine: 'claude', archived: true }]
  const plan = narrowRosterPlan({ narrow: true, skin: 'aero', tabDim: 'device', groupDim: 'status', tab: '', only: 'R' })
  assert.deepEqual(shownNicks(plan, { list: archived }).flatMap(([, n]) => n), ['老'])
})

test('#3301 只看：選了一台卻沒有夥伴時，空白頁說那台沒有、怎麼看其他的', () => {
  assert.equal(onlyEmptyText('書房電腦'), '書房電腦目前沒有視窗。要看其他的，左邊的選單選「全部」。')
  assert.match(read('pages/list/use-tabs-prefs.mjs'), /onlyLabel\.value \? onlyEmptyText\(onlyLabel\.value\) : '這一頁目前沒有視窗。'/)
})

test('#3301 只看：選了一台又搜尋不到時，空白頁說只搜了那台、怎麼改回搜全部；沒選只看時維持原句', () => {
  assert.equal(searchEmptyText('書房電腦'), '書房電腦沒有符合的聯絡人。要搜全部，左邊的選單選「全部」。')
  assert.equal(searchEmptyText(''), '沒有符合的聯絡人。')
  assert.match(read('pages/list/use-tabs-prefs.mjs'), /normalizeSearchQuery\(query\.value\) \? searchEmptyText\(onlyLabel\.value\) :/)
})

test('#3301 只看：清單頁接上，不存檔、併進搜尋框左邊且不顯示「只看」字、選了非全部變主色（#5522）', () => {
  const prefs = read('pages/list/use-tabs-prefs.mjs')
  assert.match(prefs, /const onlyView = ref\(''\)/)
  assert.match(prefs, /onlyViewOptions\(dims\.tabDim, dev\.value\.all, skin\.value\)/)
  assert.match(prefs, /watch\(onlyOptions, opts => \{ onlyView\.value = keepOnlyView\(onlyView\.value, opts\) \}\)/)
  assert.match(prefs, /only: keepOnlyView\(onlyView\.value, onlyOptions\.value\)/)
  assert.doesNotMatch(read('pages/list/list.js'), /saveMe\([^)]*onlyView/)
  assert.match(prefs, /searchKey: flat \? tabKey : null/)
  assert.match(prefs, /launchPending\.value\.filter\(p => !tabKey \|\| dims\.tabDim !== 'device' \|\| p\.node === tabKey\)/)
  const html = read('pages/list/list.html')
  const box = html.slice(html.indexOf('<span class="search-box">'), html.indexOf('class="search-plus"'))
  assert.ok(box.indexOf('class="only-view"') > -1 && box.indexOf('class="only-view"') < box.indexOf('<input ref="searchInput"'), '設備下拉要在搜尋框裡面、輸入框左邊')
  assert.doesNotMatch(box, /<span>\{\{ ONLY_VIEW_LABEL \}\}<\/span>/, '畫面上不顯示「只看」兩個字')
  assert.match(box, /<label class="only-view" :class="\{ on: onlyView \}" v-if="paneOnly !== '' && onlyOptions\.length">/)
  assert.match(box, /<asn-select v-model="onlyView" :options="onlyOptions" :label="ONLY_VIEW_LABEL"><\/asn-select>/, '無障礙名稱保留')
  assert.match(read('themes/base/style.css'), /\.search-box:has\(> \.only-view\)\{border:1px solid var\(--line\);border-radius:3px/, '下拉與搜尋框共用一個外框')
  assert.match(read('themes/base/style.css'), /\.only-view \.asn-select\{[^}]*border-right:1px solid var\(--line\);border-radius:0/, '下拉與輸入之間只用一條細分隔線')
  assert.match(read('pages/list/list.js'), /app\.component\('asn-select', AsnSelect\)/)
  assert.match(read('themes/base/style.css'), /\.only-view\.on \.asn-select\{background:var\(--btn-primary-bg\);border-color:var\(--btn-primary-line\);color:#fff/)
})
