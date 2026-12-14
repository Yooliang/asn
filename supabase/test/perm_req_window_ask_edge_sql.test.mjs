import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { skip, U1, PC, PH, PH_OLD, HASH, TRUST_FULL, LOGIN_FULL, boot, caps, launch, ready } from './_perm_ask_boot.mjs'
import { handlePermReqAction, parseCreate } from '../functions/_shared/perm_request.ts'
import { parseNodeCaps, parseAsnPresence } from '../functions/_shared/asn_presence.ts'

closeAtEnd()

const deps = (h, log = [], pushed = []) => ({
  rpc: async (fn, args) => {
    log.push({ fn, args })
    const keys = Object.keys(args)
    try {
      const rows = (await h.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])))).rows
      return { data: rows[0].r, error: null }
    } catch (e) {
      return { data: null, error: e }
    }
  },
  ring: async () => {},
  onCreated: id => pushed.push(id),
})
const body = (o = {}) => ({ window_name: '小甲', prompt_text: 'Accessing workspace: /x', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 2, label: 'No' }], hash: HASH, options_full: JSON.parse(TRUST_FULL), ...o })
const act = (d, node, action, params, user = null) => handlePermReqAction(d, { id: node }, action, params, user)
const rowOf = async (h, id) => (await h.query('select launch_id, ask_kind from relay.perm_requests where id = $1', [id])).rows[0]
const byKind = (a, b) => String(a[0]).localeCompare(String(b[0]))

test('剖析：開窗編號格式不合只丟那一欄、請求照收；種類不認得整則拒絕（丟掉會變成沒有閘門）', () => {
  const ok = parseCreate(body({ launch_id: '00000000-0000-4000-8000-000000000001', ask_kind: 'window' }))
  assert.equal(ok.launch_id, '00000000-0000-4000-8000-000000000001')
  assert.equal(ok.ask_kind, 'window')
  for (const bad of ['', 'abc', 7, null, {}, '00000000-0000-4000-8000-00000000000G', '00000000-0000-4000-8000-00000000000']) {
    const c = parseCreate(body({ launch_id: bad }))
    assert.ok(c, `照收：${JSON.stringify(bad)}`)
    assert.equal('launch_id' in c, false, `丟掉：${JSON.stringify(bad)}`)
  }
  for (const bad of ['Window', 'bogus', '', 1, true, {}, []]) assert.equal(parseCreate(body({ ask_kind: bad })), null, JSON.stringify(bad))
  assert.equal('ask_kind' in parseCreate(body({ ask_kind: null })), false)
  assert.equal('launch_id' in parseCreate(body()), false)
})

test('剖析：不帶新欄位的舊格式，送給資料庫的鍵和上一版完全一樣', { skip }, async () => {
  const h = await boot()
  const log = []
  const r = await act(deps(h, log), PC, 'perm_req_create', body({ options_full: undefined }))
  assert.equal(r.status, 200)
  assert.deepEqual(Object.keys(log[0].args).sort(), ['p_complete', 'p_full_len', 'p_hash', 'p_node', 'p_options', 'p_options_full', 'p_prompt_text', 'p_risk', 'p_window_name'])
})

test('實跑：建立、列出、決定、領取，開窗編號與種類一路帶到；閘門住的請求不發手機推播', { skip }, async () => {
  const h = await ready()
  const log = []
  const pushed = []
  const d = deps(h, log, pushed)
  const lid = await launch(h, PC)
  const made = await act(d, PC, 'perm_req_create', body({ launch_id: lid, ask_kind: 'window' }))
  assert.equal(made.status, 200, JSON.stringify(made))
  assert.deepEqual(Object.keys(made.body).sort(), ['expires_at', 'id'])
  assert.deepEqual(await rowOf(h, made.body.id), { launch_id: lid, ask_kind: 'window' })
  assert.deepEqual(pushed, [], '閘門住的請求不推播')
  const plain = await act(d, PC, 'perm_req_create', body({ window_name: '舊種類', hash: 'b'.repeat(64) }))
  assert.equal(plain.status, 200)
  assert.deepEqual(pushed, [plain.body.id], '舊種類照舊推播')
  const phone = await act(d, PH, 'perm_req_list', {}, U1)
  assert.deepEqual(phone.body.requests.map(r => [r.ask_kind, r.launch_id]).sort(byKind), [[null, null], ['window', lid]])
  const oldPhone = await act(d, PH_OLD, 'perm_req_list', {}, U1)
  assert.deepEqual(oldPhone.body.requests.map(r => r.ask_kind), [null], '沒有能力的設備不出空框')
  assert.equal((await act(d, PH_OLD, 'perm_req_decide', { id: made.body.id, choice_n: 1, hash: HASH }, U1)).status, 404)
  assert.equal((await act(d, PH, 'perm_req_decide', { id: made.body.id, choice_n: 1, hash: HASH }, U1)).status, 200)
  const taken = await act(d, PC, 'perm_req_take', {})
  assert.deepEqual(taken.body.requests.map(r => [r.ask_kind, r.launch_id, r.choice_n]), [['window', lid, 1]])
})

test('實跑：壞的開窗編號只丟掉，請求照建；沒帶能力回 409 不建；種類壞掉回 400 且不碰資料庫', { skip }, async () => {
  const h = await ready()
  const log = []
  const d = deps(h, log)
  const r = await act(d, PC, 'perm_req_create', body({ launch_id: 'nope', ask_kind: 'window' }))
  assert.equal(r.status, 200)
  assert.equal('p_launch_id' in log[0].args, false)
  assert.deepEqual(await rowOf(h, r.body.id), { launch_id: null, ask_kind: 'window' })
  const before = log.length
  assert.equal((await act(d, PC, 'perm_req_create', body({ window_name: '乙', ask_kind: 'bogus' }))).status, 400)
  assert.equal(log.length, before)
  const bare = await boot()
  const login = body({ ask_kind: 'login', options_full: JSON.parse(LOGIN_FULL), options: [{ n: 1, label: '登入' }] })
  const noServe = await act(deps(bare), PC, 'perm_req_create', login)
  assert.deepEqual([noServe.status, noServe.body.error], [409, 'unsupported'])
  await caps(bare, PC, { ask_serve: 1 })
  const noView = await act(deps(bare), PC, 'perm_req_create', login)
  assert.deepEqual([noView.status, noView.body.error], [409, 'no_viewer'])
})

test('能力：在線回報收 ask_serve、ask_show，其餘丟掉', () => {
  assert.deepEqual(parseNodeCaps({ ask_serve: 1, ask_show: 1, login_phone: 2, evil: 1 }), { login_phone: 2, ask_serve: 1, ask_show: 1 })
  assert.equal(parseNodeCaps({ ask_serve: 0 }), null)
  assert.equal(parseNodeCaps({ ask_show: 100 }), null)
  const p = parseAsnPresence({ window_name: 'w', version: '0.3.30', status: 'online', caps: { ask_serve: 1 } }, null)
  assert.deepEqual(p?.caps, { ask_serve: 1 })
})
