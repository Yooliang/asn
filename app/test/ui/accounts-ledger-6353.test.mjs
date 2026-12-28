import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { casePage } from '../helpers/partner-page.mjs'
import { quotaStateOf, rosterQuota } from '../../ui/lib/account/account-roster.mjs'
import { createAccountsLedger, keepAccountsLedger, ledgerPartners, ledgerQuota } from '../../ui/lib/account/accounts-ledger.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'

const VECTORS = new URL('../../../shared/test-vectors/', import.meta.url)
const vector = f => JSON.parse(fs.readFileSync(new URL(f, VECTORS), 'utf8'))
const quotaCases = vector('quota-state.json'), partnerCases = vector('partner-account.json')
const now = Date.parse(quotaCases.now)
const NAMES = { N: '工作機', M: '家用機' }
const rosterOf = c => ({ now: quotaCases.now, accounts: [{ vendor: c.vendor ?? 'claude', account: 'a@x.tw', plan: c.plan ?? '', windows: c.windows, nodes: [{ node: 'N', current: true }] }] })
const quotaOf = c => Object.values(ledgerQuota(rosterOf(c), { nodeLabel: n => NAMES[n] ?? n }))[0]
const at = (q, ms) => q.states.filter(s => s.from_ms <= ms).at(-1)

test('#6353 額度帳本存的每一段狀態：任何時候查都跟帳號頁當場算的一樣，共用案例逐筆相同', () => {
  for (const c of quotaCases.cases) {
    const entry = rosterOf(c).accounts[0], q = quotaOf(c)
    assert.equal(at(q, now).state, c.state, c.name)
    assert.equal(at(q, now).window, c.window, c.name)
    const edges = q.states.map(s => s.from_ms).filter(Boolean)
    for (const ms of [now, now + 9 * 86_400_000, ...edges.flatMap(e => [e - 1, e, e + 1])]) {
      const want = quotaStateOf(entry, { now: ms })
      assert.deepEqual([at(q, ms).state, at(q, ms).window], [want.state, want.window], `${c.name}＠${ms}`)
      const parts = rosterQuota(entry, { now: ms }).parts
      const lines = q.windows.map(w => (at(q, ms).over.includes(w.slot) ? `${w.label}已重置，待更新` : `${w.label}剩 ${w.left_pct}%`))
      if (q.windows.length) assert.deepEqual(lines, parts.map(p => p.split('・')[0]), `${c.name}＠${ms}`)
    }
  }
})

test('#6353 正在用的夥伴：存進額度帳本的跟帳號頁抽屜同一個答案，共用案例逐筆相同', () => {
  for (const c of partnerCases.cases) {
    const page = casePage(c, partnerCases.devices, now)
    const saved = ledgerPartners(page.roster, page.tree)
    const got = Object.fromEntries(c.partners.map(p => [p.id, Object.entries(saved).filter(([, who]) => who.some(x => x.id === p.id)).map(([k]) => k.split('|')[1]).join('＋') || null]))
    assert.deepEqual(got, c.expect, c.name)
  }
})

test('#6353 命令列測試吃的額度帳本案例，就是畫面現在會存的那一份', () => {
  const fresh = {
    now_ms: now,
    quota: Object.fromEntries(quotaCases.cases.map(c => [c.name, ledgerQuota(rosterOf(c), { nodeLabel: n => NAMES[n] ?? n })])),
    partners: Object.fromEntries(partnerCases.cases.map(c => { const p = casePage(c, partnerCases.devices, now); return [c.name, { quota: ledgerQuota(p.roster), partners: ledgerPartners(p.roster, p.tree) }] })),
  }
  const file = new URL('quota-ledger.json', VECTORS)
  if (process.env.ASN_GOLDEN_UPDATE === '1') fs.writeFileSync(file, JSON.stringify(fresh, null, 1).replace(/\n {3,}/g, '') + '\n')
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(fresh)), '帳號頁的算法改了：ASN_GOLDEN_UPDATE=1 重錄 quota-ledger.json，並看命令列要不要一起改')
})

const ROSTER = rosterOf(quotaCases.cases[0])
const quiet = () => {}
const uiWith = ({ ledger, roster }) => createAccountsUi({ invoke: async () => null, reactive, ledger, local: false, api: { roster } })
const fakeStorage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v) }, removeItem: k => { m.delete(k) }, m } }
const withStorage = async (storage, fn) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  try { return await fn() } finally { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage }
}

test('#6353 電腦版只有一份：開起來先用額度帳本那份畫，瀏覽器裡的舊副本清掉、之後也不再寫', async () => {
  const st = fakeStorage()
  st.setItem('asnRosterCache', JSON.stringify(rosterOf(quotaCases.cases[1])))
  await withStorage(st, async () => {
    let release
    const gate = new Promise(r => { release = r })
    const ledger = createAccountsLedger({ log: quiet, api: { ledgerRead: async () => ({ ok: true, data: ROSTER }) } })
    const fresh = rosterOf(quotaCases.cases[2])
    const ui = uiWith({ ledger, roster: async () => { await gate; return fresh } })
    assert.equal(ui.state.roster, null, '不從瀏覽器的舊副本開始')
    const reading = ui.refreshRoster()
    for (let i = 0; i < 20 && !ui.state.roster; i++) await Promise.resolve()
    assert.deepEqual(ui.state.roster, ROSTER, '後台還沒回來，先用帳本那份')
    assert.equal(ui.state.rosterLive, false, '還不算這次讀到的')
    release(); await reading
    assert.deepEqual([ui.state.roster, ui.state.rosterLive, ui.state.rosterReads], [fresh, true, 1])
    assert.equal(st.m.has('asnRosterCache'), false)
  })
})

test('#6353 帳本讀不出來、後台也讀不到：維持沒有列表；後台讀不到而帳本有，就沿用帳本那份', async () => {
  const down = async () => { throw new Error('offline') }
  const said = []
  const broken = createAccountsLedger({ log: (...a) => said.push(a.join(' ')), clearOld: quiet, api: { ledgerRead: async () => ({ error: 'broken_state' }) } })
  const a = uiWith({ ledger: broken, roster: down })
  await a.refreshRoster()
  assert.equal(a.state.roster, null)
  assert.ok(said.some(s => s.includes('broken_state')), '讀不出來要留一行記錄')
  const b = uiWith({ ledger: createAccountsLedger({ log: quiet, clearOld: quiet, api: { ledgerRead: async () => ({ ok: true, data: ROSTER }) } }), roster: down })
  await b.refreshRoster()
  assert.deepEqual([b.state.roster, b.state.rosterLive], [ROSTER, false])
})

test('#6353 什麼時候存：每次向後台讀到就存、夥伴換帳號或上下線也存；沒變的不存，只有舊資料時不存', async () => {
  const saves = []
  const state = reactive({ roster: ROSTER, rosterLive: false, rosterReads: 0 })
  const buddies = ref([])
  const devices = () => [{ key: 'N', label: '工作機', self: true, vendors: [], buddies: buddies.value }]
  keepAccountsLedger({ watch, computed, state, devices, nodeLabel: () => n => n, ledger: { save: (roster, more) => { saves.push(ledgerPartners(roster, more.devices)) } } })
  buddies.value = [{ id: 'N/p1', nick: '皮皮', engine: 'claude' }]
  await nextTick()
  assert.equal(saves.length, 0, '還沒向後台讀到，不拿舊資料蓋')
  state.rosterLive = true; state.rosterReads++
  await nextTick()
  assert.deepEqual(saves, [{ 'claude|a@x.tw': [{ id: 'N/p1', name: '皮皮', device: '工作機' }] }])
  buddies.value = [{ id: 'N/p1', nick: '皮皮', engine: 'claude' }]
  await nextTick()
  assert.equal(saves.length, 1, '夥伴沒變就不寫檔')
  buddies.value = []
  await nextTick()
  assert.deepEqual(saves.at(-1), { 'claude|a@x.tw': [] })
  state.rosterReads++
  await nextTick()
  assert.equal(saves.length, 3, '又讀到一次就更新讀取時間')
})

test('#6353 存的時候帶的是這次讀到的那一份的時間；存不進去只記原因、不記帳號', async () => {
  const calls = [], said = []
  const api = { ledgerSave: async (...a) => { calls.push(a); return calls.length === 1 ? { ok: true } : { error: 'signed_out' } } }
  const ledger = createAccountsLedger({ api, log: (...a) => said.push(a.join(' ')) })
  assert.equal(await ledger.save(ROSTER, { devices: [] }), true)
  assert.equal(calls[0][0], ROSTER.now)
  assert.deepEqual(Object.keys(calls[0][1]), ['claude|a@x.tw'])
  assert.equal(await ledger.save(ROSTER), false)
  assert.ok(said.length === 1 && said[0].includes('signed_out') && !said[0].includes('@'), said[0])
})

test('#6353 只有名單頁一處把帳號列表交給額度帳本，手機與網頁不接', () => {
  const page = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
  assert.match(page, /const accountsLedger = caps\.hostAgents && caps\.accountRoster \? createAccountsLedger\(/)
  assert.match(page, /if \(accountsLedger\) keepAccountsLedger\(\{ watch, computed, state: accounts\.state, ledger: accountsLedger, devices: \(\) => deviceTree\.value,/)
})

test('#6353 額度帳本只有一處寫、一處讀：別的程式碼不直接碰那個檔，也不繞過出口叫指令', () => {
  const files = (dir, ext) => fs.readdirSync(new URL(dir, import.meta.url), { recursive: true }).filter(f => ext.test(f)).map(f => [f.replaceAll('\\', '/'), fs.readFileSync(new URL(`${dir}/${f}`, import.meta.url), 'utf8')])
  const rust = files('../../src-tauri/src', /\.rs$/).filter(([f, s]) => !/tests?\.rs$|\/tests\//.test(f) && /"accounts\.(json|lock)/.test(s)).map(([f]) => f)
  assert.deepEqual(rust, ['mailroom/ledger_accounts.rs'])
  const ui = files('../../ui/lib', /\.mjs$/).concat(files('../../ui/pages', /\.m?js$/), files('../../ui/parts', /\.mjs$/))
  assert.deepEqual(ui.filter(([, s]) => /\.ledger(Save|Read)\(/.test(s)).map(([f]) => f), ['account/accounts-ledger.mjs'])
  assert.deepEqual(ui.filter(([, s]) => /accounts_ledger_/.test(s)).map(([f]) => f).sort(), ['core/tauri.mjs', 'web/web-commands.mjs'])
})
