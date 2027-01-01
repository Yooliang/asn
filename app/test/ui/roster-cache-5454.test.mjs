import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ROSTER_CACHE_KEY, clearRosterCache, loadRosterCache, saveRosterCache } from '../../ui/lib/account/roster-cache.mjs'
import { createAccountsUi } from '../../ui/lib/account/claude-accounts.mjs'
import { rosterView, rosterOk, claudeLoginLostEither } from '../../ui/lib/account/account-roster.mjs'
import { LOCAL_KEYS } from '../../ui/lib/settings/local-prefs.mjs'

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

test('#5454 登入、登出：快取清掉（換人不會看到上一個人的帳號列表）；五個呼叫處都接了', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  const panel = read('lib/account/login-panel.mjs'), page = read('pages/login/login.js'), web = read('pages/list/web-other-mount.mjs')
  assert.match(panel, /clearRosterCache\(\); await authApi\.login\(key\)/)
  assert.match(panel, /clearRosterCache\(\)\n\s*await authApi\.logout\(close === true\)/)
  assert.match(page, /clearRosterCache\(\); await authApi\.login\(key\)/)
  assert.match(page, /clearRosterCache\(\); await authApi\.logout\(false\)/)
  assert.match(web, /clearCache = clearRosterCache,[\s\S]*clearCache\(\); await auth\.logout\(false\)/)
  const callers = ['lib/account/login-panel.mjs', 'pages/login/login.js', 'pages/list/web-other-mount.mjs'].flatMap(f => read(f).match(/\bauth(?:Api)?\.(login|logout)\(/g) ?? [])
  assert.equal(callers.length, 5, '登入登出的呼叫處多了就要一起接上清除')
})

test('#5454 接線：開設備與帳號時不再因為有快取就不讀後台', () => {
  const src = fs.readFileSync(new URL('../../ui/pages/list/use-devices-voice.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /if \(!accounts\.state\.roster\) void accounts\.refreshRoster\(\)/)
  assert.match(src, /void shellApi\.showMain\(\)\.catch\(\(\) => \{\}\)\n\s*void accounts\.refreshRoster\(\)/)
})

test('#5454 快取的列表標「還沒更新過」：向後台讀成功才算；讀不到、舊快取都不算（通知頁不拿它判登入已恢復）', async () => {
  const st = mem(); saveRosterCache(ROSTER, st)
  await withStorage(st, async () => {
    const down = mkUi(async cmd => { if (cmd === 'acct_roster') throw new Error('offline'); return null })
    assert.equal(down.state.rosterLive, false, '剛從快取載入')
    await down.refreshRoster()
    assert.equal(down.state.rosterLive, false, '後台讀不到，仍是快取')
    const up = mkUi(async cmd => (cmd === 'acct_roster' ? ROSTER : null))
    await up.refreshRoster()
    assert.equal(up.state.rosterLive, true)
    const noCache = mkUi(async cmd => (cmd === 'acct_roster' ? { error: 'forbidden' } : null))
    await noCache.refreshRoster()
    assert.equal(noCache.state.rosterLive, false, '後台回錯不算')
  })
})

test('#5454 通知頁只拿這次向後台讀到的列表判登入失效與額度：快取說正常也不能判成已恢復', () => {
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.js', import.meta.url), 'utf8')
  assert.match(list, /roster: computed\(\(\) => \(accounts\.state\.rosterLive \? accounts\.state\.roster : null\)\)/)
  const cached = { now: iso(NOW), accounts: [{ ...ROSTER.accounts[0], nodes: [{ node: NODE, current: true, reported_at: iso(NOW - H), login_failed: false }] }] }
  assert.equal(claudeLoginLostEither([], cached, NODE), false, '列表是新讀的：正常就是已恢復')
  assert.equal(claudeLoginLostEither([], null, NODE), undefined, '還沒更新過的快取當沒有列表：不知道，不說已恢復')
})

test('#5454 冒煙：每個情境開頁前都清掉帳號列表快取，「後台讀不到列表」的情境不會被前一個情境留下的快取蓋掉', () => {
  const src = fs.readFileSync(new URL('../smoke/smoke-inject.mjs', import.meta.url), 'utf8')
  assert.match(src, /try \{ localStorage\.removeItem\('asnRosterCache'\) \} catch \(e\) \{\}/)
  assert.ok(ROSTER_CACHE_KEY === 'asnRosterCache')
})
