import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { createNameKeeper, createRowKeeper } from '../../ui/lib/roster/keep-rows.mjs'

const src = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const row = (id, over = {}) => ({ id, nick: id, status: 'idle', unread: 0, tasks: [{ id: 't1' }], ...over })

test('#7939 名單更新：沒變的沿用原本那一份，變了的換新的', () => {
  const keep = createRowKeeper()
  const first = keep([row('a'), row('b'), row('c')])
  const second = keep([row('a'), row('b', { status: 'busy' }), row('c')])
  assert.equal(second[0], first[0])
  assert.notEqual(second[1], first[1])
  assert.equal(second[1].status, 'busy')
  assert.equal(second[2], first[2])
  const back = keep([row('a'), row('b'), row('c')])
  assert.equal(back[1].status, 'idle')
})

test('#7939 裡面那一層就地改掉也算變了；離開再回來拿到的是新的內容', () => {
  const keep = createRowKeeper()
  const tasks = [{ id: 't1' }]
  const [was] = keep([row('a', { tasks })])
  tasks.push({ id: 't2' })
  const [now] = keep([row('a', { tasks })])
  assert.notEqual(now, was)
  keep([])
  const again = row('a', { tasks })
  assert.equal(keep([again])[0], again)
})

test('#7939 只帶名字：名字、順序、人數有變才換一份', () => {
  const names = createNameKeeper()
  const first = names([row('a'), row('b')])
  assert.deepEqual(first, ['a', 'b'])
  assert.equal(names([row('a', { status: 'busy' }), row('b', { unread: 3 })]), first)
  assert.deepEqual(names([row('a', { nick: '小明' }), row('b')]), ['小明', 'b'])
  assert.deepEqual(names([row('b'), row('a')]), ['b', 'a'])
  assert.deepEqual(names([row('b')]), ['b'])
})

test('#7939 十個分頁開著，名單更新只重畫有變的那一位', async () => {
  const pageLine = src('pages/list/list.html').split('\n').find(l => l.includes('<chat-pane v-for="t in mergedTabs"'))
  const pass = name => pageLine.match(new RegExp(` :${name}="([^"]+)"`))[1]
  const drawn = []
  const Pane = { props: { friend: Object, hintNames: Array }, setup: () => ({ note: f => { drawn.push(f.id); return `${f.nick} ${f.status}` } }), template: '<p>{{ note(friend) }}</p>' }
  const keep = createRowKeeper(), names = createNameKeeper()
  const roster = (over = {}) => Array.from({ length: 10 }, (_, i) => row(`p${i}`, over[i]))
  let friends = null
  const Host = {
    components: { ChatPane: Pane },
    setup() {
      friends = globalThis.Vue.ref(keep(roster()))
      return { mergedTabs: friends, paneNames: () => names(friends.value) }
    },
    template: `<div><chat-pane v-for="t in mergedTabs" :key="t.id" :friend="${pass('friend')}" :hint-names="${pass('hint-names')}"></chat-pane></div>`,
  }
  const m = mountComponent(Host)
  try {
    drawn.length = 0
    friends.value = keep(roster())
    await m.nextTick()
    assert.deepEqual(drawn, [])
    friends.value = keep(roster({ 3: { status: 'busy' } }))
    await m.nextTick()
    assert.deepEqual(drawn, ['p3'])
    assert.match(m.container.textContent, /p3 busy/)
  } finally { m.unmount() }
})

test('#7939 名單、群組、分頁都接上；等開好的夥伴照舊拿整份名單', () => {
  const roster = src('pages/list/core-roster.mjs')
  assert.match(roster, /friends\.value = keepFriends\(s\.friends\)/)
  assert.match(roster, /roomFriends = computed\(\(\) => keepRooms\(/)
  assert.match(roster, /paneNames = f => \(f\.pending \|\| f\.entryKind === 'process' \? friends\.value : friendNames\.value\)/)
  assert.match(src('pages/list/list.html'), /<chat-pane v-for="t in mergedTabs"[^\n]* :hint-names="paneNames\(t\)"/)
})

test('#7939 用量只有「幾秒前」變大：字一樣就沿用，跨到下一個字或變舊了才換', () => {
  const keep = createRowKeeper()
  const at = ageSec => row('a', { usage: { has: true, ageSec, tokens: { total: 9 } } })
  const [fresh] = keep([at(0)])
  assert.equal(keep([at(15)])[0], fresh)
  assert.equal(keep([at(119)])[0], fresh)
  const [two] = keep([at(120)])
  assert.notEqual(two, fresh)
  assert.equal(two.usage.ageSec, 120)
  assert.equal(keep([at(140)])[0], two)
  const [half] = keep([at(1800)])
  assert.notEqual(half, two)
  assert.notEqual(keep([at(1801)])[0], half)
  assert.notEqual(keep([row('a', { usage: { has: true, ageSec: 1801, tokens: { total: 10 } } })])[0].usage.tokens.total, 9)
})
