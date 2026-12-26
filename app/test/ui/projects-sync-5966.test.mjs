import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY_PROJECTS, MAX_PROJECT_CHATS, addProject, mergeProjects, moveToProject, normalizeProjects, projectName, projectOf, removeProject, renameProject } from '../../ui/lib/roster/projects.mjs'
import { PROJECTS_TOO_BIG_TEXT, canonProjects, createProjectsSync } from '../../ui/lib/roster/projects-sync.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { fid } from '../fake-relay.mjs'

const k = name => fid('K', name)
const flush = () => new Promise(r => setImmediate(r))

function server() {
  const srv = { cur: null, owner: 'account-a', clock: 100, log: [], full: 0, tooLarge: false, broken: false }
  srv.api = {
    async get(have) {
      if (srv.broken) throw new Error('unknown_action')
      if (srv.cur && have === srv.cur.at) { srv.log.push('same'); return { projects: null, owner: srv.owner, same: true } }
      srv.log.push('get'); srv.full++
      return { projects: srv.cur, owner: srv.owner, same: false }
    },
    async set(body) {
      srv.log.push('set')
      const no = { stale: false, rate_limited: false, too_large: false }
      if (srv.tooLarge) return { projects: null, ...no, too_large: true }
      if (srv.cur && canonProjects(srv.cur) === canonProjects(body)) return { projects: srv.cur, ...no }
      if (srv.cur && body.rev !== srv.cur.rev + 1) return { projects: srv.cur, ...no, stale: true }
      srv.cur = { ...body, at: ++srv.clock }
      return { projects: srv.cur, ...no }
    },
  }
  return srv
}

function machine(srv, { signed = true, state = EMPTY_PROJECTS, owner = '' } = {}) {
  const m = { state: normalizeProjects(state), owner, texts: [], errs: [], timers: [] }
  m.sync = createProjectsSync({
    getProjects: () => m.state, setProjects: s => { m.state = s }, getOwner: () => m.owner, setOwner: id => { m.owner = id }, api: srv.api, canSync: async () => signed,
    onText: t => m.texts.push(t), onError: e => m.errs.push(e.message),
    schedule: (fn, ms) => { const h = { fn, ms }; m.timers.push(h); return h }, clear: h => { m.timers = m.timers.filter(x => x !== h) }, wait: async () => {},
  })
  m.run = async () => { await m.sync.run(); await flush() }
  m.change = r => { assert.equal(r.ok, true, r.text); m.state = r.state; m.sync.noteLocal(); return r }
  return m
}

test('甲台建專案、放對話，乙台看得到；兩台同時改不同對話，合起來都留著', async () => {
  const srv = server(), a = machine(srv), b = machine(srv)
  const { id } = a.change(addProject(a.state, '官網', { at: 10 }))
  a.change(moveToProject(a.state, k('小明'), id, 20))
  await a.run(); await b.run()
  assert.equal(projectName(b.state, id), '官網'); assert.equal(projectOf(b.state, k('小明')), id)
  a.change(moveToProject(a.state, k('小美'), id, 30))
  b.change(moveToProject(b.state, 'room:g1', id, 31))
  await a.run(); await b.run(); await a.run()
  for (const m of [a, b]) assert.deepEqual([k('小明'), k('小美'), 'room:g1'].map(c => projectOf(m.state, c)), [id, id, id])
  assert.equal(canonProjects(a.state), canonProjects(b.state))
})

test('一台刪掉專案，另一台還沒更新又改名，刪掉的不會回來，對話回到未分類', async () => {
  const srv = server(), a = machine(srv), b = machine(srv)
  const { id } = a.change(addProject(a.state, '舊案', { at: 10 }))
  a.change(moveToProject(a.state, k('小明'), id, 20))
  await a.run(); await b.run()
  a.change(removeProject(a.state, id, 40)); await a.run()
  b.change(renameProject(b.state, id, '舊案二', 50)); await b.run(); await a.run()
  for (const m of [a, b]) { assert.deepEqual(m.state.projects, []); assert.equal(projectOf(m.state, k('小明')), '') }
})

test('兩台離線各建同名專案，同步後是一個，兩邊的對話都在裡面', async () => {
  const srv = server(), a = machine(srv), b = machine(srv)
  const pa = a.change(addProject(a.state, 'ASN', { at: 10 })), pb = b.change(addProject(b.state, 'asn', { at: 12 }))
  a.change(moveToProject(a.state, k('小明'), pa.id, 20)); b.change(moveToProject(b.state, k('小美'), pb.id, 21))
  await a.run(); await b.run(); await a.run()
  for (const m of [a, b]) {
    assert.deepEqual(m.state.projects.map(p => p.id), [pa.id])
    assert.deepEqual([k('小明'), k('小美')].map(c => projectOf(m.state, c)), [pa.id, pa.id])
  }
})

test('沒登入完全不打後台；舊後台沒有這個動作時不出字、本機照常可用', async () => {
  const srv = server(), out = machine(srv, { signed: false })
  out.change(addProject(out.state, '本機', { at: 10 })); await out.run()
  assert.deepEqual(srv.log, []); assert.equal(out.state.projects.length, 1)
  srv.broken = true
  const old = machine(srv); old.change(addProject(old.state, '本機', { at: 10 })); await old.run()
  assert.equal(old.state.projects.length, 1); assert.deepEqual(old.texts, []); assert.deepEqual(old.errs, ['unknown_action'])
})

test('後台那份沒變時只問有沒有變，不整份重抓；本機改了用手上那份接著合併', async () => {
  const srv = server(), a = machine(srv), b = machine(srv)
  a.change(addProject(a.state, '官網', { at: 10 })); await a.run()
  await b.run(); assert.equal(srv.full, 2)
  srv.log.length = 0
  await b.run(); await b.run(); assert.deepEqual(srv.log, ['same', 'same'])
  b.change(addProject(b.state, '後台', { at: 20 })); await b.run()
  assert.deepEqual(srv.log, ['same', 'same', 'same', 'set']); assert.equal(srv.cur.projects.length, 2)
  await a.run(); assert.equal(a.state.projects.length, 2)
})

test('合起來超過三百則時說幾個沒留下，只說一次，兩台最後一樣', async () => {
  const srv = server()
  const base = addProject(EMPTY_PROJECTS, '大案', { at: 1 })
  const fill = (tag, from) => normalizeProjects({ ...base.state, members: Array.from({ length: 200 }, (_, i) => ({ chat: `room:${tag}${i}`, project: base.id, at: from + i })) })
  const a = machine(srv, { state: fill('a', 1000) }), b = machine(srv, { state: fill('b', 5000) })
  await a.run(); await b.run(); await a.run(); await a.run(); await b.run()
  assert.equal(a.state.members.length, MAX_PROJECT_CHATS); assert.equal(canonProjects(a.state), canonProjects(b.state))
  assert.equal(b.texts.length, 1); assert.match(b.texts[0], /100 個對話/)
  assert.equal(a.texts.length <= 1, true)
})

test('後台說太大：說一次請先刪專案，同一份不再一直送，改過才再送', async () => {
  const srv = server(), a = machine(srv)
  srv.tooLarge = true
  a.change(addProject(a.state, '官網', { at: 10 }))
  await a.run(); await a.run(); await a.run()
  assert.deepEqual(a.texts, [PROJECTS_TOO_BIG_TEXT]); assert.equal(srv.log.filter(x => x === 'set').length, 1)
  assert.equal(a.state.projects.length, 1)
  srv.tooLarge = false
  a.change(renameProject(a.state, a.state.projects[0].id, '官網二', 30)); await a.run()
  assert.equal(srv.cur.projects[0].name, '官網二')
})

test('專案跟著帳號走：這台換了帳號，看到的是那個帳號自己的專案；換回來照樣都在', async () => {
  const mine = server(), other = server()
  other.owner = 'account-b'
  const a = machine(mine)
  const { id } = a.change(addProject(a.state, '官網', { at: 10 }))
  a.change(moveToProject(a.state, k('小明'), id, 20)); await a.run()
  assert.equal(a.owner, 'account-a')
  const b = machine(other, { state: a.state, owner: a.owner })
  await b.run(); await b.run()
  assert.deepEqual([b.state.projects, b.state.members, b.owner], [[], [], 'account-b'])
  assert.equal(other.cur, null); assert.equal(other.log.includes('set'), false)
  b.change(addProject(b.state, '家裡', { at: 30 })); await b.run()
  assert.deepEqual(other.cur.projects.map(p => p.name), ['家裡'])
  const back = machine(mine, { state: b.state, owner: b.owner })
  await back.run()
  assert.deepEqual(back.state.projects.map(p => p.name), ['官網']); assert.deepEqual(mine.cur.projects.map(p => p.name), ['官網'])
})

test('畫面沒重開就換了帳號：時間剛好一樣也會重抓一份', async () => {
  const srv = server(), a = machine(srv)
  a.change(addProject(a.state, '官網', { at: 10 })); await a.run(); await a.run()
  const at = srv.cur.at
  srv.owner = 'account-b'; srv.cur = { ...normalizeProjects(addProject(EMPTY_PROJECTS, '家裡', { at: 5 }).state), rev: 1, at }
  await a.run()
  assert.deepEqual(a.state.projects.map(p => p.name), ['家裡']); assert.deepEqual(srv.cur.projects.map(p => p.name), ['家裡'])
})

test('還沒跟後台對過就先建的專案，第一次登入會帶上去', async () => {
  const srv = server(), a = machine(srv, { state: addProject(EMPTY_PROJECTS, '本機', { at: 10 }).state })
  await a.run()
  assert.deepEqual(srv.cur.projects.map(p => p.name), ['本機']); assert.equal(a.owner, 'account-a')
})

test('電腦與手機兩份指令清單都有登記專案的讀與寫', () => {
  assert.equal((srcModule('lib.rs').match(/account::projects::auth_projects_get, account::projects::auth_projects_set/g) ?? []).length, 2)
})

test('合併過的那份再正規化一次不會變，送到後台的內容不會每次不同', () => {
  const a = addProject(EMPTY_PROJECTS, '甲', { at: 5 }), b = addProject(EMPTY_PROJECTS, '乙', { at: 6 })
  const { state } = mergeProjects(a.state, b.state)
  assert.equal(canonProjects(state), canonProjects(normalizeProjects(state)))
})
