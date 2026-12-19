import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ROSTER_CACHE_KEY, clearRosterCache, loadRosterCache, saveRosterCache } from '../../ui/lib/account/roster-cache.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { rosterView, rosterOk } from '../../ui/lib/account/account-roster.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'
import { makeHost, setHost, host } from '../../ui/lib/core/host.mjs'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const H = 3600_000
const iso = ms => new Date(ms).toISOString()
const NODE = 'bbbbbbbb-0000-4000-8000-000000000002'
const ROSTER = {
  now: iso(NOW),
  accounts: [{
    vendor: 'claude', account: 'a@x.test', plan: 'max',
    windows: [{ name: 'five_hour', left_pct: 40, resets_at: null, read_at: iso(NOW - 20 * 60_000), read_node: NODE }, { name: 'weekly', left_pct: 72, resets_at: null, read_at: iso(NOW - 3 * H), read_node: NODE }],
    seen_at: iso(NOW - H), seen_node: NODE, nodes: [{ node: NODE, current: true, reported_at: iso(NOW - H) }],
  }],
}
const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, removeItem: k => { m.delete(k) }, m } }
const reactive = o => o
const withStorage = async (storage, fn) => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  try { return await fn() } finally { if (saved) Object.defineProperty(globalThis, 'localStorage', saved); else delete globalThis.localStorage }
}
const mkUi = invoke => createAccountsUi({ invoke, reactive, sleep: async () => {}, api: { roster: () => invoke('acct_roster'), list: async () => [], current: async () => null, grokList: async () => [], codexCurrent: async () => null, modReport: async () => null, loginFailed: async () => false, quotaState: async () => null } })

test('#5454 快取：鍵名在本機偏好允許清單裡；存了再讀得回同一份列表', () => {
  assert.ok(LOCAL_KEYS.includes(ROSTER_CACHE_KEY))
  const st = mem()
  assert.equal(saveRosterCache(ROSTER, st), true)
  assert.deepEqual(loadRosterCache(st), ROSTER)
  assert.deepEqual(JSON.parse(st.m.get('asnRosterCache')).accounts[0].windows.map(w => w.name), ['five_hour', 'weekly'])
})

test('#5454 快取：沒存過、壞掉、不是列表、帶 error 的一律當沒有；後台回錯的不寫進去；寫失敗不丟例外', () => {
  const st = mem()
  assert.equal(loadRosterCache(st), null)
  for (const bad of ['{壞掉', '[]', '"x"', '{"error":"forbidden","accounts":[]}', '{"accounts":"x"}', 'null']) { st.m.set('asnRosterCache', bad); assert.equal(loadRosterCache(st), null, bad) }
  for (const bad of [null, undefined, {}, { error: 'forbidden' }, { accounts: 5 }]) assert.equal(saveRosterCache(bad, st), false)
  const full = { getItem: () => null, setItem: () => { throw new Error('quota') }, removeItem: () => { throw new Error('x') } }
  assert.doesNotThrow(() => saveRosterCache(ROSTER, full))
  assert.doesNotThrow(() => clearRosterCache(full))
})

test('#5454 開帳號頁：後台還沒回來，畫面先用上次的列表；回來後換成新的並存起來', async () => {
  const st = mem(); saveRosterCache(ROSTER, st)
  await withStorage(st, async () => {
    let release
    const gate = new Promise(r => { release = r })
    const fresh = { ...ROSTER, accounts: [{ ...ROSTER.accounts[0], account: 'b@x.test' }] }
    const ui = mkUi(async cmd => { if (cmd === 'acct_roster') { await gate; return fresh } return null })
    assert.deepEqual(ui.state.roster, ROSTER, '一建好就有快取的列表')
    assert.equal(rosterView(ui.state.roster, { now: NOW }).vendors[0].accounts[0].account, 'a@x.test', '快取的列表畫得出帳號卡')
    const p = ui.refreshRoster()
    assert.deepEqual(ui.state.roster, ROSTER, '後台還沒回來，畫面不空')
    release(); await p
    assert.equal(ui.state.roster.accounts[0].account, 'b@x.test')
    assert.equal(loadRosterCache(st).accounts[0].account, 'b@x.test', '新的列表存起來了')
  })
})

test('#5454 後台讀不到：沿用快取、不把快取洗掉；從沒有過快取就維持沒有', async () => {
  const st = mem(); saveRosterCache(ROSTER, st)
  await withStorage(st, async () => {
    const ui = mkUi(async cmd => { if (cmd === 'acct_roster') throw new Error('offline'); return null })
    await ui.refreshRoster()
    assert.deepEqual(ui.state.roster, ROSTER)
    assert.deepEqual(loadRosterCache(st), ROSTER)
  })
  const empty = mem()
  await withStorage(empty, async () => {
    const ui = mkUi(async cmd => { if (cmd === 'acct_roster') return { error: 'forbidden' }; return null })
    await ui.refreshRoster()
    assert.equal(ui.state.roster, null)
    assert.equal(empty.m.has('asnRosterCache'), false)
  })
})

test('#5454 快取的列表照現有新鮮度規則標示：隔很久才打開，額度寫「N 小時前」或「N 天前」，不當成現在的數字', () => {
  const st = mem(); saveRosterCache(ROSTER, st)
  const cached = loadRosterCache(st)
  assert.ok(rosterOk(cached))
  const later = NOW + 3 * 24 * H
  const view = rosterView(cached, { now: later })
  const q = view.vendors[0].accounts[0].quota
  assert.equal(q.stale, true, '三天後打開，額度標成過期')
  assert.match(q.ageLabel, /天前/)
  assert.equal(rosterView(cached, { now: NOW }).vendors[0].accounts[0].quota.stale, false)
})

test('#5454 登入、登出：快取清掉（換人不會看到上一個人的帳號列表）', async () => {
  const st = mem(); saveRosterCache(ROSTER, st)
  await withStorage(st, async () => {
    const saved = host
    const calls = []
    setHost(makeHost({ core: { invoke: async cmd => { calls.push(cmd); return null } } }))
    try {
      const { authApi } = await import('../../ui/lib/core/tauri.mjs')
      await authApi.logout(false)
      assert.equal(st.m.has('asnRosterCache'), false, '登出清掉')
      saveRosterCache(ROSTER, st)
      await authApi.login('google')
      assert.equal(st.m.has('asnRosterCache'), false, '登入也清掉')
      assert.ok(calls.includes('auth_logout') && calls.includes('auth_login'))
    } finally { setHost(saved) }
  })
})

test('#5454 接線：開設備與帳號時不再因為有快取就不讀後台', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /if \(!accounts\.state\.roster\) void accounts\.refreshRoster\(\)/)
  assert.match(src, /void shellApi\.showMain\(\)\.catch\(\(\) => \{\}\)\n\s*void accounts\.refreshRoster\(\)/)
})
