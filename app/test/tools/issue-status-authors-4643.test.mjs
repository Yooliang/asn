import test from 'node:test'
import assert from 'node:assert/strict'
import { LABEL_VERIFY, ghTool, runEvent } from '../../../.github/scripts/issue-status.mjs'
import { everyoneActive } from '../helpers/verify-activity.mjs'

const HOUR = 60 * 60 * 1000
const at = ms => new Date(ms).toISOString()

const BOT = { user: { login: 'github-actions[bot]', type: 'Bot' }, author_association: 'NONE' }
const SHARED = { user: { login: 'cwen0708', type: 'User' }, author_association: 'CONTRIBUTOR', performed_via_github_app: { slug: 'claude' } }
const MATE = { user: { login: 'gsit1206', type: 'User' }, author_association: 'COLLABORATOR' }
const OUTSIDER = { user: { login: 'passerby', type: 'User' }, author_association: 'NONE' }
const OTHER_BOT = { user: { login: 'some-app[bot]', type: 'Bot' }, author_association: 'NONE' }
const PERMISSIONS = { cwen0708: 'admin', gsit1206: 'write', passerby: 'read' }

const say = (who, body, ms) => ({ ...who, body, created_at: at(ms) })
const assigned = say(BOT, '【自動】指定驗收人：布丁，請在 6 小時內回結果', 0)

const httpError = (code, text) => Object.assign(new Error(`gh: ${text} (HTTP ${code})`), { stderr: `gh: ${text} (HTTP ${code})` })

function github(labels, comments, permission = login => PERMISSIONS[login]) {
  const writes = []
  const asked = []
  const issue = { number: 50, state: 'open', labels: labels.map(name => ({ name })), user: { login: 'cwen0708' } }
  const run = args => {
    const path = args[0] === 'api' && args[1] !== '-X' ? args[1] : ''
    const who = path.match(/^repos\/o\/r\/collaborators\/([^/]+)\/permission$/)?.[1]
    if (who) {
      asked.push(who)
      return JSON.stringify({ permission: permission(decodeURIComponent(who)) })
    }
    if (path.startsWith('repos/o/r/issues?state=open')) return JSON.stringify([issue])
    if (path.startsWith('repos/o/r/labels?')) return JSON.stringify(['領取-皮皮', '領取-布丁', '領取-芋圓'].map(name => ({ name })))
    if (path.startsWith('repos/o/r/issues/comments?since=')) return '[]'
    if (path.startsWith('repos/o/r/issues/events?')) return JSON.stringify(everyoneActive(['領取-皮皮', '領取-布丁', '領取-芋圓']))
    if (path.startsWith('repos/o/r/issues/50/comments?')) return JSON.stringify(comments)
    if (path.startsWith('repos/o/r/issues/50/events?')) return '[]'
    if (path.startsWith('repos/o/r/labels/')) return '{}'
    writes.push(args)
    return '{}'
  }
  const logs = []
  const patrol = now => runEvent({ EVENT: 'verify-patrol' }, ghTool('o/r', run), line => logs.push(line), now)
  const said = () => writes.filter(a => a[0] === 'issue').map(a => a.at(-1))
  return { patrol, said, writes, asked, logs }
}

const claimed = [LABEL_VERIFY, '領取-皮皮', '驗收-布丁']

test('#4643 外人照格式留結果：不採用，滿 6 小時照樣換人', () => {
  const w = github(claimed, [assigned, say(OUTSIDER, '布丁：結果：過', HOUR)])
  w.patrol(7 * HOUR)
  assert.match(w.said().join('\n'), /^【自動】指定驗收人：芋圓，接替 布丁/)
})

test('#4643 外人照格式留指定：不採用，提醒的還是原本那位', () => {
  const w = github(claimed, [assigned, say(OUTSIDER, '【自動】指定驗收人：芋圓，請在 6 小時內回結果', HOUR), say(OTHER_BOT, '【自動】指定驗收人：芋圓，', HOUR)])
  w.patrol(5 * HOUR)
  assert.deepEqual(w.said().map(body => body.split('，')[0]), ['【自動】提醒驗收人：布丁'])
})

test('#4643 外人照格式留領取：不採用，認不出作者就不指定', () => {
  const w = github([LABEL_VERIFY], [say(OUTSIDER, '【領取】芋圓 開始', 0)])
  w.patrol(HOUR)
  assert.equal(w.said().length, 1)
  assert.match(w.said()[0], /認不出作者/)
})

test('#4643 共用帳號的夥伴、協作者與本專案機器人寫的照認：組織成員身分看不到也不擋', () => {
  for (const author of [SHARED, MATE]) {
    const w = github(claimed, [assigned, say(author, '布丁：結果：過', HOUR)])
    assert.deepEqual(w.patrol(7 * HOUR), [], author.user.login)
    assert.deepEqual(w.writes, [], author.user.login)
  }
  const claim = github([LABEL_VERIFY], [say(SHARED, '【領取】芋圓 開始', 0)])
  claim.patrol(HOUR)
  assert.match(claim.said()[0], /^【自動】指定驗收人：(皮皮|布丁)，.*作者名單：芋圓。/)
})

test('#4643 同一個帳號一輪只問一次寫入權，機器人不用問', () => {
  const w = github(claimed, [assigned, say(SHARED, '看過了', HOUR), say(SHARED, '再看一次', HOUR), say(OUTSIDER, '加油', HOUR), say(OUTSIDER, '加油', HOUR)])
  w.patrol(2 * HOUR)
  assert.deepEqual(w.asked, ['cwen0708', 'passerby'])
})

const DEVICE = '結果：部分\n剩：真機：安卓真機'

function commented(author, type, listAuthor = SHARED) {
  const list = { ...listAuthor, number: 4647, state: 'open', title: '真機驗收清單', labels: [], body: '' }
  const target = { number: 50, state: 'open', labels: [{ name: LABEL_VERIFY }] }
  const closed = []
  const run = (args, input) => {
    const path = args[0] === 'api' && args[1] !== '-X' ? args[1] : ''
    const who = path.match(/collaborators\/([^/]+)\/permission$/)?.[1]
    if (who) {
      if (!(who in PERMISSIONS)) throw httpError(404, 'Not Found')
      return JSON.stringify({ permission: PERMISSIONS[who] })
    }
    if (path.startsWith('search/issues?')) return JSON.stringify({ items: [list] })
    if (path === 'repos/o/r/issues/50') return JSON.stringify(target)
    if (path === 'repos/o/r/issues/4647') return JSON.stringify(list)
    if (args[3] === 'repos/o/r/issues/4647') list.body = JSON.parse(input).body
    if (args[3] === 'repos/o/r/issues/50') closed.push(JSON.parse(input).state)
    return '{}'
  }
  const env = { EVENT: 'commented', ISSUE_NUMBER: '50', COMMENT_AUTHOR: author, COMMENT_AUTHOR_TYPE: type, COMMENT_BODY: DEVICE }
  return { go: () => runEvent(env, ghTool('o/r', run), () => {}), list, closed }
}

test('#4645 共用帳號留固定兩行、清單單也是它開的：組織身分看不到照樣記清單關單', () => {
  const w = commented('cwen0708', 'User')
  assert.deepEqual(w.go(), [50])
  assert.match(w.list.body, /- \[ \] #50 安卓真機/)
  assert.deepEqual(w.closed, ['closed'])
})

test('#4645 外人與別家機器人留固定兩行：查無協作者身分也算外人，不記不關', () => {
  for (const [login, type] of [['stranger', 'User'], ['some-app[bot]', 'Bot']]) {
    const w = commented(login, type)
    assert.deepEqual(w.go(), [], login)
    assert.equal(w.list.body, '', login)
    assert.deepEqual(w.closed, [], login)
  }
  const bot = commented('asn-console-yooliang[bot]', 'Bot')
  assert.deepEqual(bot.go(), [50])
})

test('#4645 外人開的同名清單不認：原單不關、工作記失敗', () => {
  const w = commented('cwen0708', 'User', OUTSIDER)
  assert.throws(w.go, /#50/)
  assert.deepEqual(w.closed, [])
})

test('#4643 寫入權問不到：那張記失敗、不動標籤不留言，不當成外人', () => {
  const w = github(claimed, [assigned, say(SHARED, '布丁：結果：過', HOUR)], () => { throw httpError(502, 'Bad Gateway') })
  assert.throws(() => w.patrol(7 * HOUR), /#50/)
  assert.deepEqual(w.writes, [])
  assert.match(w.logs.join('\n'), /HTTP 502/)
})
