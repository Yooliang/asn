import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { narrowSettingKeys } from '../../ui/lib/roster/narrow-settings.mjs'
import { SETTING_CATS, catByKey } from '../../ui/lib/settings/settings-cats.mjs'
import { SCENARIOS, SET_SCENARIOS, SET_STATE_GAPS, SET_STATE_MATRIX, injectSource, probeKind, probeSource, tableFor } from '../smoke/smoke-lib.mjs'
import { SET_NARROW_REOPEN_JS } from '../smoke/smoke-set-narrow.mjs'

const SKINS = ['aero', 'modern', 'line']
const PHONE_KEYS = narrowSettingKeys({ phone: true })
const PHONE_360 = ['look', 'update', 'notify', 'notices', 'about']
const STATES = ['empty', 'error', 'busy']
const STATE_CATS = ['devices', 'accounts']
const byName = new Map(SCENARIOS.map(s => [s.name, s]))

const deskNames = SETTING_CATS.flatMap(c => SKINS.map(k => `list-set-${c.key}-${k}`))
const phoneNames = PHONE_KEYS.flatMap(k => SKINS.map(sk => `m-set-${k}-${sk}`))
const phone360 = PHONE_360.map(k => `m-set-${k}-360`)
const deskHas = c => SETTING_CATS.some(x => x.key === c)
const stateNames = STATE_CATS.flatMap(c => STATES.filter(st => !(`${c}:${st}` in SET_STATE_GAPS)).flatMap(st => [`list-set-${c}-${st}`, `m-set-${c}-${st}`]))
const NARROW_W = 360
const narrowNames = SETTING_CATS.flatMap(c => SKINS.map(k => `list-set-narrow-${c.key}-${k}`))

test('分類來源：電腦至少 12 類、清單頁手機版至少 11 類、鍵不重複、手機的類都在電腦那份裡', () => {
  assert.ok(SETTING_CATS.length >= 12, `電腦的設定類只剩 ${SETTING_CATS.length} 類`)
  assert.ok(PHONE_KEYS.length >= 11, `手機的設定類只剩 ${PHONE_KEYS.length} 類`)
  assert.equal(new Set(SETTING_CATS.map(c => c.key)).size, SETTING_CATS.length, '設定類的鍵不可重複')
  for (const k of PHONE_KEYS) assert.ok(deskHas(k), `手機的 ${k} 電腦那份沒有`)
  for (const k of [...PHONE_360, ...STATE_CATS]) assert.ok(PHONE_KEYS.includes(k), `${k} 不是手機的設定類`)
})

test('覆蓋清單：每一類 × 三套外觀（電腦 900、手機 412）、手機挑幾類再加 360，都在 SCENARIOS 裡；手機的跑清單頁窄版、用手機模擬', () => {
  assert.ok(phone360.length >= 5, `手機 360 寬只剩 ${phone360.length} 類`)
  const missing = [...deskNames, ...phoneNames, ...phone360].filter(n => !byName.has(n))
  assert.deepEqual(missing, [], `少了這些設定頁情境：${missing.join('、')}`)
  for (const n of deskNames) { const s = byName.get(n); assert.equal(s.page, 'pages/list/list.html', n); assert.equal(s.width, 900, n); assert.equal(s.phone, undefined, n); assert.equal(s.state.skin ?? 'aero', n.split('-').pop(), n) }
  for (const n of phoneNames) { const s = byName.get(n); assert.equal(s.page, 'pages/list/list.html', n); assert.equal(s.width, 412, n); assert.equal(s.phone, true, n); assert.equal(s.state.skin ?? 'aero', n.split('-').pop(), n) }
  for (const n of phone360) { const s = byName.get(n); assert.equal(s.page, 'pages/list/list.html', n); assert.equal(s.width, 360, n); assert.equal(s.phone, true, n); assert.equal(s.state.skin ?? 'aero', 'aero', n) }
})

test('電腦窄版：每一類 × 三套外觀，360 寬、整合模式、帶窄版探測；外觀取自名稱最後一段；不跟 900 寬的情境混用名稱', () => {
  const missing = narrowNames.filter(n => !byName.has(n))
  assert.deepEqual(missing, [], `少了這些電腦窄版設定情境：${missing.join('、')}`)
  for (const n of narrowNames) {
    const s = byName.get(n)
    assert.equal(s.page, 'pages/list/list.html', n)
    assert.equal(s.width, NARROW_W, n)
    assert.ok(s.width < 520, `${n} 的寬度要在窄版門檻（520）以下`)
    assert.equal(s.probe.mode, 'desk', n)
    assert.equal(s.probe.narrow, true, `${n} 的探測要帶 narrow（才會跑「進、退、再進」那一段）`)
    assert.equal(s.state.skin ?? 'aero', n.split('-').pop(), n)
    // 存檔是整合模式、停在該類：窄版只在整合模式才存在（分離模式的視窗不看寬度）
    const me = JSON.parse(tableFor(s).store_load.values.me)
    assert.equal(me.winMode, 'merged', `${n} 要是整合模式`)
    assert.equal(me.session.panel.setting, n.split('-')[3], `${n} 的存檔沒有停在那一類`)
  }
  for (const n of [...deskNames, ...phoneNames, ...phone360, ...stateNames]) assert.ok(!byName.get(n).probe.narrow, `${n} 不該帶窄版探測`)
  const withNarrow = probeSource(byName.get('list-set-narrow-me-aero').probe), without = probeSource(byName.get('list-set-me-aero').probe)
  for (const part of ['按返回後應回到設定清單', '從設定清單點進去後', '字被裁掉', '字被省略號截掉', '跑出視窗']) { assert.ok(withNarrow.includes(part), `窄版探測少了「${part}」`); assert.ok(!without.includes(part), `一般探測不該有「${part}」`) }
})

test('電腦窄版設定情境最後停在該類內頁，截圖拍到的不是設定清單', async () => {
  const src = probeSource(byName.get('list-set-narrow-me-aero').probe)
  assert.ok(src.indexOf(SET_NARROW_REOPEN_JS) > src.lastIndexOf('內頁按返回後應回到設定清單'), '返回清單的檢查做完後要再點進內頁')
  const run = async opens => {
    let open = false
    const row = { querySelector: () => ({ textContent: '個人' }), click: () => { open = opens } }
    const host = { querySelector: () => ({}) }
    const list = { querySelectorAll: () => [row], querySelector: sel => (sel === '.nf-host' ? (open ? host : null) : { textContent: open ? '個人' : '設定' }) }
    const body = `return (async () => { ${SET_NARROW_REOPEN_JS} return { ok: true } })()`
    const verdict = await new Function('list', 'title', 'where', 'shown', 'sleep', body)(list, '個人', '寬 360', e => !!e, async () => {})
    return { ok: verdict.ok, open }
  }
  assert.deepEqual(await run(true), { ok: true, open: true })
  assert.deepEqual(await run(false), { ok: false, open: false })
})

test('多狀態：設備、帳號兩類的每個狀態，不是有情境就是有寫明做不出來的原因（沒有第三種）', () => {
  for (const c of STATE_CATS) for (const st of STATES) {
    const key = `${c}:${st}`
    const inMatrix = (SET_STATE_MATRIX[c] ?? []).includes(st), gap = SET_STATE_GAPS[key]
    assert.ok(inMatrix !== Boolean(gap), `${key} 要嘛有情境、要嘛在 SET_STATE_GAPS 寫原因（不能兩者都有或都沒有）`)
    if (gap) assert.ok(gap.length >= 20, `${key} 的原因太短，要寫清楚為什麼做不出來`)
    if (inMatrix) for (const n of [`list-set-${c}-${st}`, `m-set-${c}-${st}`]) assert.ok(byName.has(n), `缺狀態情境 ${n}`)
    else for (const n of [`list-set-${c}-${st}`, `m-set-${c}-${st}`]) assert.ok(!byName.has(n), `${n} 已有情境，卻還列在 SET_STATE_GAPS`)
  }
  assert.deepEqual(Object.keys(SET_STATE_MATRIX).sort(), [...STATE_CATS].sort())
  const made = Object.values(SET_STATE_MATRIX).flat().length, gaps = Object.keys(SET_STATE_GAPS).length
  assert.equal(made + gaps, STATE_CATS.length * STATES.length, '有情境的加上寫明原因的，要剛好是每一類 × 每個狀態')
  assert.equal(stateNames.length, made * 2, '每個有情境的狀態，電腦與手機各一個')
  assert.ok(stateNames.length >= 8, `狀態情境只剩 ${stateNames.length} 個`)
})

test('新增的情境全部帶 shot、探測（等標題＋代表字）、特徵選擇器；名稱不重複；接在既有情境後面', () => {
  const all = [...deskNames, ...phoneNames, ...phone360, ...stateNames, ...narrowNames, 'm-set-devices-add-agent']
  assert.equal(new Set(all).size, all.length, '應有的情境名不重複')
  assert.equal(byName.get('m-set-devices-add-agent')?.probe.flow, 'add-agent', '手機設備頁要有一個情境按下「＋雲端代理」（原本的雲端代理分類搬到這裡）')
  assert.equal(SET_SCENARIOS.length, all.length, '設定頁基準情境的總數跟覆蓋清單算的不同（多了或少了情境）')
  assert.deepEqual(SET_SCENARIOS.map(s => s.name).sort(), [...all].sort())
  assert.equal(new Set(SCENARIOS.map(s => s.name)).size, SCENARIOS.length, 'SCENARIOS 名稱不可重複')
  // 新情境在最後面：既有情境的順序不變
  assert.deepEqual(SCENARIOS.slice(-SET_SCENARIOS.length).map(s => s.name), SET_SCENARIOS.map(s => s.name))
  for (const s of SET_SCENARIOS) {
    assert.equal(s.shot, `${s.name}.png`, `${s.name} 要帶 shot（進畫面比對）`)
    assert.ok(s.ready && /panel-h|dv-set|m-row-btn/.test(s.ready), `${s.name} 要等設定頁的特徵元素`)
    assert.ok(s.probe?.setPage === true, `${s.name} 要用 setPage 探測`)
    assert.ok(s.probe.heading && s.probe.key, `${s.name} 要斷言分類標題`)
    assert.ok(Array.isArray(s.probe.want) && s.probe.want.length > 0 && s.probe.want.every(w => typeof w === 'string' && w.length >= 2), `${s.name} 要斷言畫面上有該類的代表字`)
    assert.ok(!s.probe.want.some(w => /^__.*__$/.test(w)), `${s.name} 的代表字還是佔位字`)
    assert.equal(s.state.signedIn, true, s.name)
  }
})

test('標題斷言：電腦是「設定：<分類名>」、手機是內頁標題（分類名），都從來源的 title 算，不寫死', () => {
  for (const c of SETTING_CATS) for (const k of SKINS) { assert.equal(byName.get(`list-set-${c.key}-${k}`).probe.heading, `設定：${c.title}`); assert.equal(byName.get(`list-set-narrow-${c.key}-${k}`).probe.heading, `設定：${c.title}`) }
  for (const k of PHONE_KEYS) for (const sk of SKINS) { const p = byName.get(`m-set-${k}-${sk}`).probe; assert.equal(p.heading, catByKey(k).title); assert.equal(p.row, catByKey(k).title) }
  assert.equal(new Set(SETTING_CATS.map(c => c.title)).size, SETTING_CATS.length, '設定類彼此標題不同，才能分辨畫的是別類')
})

test('假後台表：電腦存檔停在該類、手機停在設定分頁；手機的裝假安卓外殼、只回手機版有的指令；兩類的狀態表（空、錯誤）各自不同；錯誤用 __fail', () => {
  for (const c of SETTING_CATS) {
    const t = tableFor(byName.get(`list-set-${c.key}-aero`))
    assert.equal(JSON.parse(t.store_load.values.me).session.panel.setting, c.key, `${c.key} 的存檔沒有停在那一類`)
    assert.equal(t.__phoneShell, undefined, `${c.key} 的電腦情境不該裝手機外殼`)
  }
  for (const k of PHONE_KEYS) {
    const t = tableFor(byName.get(`m-set-${k}-aero`))
    assert.equal(JSON.parse(t.store_load.values.me).navTab, 'me')
    assert.equal(t.__phoneShell, true, `${k} 要裝手機外殼，清單頁才會走手機那一套`)
    assert.ok(t.__only.includes('android_acct_roster') && !t.__only.includes('partner_launch_local'), `${k} 只能回手機版有的指令`)
  }
  assert.equal(JSON.parse(tableFor(byName.get('list-set-look-line')).store_load.values.me).skin, 'line')
  assert.equal(JSON.parse(tableFor(byName.get('m-set-look-modern')).store_load.values.me).skin, 'modern')
  const T = n => tableFor(byName.get(n))
  assert.equal(T('list-set-devices-aero').cloud_agent_list.nodes.length, 3)
  assert.ok(T('list-set-accounts-error').__fail.acct_roster && T('m-set-accounts-error').__fail.android_acct_roster)
  assert.equal(T('list-set-devices-empty').relay_list.members.length, 0)
  assert.ok(T('list-set-devices-aero').relay_list.members.length >= 3)
  for (const c of STATE_CATS) for (const side of ['list', 'm']) {
    const sts = ['aero', ...(SET_STATE_MATRIX[c] ?? [])]
    const tabs = sts.map(st => JSON.stringify(T(`${side}-set-${c}-${st}`)))
    assert.equal(new Set(tabs).size, tabs.length, `${side} ${c} 的狀態假後台表有重複`)
  }
})

test('假 Tauri：__fail 回錯誤、__hang 永遠不回、其他指令照舊', async () => {
  const ctx = vm.createContext({ globalThis: null, setTimeout, clearTimeout, setInterval, clearInterval, JSON, Promise })
  ctx.globalThis = ctx
  vm.runInContext(injectSource({ a: 1, b: 2, c: 3, __fail: { b: '連線逾時' }, __hang: ['c'] }), ctx)
  const inv = ctx.__TAURI__.core.invoke
  assert.equal(await inv('a'), 1)
  await assert.rejects(inv('b'), e => e === '連線逾時')
  let settled = false
  inv('c').then(() => { settled = true }, () => { settled = true })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(settled, false, '__hang 的指令不該回')
  assert.deepEqual(Array.from(ctx.__smokeCalls, x => x[0]), ['a', 'b', 'c'])
})

test('探測：每個設定頁情境的探測原始碼語法正確、帶入標題與代表字；種類名稱看得出是哪一類', () => {
  for (const s of SET_SCENARIOS) {
    const src = probeSource(s.probe)
    assert.doesNotThrow(() => new vm.Script(src), s.name)
    assert.ok(src.includes(JSON.stringify(s.probe.heading)), `${s.name} 的探測沒有帶入標題`)
    for (const w of s.probe.want) assert.ok(src.includes(JSON.stringify(w)), `${s.name} 的探測沒有帶入代表字「${w}」`)
    assert.ok(probeKind(s.probe).includes(s.probe.key), s.name)
  }
})
