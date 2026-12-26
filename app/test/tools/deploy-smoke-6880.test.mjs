import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MANUAL_ROWS, runSmoke, SMOKE_GROUP_PREFIX } from '../../../release/deploy_smoke.mjs'
import { loginFromJson, main, parseArgs, webCall, WEBAPP_ORIGIN, withWebappOrigin } from '../../../release/deploy_smoke_run.mjs'
import { SITE_ORIGIN } from '../../../shared/backend-config.mjs'
import { WEBAPP_BASES } from '../../../site_webapp/deploy.mjs'

const SECRET_CODE = 'Zq9-secretInviteCode-777'
const SECRET_TOKEN = 'eyJ.fake-access-token.sig'
const BODY_TEXT = '這是信件內文不該出現'

function fakeRelay(over = {}) {
  const calls = []
  let invites = 0
  let loggedOut = false
  const ok = body => ({ ok: true, status: 200, code: '', body })
  const no = (status, code) => ({ ok: false, status, code, body: null })
  const base = {
    whoami: () => (loggedOut ? no(401, 'unauthorized') : ok({ perm_max: 'view', line_invite: true, note: BODY_TEXT })),
    group_create: b => (typeof b?.name === 'string' && b.name.startsWith(SMOKE_GROUP_PREFIX) ? ok({ room_id: 'g-room-1' }) : no(400, 'bad_request')),
    group_rename: () => ok({ ok: true }),
    room_create: () => no(403, 'web_forbidden'),
    room_add: () => no(403, 'web_forbidden'),
    group_upgrade: () => no(403, 'web_forbidden'),
    group_invite_create: b => {
      if (b.perm === 'do') return no(403, 'perm_over_max')
      if (b.ask_cards === 100) return no(409, 'cards_over_max')
      if (b.ask_cards === -1) return no(400, 'bad_request')
      invites++
      return ok({ id: `inv-${invites}`, code: SECRET_CODE, link: `https://myasn.app/join/${SECRET_CODE}`, line_link: `https://liff.line.me/x/${SECRET_CODE}` })
    },
    group_invite_preview: b => (b.code === SECRET_CODE ? ok({ name: 'x' }) : no(404, 'not_found')),
    group_card_empty_list: () => ok({ defaults: { ask: 10, exec: 3 }, people: [] }),
    group_invite_revoke: () => ok({ ok: true }),
    group_leave: () => ok({ ok: true }),
    web_sessions_list: () => ok({ sessions: [{ node: 'w1', current: true }, { node: 'w2', current: false }] }),
    web_logout: () => { loggedOut = true; return ok({ ok: true }) },
  }
  const handlers = { ...base, ...over }
  const call = async (action, body) => {
    calls.push({ action, body })
    const h = handlers[action]
    if (!h) return no(500, 'unknown')
    return h(body)
  }
  return { call, calls }
}

const collect = () => { const lines = []; return { lines, log: l => lines.push(String(l)) } }
const rowLine = (lines, row, title) => lines.find(l => l.startsWith(`#${row} `) && l.includes(title))

test('#6880 全部正常時每行自動檢查都過，收尾撤銷全部邀請、離開群組', async () => {
  const f = fakeRelay(), o = collect()
  const out = await runSmoke({ call: f.call, log: o.log, stamp: 'T1' })
  assert.equal(out.results.length, 8)
  assert.deepEqual(out.results.filter(r => !r.pass), [])
  const created = f.calls.filter(c => c.action === 'group_invite_create').length
  const revoked = f.calls.filter(c => c.action === 'group_invite_revoke').map(c => c.body.id)
  assert.equal(revoked.length, 1, '只有成功建出來的那一張要撤')
  assert.ok(created >= 3)
  assert.deepEqual(f.calls.filter(c => c.action === 'group_leave').map(c => c.body.room), ['g-room-1'])
  const leaveAt = f.calls.findIndex(c => c.action === 'group_leave'), logoutAt = f.calls.findIndex(c => c.action === 'web_logout')
  assert.ok(leaveAt < logoutAt, '收尾要在登出之前做，不然登出後收不了')
  for (const m of MANUAL_ROWS) assert.ok(o.lines.some(l => l.startsWith(`#${m.row} 手動`)), `#${m.row} 要列成手動`)
})

test('#6880 輸出不帶邀請碼、連結、信件內文', async () => {
  const f = fakeRelay(), o = collect()
  await runSmoke({ call: f.call, log: o.log, stamp: 'T2' })
  const all = o.lines.join('\n')
  for (const secret of [SECRET_CODE, 'myasn.app/join', 'liff.line.me', BODY_TEXT, 'inv-1', 'g-room-1']) assert.ok(!all.includes(secret), `輸出不該有：${secret}`)
})

test('#6880 中途出錯（丟例外）也一定收尾', async () => {
  const f = fakeRelay({ group_invite_preview: () => { throw new Error('boom') } }), o = collect()
  const out = await runSmoke({ call: f.call, log: o.log, stamp: 'T3' })
  assert.equal(out.results.find(r => r.title.includes('預覽')).pass, false)
  assert.ok(f.calls.some(c => c.action === 'group_invite_revoke'))
  assert.ok(f.calls.some(c => c.action === 'group_leave'))
})

test('#6880 收尾本身丟例外，剩下的照樣收，結果寫沒收乾淨', async () => {
  const f = fakeRelay({ group_invite_revoke: () => { throw new Error('net') } }), o = collect()
  const out = await runSmoke({ call: f.call, log: o.log, stamp: 'T4', logout: false })
  assert.equal(out.cleanup.find(c => c.what === '撤銷邀請').ok, false)
  assert.equal(out.cleanup.find(c => c.what === '離開測試群組').ok, true)
})

test('#6880 --dry-run 只印計畫，一次都不打後台', async () => {
  let n = 0
  const o = collect()
  const out = await runSmoke({ call: async () => { n++; return { ok: true } }, log: o.log, stamp: 'T5', dryRun: true })
  assert.equal(n, 0)
  assert.equal(out.dryRun, true)
  assert.ok(o.lines.some(l => l.includes('會自動查的')))
  const lines = []
  assert.equal(await main({ argv: ['--dry-run'], log: l => lines.push(l), fetchFn: () => { throw new Error('不該連線') }, readFile: () => { throw new Error('不該讀檔') } }), 0)
})

test('#6880 #4392 whoami：#6914 版沒有 perm_max 也算過；perm_max 不是字串、line_invite 缺，都沒過', async () => {
  const first = async body => {
    const f = fakeRelay({ whoami: () => ({ ok: true, status: 200, code: '', body }) })
    return (await runSmoke({ call: f.call, log: () => {}, stamp: 'T0', logout: false })).results[0]
  }
  const old = await first({ perm_max: 'view', line_invite: true }), now = await first({ line_invite: true })
  assert.deepEqual([old.pass, now.pass], [true, true])
  assert.match(old.basis, /#4392 版/)
  assert.match(now.basis, /#6914 版/)
  for (const body of [{ perm_max: null, line_invite: true }, { perm_max: 'view' }, {}]) assert.equal((await first(body)).pass, false, JSON.stringify(body))
})

test('#6880 送出的來源是網頁版的網域，不是官網', () => {
  assert.ok(WEBAPP_BASES.includes(WEBAPP_ORIGIN))
  assert.notEqual(WEBAPP_ORIGIN, SITE_ORIGIN)
})

test('#6880 #4392 權限：#6006 版建得起來也算過，並把那張邀請撤掉', async () => {
  const f = fakeRelay({ group_invite_create: b => (b.ask_cards === 100 ? { ok: false, status: 409, code: 'cards_over_max' } : b.ask_cards === -1 ? { ok: false, status: 400, code: 'bad_request' } : { ok: true, status: 200, code: '', body: { id: b.perm ? 'inv-perm' : 'inv-a', code: SECRET_CODE, link: `x/${SECRET_CODE}`, line_link: `y/${SECRET_CODE}` } }) }), o = collect()
  const out = await runSmoke({ call: f.call, log: o.log, stamp: 'T6', logout: false })
  const perm = out.results.find(r => r.title.includes('高於只看'))
  assert.equal(perm.pass, true)
  assert.match(perm.basis, /#6006/)
  assert.ok(f.calls.some(c => c.action === 'group_invite_revoke' && c.body.id === 'inv-perm'))
})

test('#6880 #4392 權限：被拒但代碼不是預期的那幾種就沒過', async () => {
  const f = fakeRelay({ group_invite_create: b => (b.perm === 'do' ? { ok: false, status: 500, code: 'internal' } : fakeRelay().call('group_invite_create', b)) }), o = collect()
  const out = await runSmoke({ call: f.call, log: o.log, stamp: 'T7', logout: false })
  assert.equal(out.results.find(r => r.title.includes('高於只看')).pass, false)
})

test('#6880 #4390 網頁不該能做的動作沒被擋就沒過', async () => {
  const f = fakeRelay({ room_add: () => ({ ok: true, status: 200, code: '', body: {} }) }), o = collect()
  const out = await runSmoke({ call: f.call, log: o.log, stamp: 'T8', logout: false })
  assert.equal(out.results.find(r => r.title.includes('被擋')).pass, false)
})

test('#6880 #5911 LINE 連結的碼不一樣、或 LINE 關著卻有 LINE 連結，都沒過', async () => {
  const mismatch = fakeRelay({ group_invite_create: b => (b.perm || b.ask_cards !== undefined ? { ok: false, status: 400, code: 'bad_request' } : { ok: true, status: 200, code: '', body: { id: 'i', code: SECRET_CODE, link: `x/${SECRET_CODE}`, line_link: 'y/other' } }) })
  const a = await runSmoke({ call: mismatch.call, log: () => {}, stamp: 'T9', logout: false })
  assert.equal(a.results.find(r => r.row === 5911).pass, false)
  const lineOff = fakeRelay({ whoami: () => ({ ok: true, status: 200, code: '', body: { perm_max: 'view', line_invite: false } }) })
  const b = await runSmoke({ call: lineOff.call, log: () => {}, stamp: 'T9', logout: false })
  assert.equal(b.results.find(r => r.row === 5911).pass, false)
})

test('#6880 #5896 預設張數讀不到或上限沒擋就沒過', async () => {
  const f = fakeRelay({ group_card_empty_list: () => ({ ok: true, status: 200, code: '', body: { defaults: { ask: 10 } } }) })
  const a = await runSmoke({ call: f.call, log: () => {}, stamp: 'TA', logout: false })
  assert.equal(a.results.find(r => r.row === 5896).pass, false)
  const g = fakeRelay({ group_invite_create: b => (b.ask_cards === 100 ? { ok: true, status: 200, code: '', body: { id: 'leak', code: 'c', link: 'c' } } : fakeRelay().call('group_invite_create', b)) })
  const b = await runSmoke({ call: g.call, log: () => {}, stamp: 'TA', logout: false })
  assert.equal(b.results.find(r => r.row === 5896).pass, false)
  assert.ok(g.calls.some(c => c.action === 'group_invite_revoke' && c.body.id === 'leak'), '不該建起來的那張也要撤')
})

test('#6880 #4376 登出後還打得通就沒過；清單沒有這一筆也沒過', async () => {
  const f = fakeRelay({ web_logout: () => ({ ok: true, status: 200, code: '', body: {} }) })
  const a = await runSmoke({ call: f.call, log: () => {}, stamp: 'TB' })
  assert.equal(a.results.find(r => r.row === 4376).pass, false)
  const g = fakeRelay({ web_sessions_list: () => ({ ok: true, status: 200, code: '', body: { sessions: [{ node: 'x', current: false }] } }) })
  const b = await runSmoke({ call: g.call, log: () => {}, stamp: 'TB' })
  assert.equal(b.results.find(r => r.row === 4376).pass, false)
})

test('#6880 --keep-login 不打登出', async () => {
  const f = fakeRelay()
  await runSmoke({ call: f.call, log: () => {}, stamp: 'TC', logout: false })
  assert.ok(!f.calls.some(c => c.action === 'web_logout'))
})

test('#6880 執行檔：參數、登入檔、錯誤對照、帶上網站來源', async () => {
  assert.equal(parseArgs([]).bad, '--login-file')
  assert.equal(parseArgs(['--login-file', 'a', '--keep-login']).keepLogin, true)
  assert.equal(parseArgs(['--what']).bad, '--what')
  const device = 'A'.repeat(32)
  assert.deepEqual(loginFromJson(JSON.stringify({ asnBrowserCredential: JSON.stringify({ access: SECRET_TOKEN }), asnWebDevice: device })), { access: SECRET_TOKEN, device })
  assert.match(loginFromJson('{').error, /JSON/)
  assert.match(loginFromJson(JSON.stringify({ asnBrowserCredential: '{}', asnWebDevice: device })).error, /access/)
  assert.match(loginFromJson(JSON.stringify({ asnBrowserCredential: { access: 'a' }, asnWebDevice: 'short' })).error, /asnWebDevice/)
  const mapped = webCall({ call: async a => { throw a === 'x' ? Object.assign(new Error(''), { code: 'auth:signed_out' }) : a === 'y' ? Object.assign(new Error(''), { code: 'web:forbidden' }) : Object.assign(new Error(''), { status: 409, backendCode: 'cards_over_max' }) } })
  assert.deepEqual(await mapped('x'), { ok: false, status: 401, code: 'unauthorized', body: null })
  assert.deepEqual(await mapped('y'), { ok: false, status: 403, code: 'web_forbidden', body: null })
  assert.deepEqual(await mapped('z'), { ok: false, status: 409, code: 'cards_over_max', body: null })
  let seen = null
  await withWebappOrigin(async (u, init) => { seen = init })('u', { headers: { a: '1' } })
  assert.deepEqual(seen.headers, { a: '1', origin: WEBAPP_ORIGIN })
})

test('#6880 執行檔整段走一次：用登入檔的憑證、帶網站來源，輸出不含憑證', async () => {
  const device = 'B'.repeat(32)
  const login = JSON.stringify({ asnBrowserCredential: JSON.stringify({ access: SECRET_TOKEN }), asnWebDevice: device })
  const f = fakeRelay()
  const seen = []
  const fetchFn = async (url, init) => {
    const action = new URL(url).searchParams.get('action')
    seen.push({ action, headers: init.headers })
    const r = await f.call(action, init.body ? JSON.parse(init.body) : undefined)
    return new Response(r.ok ? JSON.stringify(r.body) : JSON.stringify({ error: r.code }), { status: r.ok ? 200 : r.status })
  }
  const lines = []
  const rc = await main({ argv: ['--login-file', 'f.json'], readFile: () => login, fetchFn, log: l => lines.push(String(l)), now: () => new Date('2026-12-24T07:00:00Z') })
  assert.equal(rc, 0, lines.join('\n'))
  assert.ok(seen.length > 10)
  assert.ok(seen.every(s => s.headers['x-asn-user'] === `Bearer ${SECRET_TOKEN}` && s.headers['x-asn-web'] === device && s.headers.origin === WEBAPP_ORIGIN))
  const all = lines.join('\n')
  assert.ok(!all.includes(SECRET_TOKEN) && !all.includes(SECRET_CODE) && !all.includes(device))
})

test('#6880 執行檔：有一項沒過、或收尾沒收乾淨，結束碼是 1', async () => {
  const login = JSON.stringify({ asnBrowserCredential: JSON.stringify({ access: SECRET_TOKEN }), asnWebDevice: 'C'.repeat(32) })
  for (const over of [{ whoami: () => ({ ok: true, status: 200, code: '', body: { perm_max: 1, line_invite: true } }) }, { group_leave: () => ({ ok: false, status: 500, code: 'internal' }) }]) {
    const f = fakeRelay(over), lines = []
    const fetchFn = async (url, init) => {
      const r = await f.call(new URL(url).searchParams.get('action'), init.body ? JSON.parse(init.body) : undefined)
      return new Response(JSON.stringify(r.ok ? r.body : { error: r.code }), { status: r.ok ? 200 : r.status })
    }
    assert.equal(await main({ argv: ['--login-file', 'f.json', '--keep-login'], readFile: () => login, fetchFn, log: l => lines.push(String(l)) }), 1)
    assert.ok(lines.some(l => l.includes('有 1 項沒過或沒收乾淨')), lines.join('\n'))
  }
})

test('#6880 整個流程被打斷（寫輸出就出錯）時也一定收尾', async () => {
  const f = fakeRelay()
  let n = 0
  const log = () => { if (++n === 2) throw new Error('stdout closed') }
  await assert.rejects(runSmoke({ call: f.call, log, stamp: 'TD' }))
  assert.ok(f.calls.some(c => c.action === 'group_leave'), '建了群組就要離開')
})
