import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_PROJECTS, MAX_PROJECTS, MAX_PROJECT_CHATS, NO_PROJECT, PROJECT_CHATS_FULL_TEXT, PROJECT_CHAT_BAD_TEXT, PROJECT_FULL_TEXT, PROJECT_GONE_TEXT,
  PROJECT_NAME_EMPTY_TEXT, PROJECT_NAME_LONG_TEXT, PROJECT_NAME_TAKEN_TEXT, addProject, chatProjects, followProject, isProjectChat, mergeProjects, moveProjectOrder,
  moveToProject, newProjectId, normalizeProjects, orderedProjects, projectChatCount, projectName, projectNameProblem, projectOf, projectOverText, removeProject, renameProject,
} from '../../ui/lib/roster/projects.mjs'

const chat = i => `n1/p_${String(i).padStart(20, '0')}`
const room = i => `room:r${i}`
const T = 1_800_000_000_000
const made = (state, name, id, at = T) => { const r = addProject(state, name, { id, at }); assert.equal(r.ok, true, r.text); return r.state }
const put = (state, c, id, at = T) => { const r = moveToProject(state, c, id, at); assert.equal(r.ok, true, r.text); return r.state }
const body = s => { const { rev, ...rest } = normalizeProjects(s); return rest }
const both = (a, b) => mergeProjects(a, b).state

test('新增、放進去、移到別的、移出：一則對話只屬於一個專案', () => {
  let s = made(EMPTY_PROJECTS, '  ASN  開發 ', 'aaaaaa')
  s = made(s, '客戶', 'bbbbbb', T + 1)
  assert.deepEqual(s.projects.map(p => p.name), ['ASN 開發', '客戶'])
  s = put(put(s, chat(1), 'aaaaaa'), room(1), 'aaaaaa')
  assert.equal(projectChatCount(s, 'aaaaaa'), 2)
  s = put(s, chat(1), 'bbbbbb', T + 5)
  assert.equal(projectOf(s, chat(1)), 'bbbbbb')
  assert.deepEqual([...chatProjects(s)], [[chat(1), 'bbbbbb'], [room(1), 'aaaaaa']])
  s = put(s, chat(1), NO_PROJECT, T + 6)
  assert.equal(projectOf(s, chat(1)), NO_PROJECT)
  assert.equal(s.members.some(m => m.chat === chat(1)), true)
})

test('通知和只有程序編號的視窗放不進專案；專案不在了也擋下', () => {
  const s = made(EMPTY_PROJECTS, 'A', 'aaaaaa')
  for (const c of ['notice:main', 'n1/proc:12', 'n1/小明', '', null]) {
    assert.equal(isProjectChat(c), false)
    const r = moveToProject(s, c, 'aaaaaa', T)
    assert.equal(r.ok, false)
    assert.equal(r.text, PROJECT_CHAT_BAD_TEXT)
  }
  assert.equal(moveToProject(s, chat(1), 'zzzzzz', T).text, PROJECT_GONE_TEXT)
  assert.equal(renameProject(s, 'zzzzzz', 'B', T).text, PROJECT_GONE_TEXT)
  assert.equal(removeProject(s, 'zzzzzz', T).text, PROJECT_GONE_TEXT)
})

test('名字：空白、超過 20 字、同名（不分大小寫、全形半形）各說各的原因', () => {
  const s = made(EMPTY_PROJECTS, 'Asn', 'aaaaaa')
  assert.equal(addProject(s, '   ', { at: T }).text, PROJECT_NAME_EMPTY_TEXT)
  assert.equal(addProject(s, '字'.repeat(21), { at: T }).text, PROJECT_NAME_LONG_TEXT)
  assert.equal(addProject(s, '字'.repeat(20), { at: T }).ok, true)
  assert.equal(addProject(s, '😀'.repeat(20), { at: T }).ok, true)
  assert.equal(addProject(s, ' aSN ', { at: T }).text, PROJECT_NAME_TAKEN_TEXT)
  assert.equal(addProject(s, 'ＡＳＮ', { at: T }).text, PROJECT_NAME_TAKEN_TEXT)
  assert.equal(projectNameProblem(s, 'ASN', 'aaaaaa'), '')
  assert.equal(projectName(renameProject(s, 'aaaaaa', 'ASN', T + 1).state, 'aaaaaa'), 'ASN')
})

test('專案滿 30 個、歸屬滿 300 筆就擋下並說明；已經在專案裡的還能換', () => {
  let s = EMPTY_PROJECTS
  for (let i = 0; i < MAX_PROJECTS; i++) s = made(s, `專案${i}`, `id${String(i).padStart(4, '0')}`, T + i)
  assert.equal(addProject(s, '再一個', { at: T }).text, PROJECT_FULL_TEXT)
  s = normalizeProjects({ ...s, members: Array.from({ length: MAX_PROJECT_CHATS }, (_, i) => ({ chat: chat(i), project: 'id0000', at: T + i })) })
  assert.equal(chatProjects(s).size, MAX_PROJECT_CHATS)
  assert.equal(moveToProject(s, chat(999), 'id0001', T + 9999).text, PROJECT_CHATS_FULL_TEXT)
  assert.equal(projectOf(put(s, chat(5), 'id0001', T + 9999), chat(5)), 'id0001')
})

test('改名後對話還在；刪除後全部回到未分類，別台還沒更新也不會帶回來', () => {
  let s = put(put(made(EMPTY_PROJECTS, '甲', 'aaaaaa'), chat(1), 'aaaaaa'), room(2), 'aaaaaa')
  s = renameProject(s, 'aaaaaa', '乙', T + 3).state
  assert.equal(projectName(s, 'aaaaaa'), '乙')
  assert.equal(projectChatCount(s, 'aaaaaa'), 2)
  const stale = put(s, chat(3), 'aaaaaa', T + 50)
  const gone = removeProject(s, 'aaaaaa', T + 10).state
  assert.equal(gone.projects.length, 0)
  assert.equal(chatProjects(gone).size, 0)
  for (const m of [both(gone, stale), both(stale, gone)]) {
    assert.equal(m.projects.length, 0)
    assert.equal(chatProjects(m).size, 0)
  }
})

test('兩台同時改不同對話：合併後都留著；改同一則照比較晚的', () => {
  const base = made(made(EMPTY_PROJECTS, '甲', 'aaaaaa'), '乙', 'bbbbbb', T + 1)
  const a = put(put(base, chat(1), 'aaaaaa', T + 10), chat(3), 'aaaaaa', T + 10)
  const b = put(put(base, chat(2), 'bbbbbb', T + 11), chat(3), 'bbbbbb', T + 20)
  const m = both(a, b)
  assert.deepEqual([1, 2, 3].map(i => projectOf(m, chat(i))), ['aaaaaa', 'bbbbbb', 'bbbbbb'])
  assert.deepEqual(body(m), body(both(b, a)))
})

test('兩台離線各建同名專案：合成一個，兩邊的對話都留著；之後改名或刪除，舊的那份回來也對得上', () => {
  const a = put(made(EMPTY_PROJECTS, 'ASN', 'aaaaaa', T), chat(1), 'aaaaaa', T + 1)
  const b = put(made(EMPTY_PROJECTS, 'asn', 'bbbbbb', T + 5), chat(2), 'bbbbbb', T + 6)
  const m = both(a, b)
  assert.deepEqual(m.projects.map(p => p.id), ['aaaaaa'])
  assert.equal(projectChatCount(m, 'aaaaaa'), 2)
  const renamed = renameProject(m, 'aaaaaa', '新名字', T + 100).state
  const back = both(renamed, put(b, chat(3), 'bbbbbb', T + 200))
  assert.deepEqual(back.projects.map(p => p.name), ['新名字'])
  assert.deepEqual([1, 2, 3].map(i => projectOf(back, chat(i))), ['aaaaaa', 'aaaaaa', 'aaaaaa'])
  const dropped = both(removeProject(m, 'aaaaaa', T + 100).state, b)
  assert.equal(dropped.projects.length, 0)
  assert.equal(chatProjects(dropped).size, 0)
})

test('合起來超過上限：專案留較早建的、歸屬留較新寫的，並說一次', () => {
  const many = (from, n, base) => ({ projects: Array.from({ length: n }, (_, i) => ({ id: `id${String(from + i).padStart(4, '0')}`, name: `p${from + i}`, born: base + i, at: base + i })), members: [], removed: [], rev: 1 })
  const r = mergeProjects(many(0, 20, T), many(100, 20, T + 1000))
  assert.equal(r.state.projects.length, MAX_PROJECTS)
  assert.equal(r.over.projects, 10)
  assert.equal(r.state.projects.at(-1).id, 'id0109')
  const full = off => ({ projects: [{ id: 'aaaaaa', name: 'A', born: T, at: T }], removed: [], rev: 1, members: Array.from({ length: 200 }, (_, i) => ({ chat: chat(off + i), project: 'aaaaaa', at: T + off + i })) })
  const q = mergeProjects(full(0), full(1000))
  assert.equal(q.over.chats, 100)
  assert.equal(projectOf(q.state, chat(0)), NO_PROJECT)
  assert.equal(projectOf(q.state, chat(1199)), 'aaaaaa')
  assert.match(projectOverText({ projects: 10, chats: 100 }), /10 個專案和100 個對話/)
  assert.equal(projectOverText({ projects: 0, chats: 0 }), '')
})

test('電腦時鐘比較慢也蓋得過自己剛看到的那筆', () => {
  const s = put(made(made(EMPTY_PROJECTS, '甲', 'aaaaaa', T + 500), '乙', 'bbbbbb', T + 500), chat(1), 'aaaaaa', T + 900)
  const slow = put(s, chat(1), 'bbbbbb', T - 100_000)
  assert.equal(projectOf(both(slow, s), chat(1)), 'bbbbbb')
  const gone = removeProject(s, 'aaaaaa', T - 100_000).state
  assert.equal(both(gone, s).projects.some(p => p.id === 'aaaaaa'), false)
})

test('換班接手：新視窗接續原專案；自己放過別的專案就不動', () => {
  const s = put(made(made(EMPTY_PROJECTS, '甲', 'aaaaaa'), '乙', 'bbbbbb'), chat(1), 'aaaaaa')
  assert.equal(projectOf(followProject(s, chat(1), chat(2), T + 1), chat(2)), 'aaaaaa')
  assert.equal(projectOf(followProject(put(s, chat(2), 'bbbbbb'), chat(1), chat(2), T + 1), chat(2)), 'bbbbbb')
  assert.equal(followProject(s, chat(8), chat(9), T + 1).members.length, 1)
})

test('先後每台自己排：沒排過的照建立先後接在後面', () => {
  const s = ['aaaaaa', 'bbbbbb', 'cccccc'].reduce((x, id, i) => made(x, `n${i}`, id, T + i), EMPTY_PROJECTS)
  assert.deepEqual(orderedProjects(s, ['cccccc']).map(p => p.id), ['cccccc', 'aaaaaa', 'bbbbbb'])
  assert.deepEqual(moveProjectOrder(s, [], 'cccccc', -1), ['aaaaaa', 'cccccc', 'bbbbbb'])
  assert.deepEqual(moveProjectOrder(s, [], 'aaaaaa', -1), ['aaaaaa', 'bbbbbb', 'cccccc'])
})

test('壞資料讀回來不會壞', () => {
  for (const raw of [null, 'x', [], { projects: 'x', removed: [1], members: [{ chat: 'bad', project: 'aaaaaa', at: T }] }]) assert.deepEqual(normalizeProjects(raw), { projects: [], removed: [], members: [], rev: 0 })
  assert.deepEqual(normalizeProjects({ members: [{ chat: chat(1), project: 'nosuch1', at: T }] }).members, [{ chat: chat(1), project: '', at: T }])
  const loop = normalizeProjects({ removed: [{ id: 'aaaaaa', at: T, into: 'bbbbbb' }, { id: 'bbbbbb', at: T, into: 'aaaaaa' }], members: [{ chat: chat(1), project: 'aaaaaa', at: T }] })
  assert.equal(projectOf(loop, chat(1)), '')
  assert.match(newProjectId(), /^[a-z0-9]{10}$/)
})

test('三台亂改、亂合併：合併不看先後，全部合過之後三台內容一樣', () => {
  let seed = 7
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  for (let round = 0; round < 60; round++) {
    let at = T
    const devs = [EMPTY_PROJECTS, EMPTY_PROJECTS, EMPTY_PROJECTS].map(normalizeProjects)
    for (let step = 0; step < 30; step++) {
      const d = rnd(3), s = devs[d], ids = s.projects.map(p => p.id), pick = ids[rnd(Math.max(1, ids.length))]
      at += rnd(3)
      const act = rnd(6)
      if (act === 0) devs[d] = addProject(s, `專案${rnd(4)}`, { at, id: `id${String(round * 100 + step).padStart(5, '0')}` }).state
      else if (act === 1 && pick) devs[d] = renameProject(s, pick, `專案${rnd(4)}`, at).state
      else if (act === 2 && pick && rnd(3) === 0) devs[d] = removeProject(s, pick, at).state
      else if (act === 5) { const o = rnd(3); const m = both(s, devs[o]); assert.deepEqual(body(m), body(both(devs[o], s))); devs[d] = m } else devs[d] = moveToProject(s, chat(rnd(6)), pick && rnd(4) ? pick : NO_PROJECT, at).state
      assert.deepEqual(body(both(devs[d], devs[d])), body(devs[d]))
    }
    const all = both(both(devs[0], devs[1]), devs[2])
    const settled = devs.map(x => both(both(x, all), all))
    for (const x of settled) assert.deepEqual(body(x), body(settled[0]))
    assert.equal(new Set(settled[0].projects.map(p => p.name)).size, settled[0].projects.length)
  }
})
