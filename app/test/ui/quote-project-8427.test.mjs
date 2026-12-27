import test from 'node:test'
import assert from 'node:assert/strict'
import { findQuoted, splitQuote } from '../../ui/lib/chat/reply-quote.mjs'
import { MAX_PROJECT_NAME, addProject, cleanProjectName, EMPTY_PROJECTS, projectNameProblem } from '../../ui/lib/roster/projects.mjs'

const LOG = [
  { k: 'me', text: '明天幾點開會', from: '網頁' },
  { k: 'them', text: '十點' },
  { k: 'me', text: '好', from: '辦公室電腦' },
  { k: 'them', text: '好的，我記下來' },
  { k: 'me', text: '↩ 回覆 網頁：明天幾點開會\n改成十一點', from: '網頁' },
]
const find = (author, excerpt, names, at = LOG.length) => findQuoted(LOG, at, { author, excerpt }, names)

test('#8427 一對一回覆自己：換一台看、這台改過名字，都跳得到原訊息', () => {
  const quote = splitQuote(LOG[4].text).quote
  for (const meName of ['網頁', '辦公室電腦', '改過的名字']) assert.equal(findQuoted(LOG, 4, quote, { meName, nick: '小黑' }), 0, meName)
  const bare = LOG.map(({ from, ...m }) => m)
  assert.equal(findQuoted(bare, 4, quote, { meName: '辦公室電腦', nick: '小黑' }), 0, '舊記錄沒寫從哪一台送的')
})

test('#8427 一對一：夥伴改過名字，回覆他舊名字的那則也跳得到', () => {
  assert.equal(find('小黑', '十點', { meName: '網頁', nick: '大黑' }), 1)
})

test('#8427 兩邊說過一樣開頭的話：寫誰就跳到誰說的那則', () => {
  assert.equal(find('網頁', '好', { meName: '網頁', nick: '小黑' }), 2)
  assert.equal(find('辦公室電腦', '好', { meName: '網頁', nick: '小黑' }), 2, '別台送的，認得那台的名字')
  assert.equal(find('小黑', '好', { meName: '網頁', nick: '小黑' }), 3)
  assert.equal(find('小黑', '明天幾點開會', { meName: '網頁', nick: '小黑' }), -1, '名字對得上夥伴，就不拿自己說的充數')
  assert.equal(find('網頁', '十點', { meName: '網頁', nick: '小黑' }), -1)
})

test('#8427 群組不放寬：名字對不上就說找不到，不指到別人說的', () => {
  const log = [{ k: 'me', text: '改這裡' }, { k: 'them', who: '小明', text: '改那裡' }]
  assert.equal(findQuoted(log, 2, { author: '阿寶', excerpt: '改這裡' }, { meName: '良' }), -1)
  assert.equal(findQuoted(log, 2, { author: '阿寶', excerpt: '改那裡' }, { meName: '良' }), -1)
  assert.equal(findQuoted(log, 2, { author: '小明', excerpt: '改那裡' }, { meName: '良' }), 1)
})

test('#8427 專案名稱裡的表情存進去照原樣，看不見的方向字和零寬字照舊拿掉', () => {
  for (const name of ['👨‍👩‍👧 家裡', '🏳️‍🌈', '👩‍💻 開發']) {
    assert.equal(cleanProjectName(name), name)
    const { projects } = addProject(EMPTY_PROJECTS, name, { at: 1e12 }).state
    assert.equal(projects[0].name, name)
  }
  assert.equal(cleanProjectName('  家\u200b裡\u202e  的\t事\n '), '家裡 的事')
  for (const blank of ['', '\u200b', '\u200d', '\u3164', '\u2800']) assert.ok(projectNameProblem(EMPTY_PROJECTS, blank), JSON.stringify(blank))
  assert.ok(projectNameProblem(EMPTY_PROJECTS, '字'.repeat(MAX_PROJECT_NAME + 1)))
})
