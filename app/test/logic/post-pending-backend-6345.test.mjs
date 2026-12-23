import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { backendTick, runDaemon } from '../../../release/auto_publish.mjs'
import { BACKEND_EVERY_MS, deployedMessage, sidesOf } from '../../../release/backend_launch.mjs'
import { buildItem, validateItem } from '../../../release/post_pending.mjs'
import { runPostPending } from '../../../release/post_pending_cmd.mjs'
import { POST_FAILED_FIXED } from '../../../release/post_pending_rules.mjs'
import { env, opts, PENDING, ALERT, alertOf, pendingOf, postFails } from '../helpers/auto-publish-env.mjs'

const CFG = path.join('/cfg', 'post-room.json')
const SELF = 'n~a'
const DEPLOYED_BOTH = 'ASN_BACKEND_DEPLOYED 1234abcd 資料庫、relay 函式\n'
const MESSAGE = '後台已自動部署（主線 1234abcd：資料庫、relay 函式）'
const whoami = { status: 0, stdout: '判定（行程鏈）：pid=5 name=a\n判定（環境變數備援）：無\n機器節點判定：n\n', stderr: '' }

const deployRound = (e, stdout = DEPLOYED_BOTH) => {
  e.clock.t += BACKEND_EVERY_MS
  backendTick({ ...opts, releasePr: true }, e.deps, { run: () => ({ status: 0, stdout, stderr: '' }) })
}

async function daemonRound(e, stdout = DEPLOYED_BOTH) {
  e.deps.git = (args) => {
    if (args[0] === 'worktree' && args[1] === 'add') {
      fs.mkdirSync(path.join(args[4], 'release'), { recursive: true })
      fs.writeFileSync(path.join(args[4], 'release', 'backend_auto.mjs'), '')
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  e.deps.spawn = (bin, args) => ({ status: 0, stdout: String(args[0]).endsWith('backend_auto.mjs') ? stdout : '', stderr: '' })
  await runDaemon({ ...opts, interval: 120, once: true, releasePr: true }, e.deps, { proc: new EventEmitter(), rounds: 1, sleep: async () => {} })
}

function releaseWindow(e, roomRows = []) {
  e.fsMap.set(CFG, JSON.stringify({ v: 1, room: 'room-a' }))
  e.deps.postConfigPath = CFG
  e.ghCalls = 0
  e.deps.gh = () => { e.ghCalls += 1; return { status: 1, stdout: '', stderr: 'nf' } }
  const sends = []
  e.deps.asnCli = (args) => {
    if (args[0] === 'send' && args.includes('--whoami')) return whoami
    if (args[0] === 'room') return { status: 0, stdout: roomRows.map((body, i) => JSON.stringify({ seq: i + 1, from: SELF, from_name: '甲', trust: 'owner', at: '2026-11-21T10:00:00Z', mentions: [], body })).join('\n'), stderr: '' }
    sends.push(args[args.indexOf('--body') + 1])
    return { status: 0, stdout: '', stderr: '' }
  }
  return sends
}

test('#6345 常駐程式貼不出「已自動部署」：寫進待貼佇列（固定欄位）並留 post-failed 告警，不只留一行 log', async () => {
  const e = env()
  postFails(e)
  await daemonRound(e)
  const q = pendingOf(e)
  assert.equal(q.items.length, 1)
  const it = q.items[0]
  assert.equal(it.id, 'backend@db+fn#backend-deployed')
  assert.equal(it.kind, 'backend-deployed')
  assert.equal(it.platform, 'backend')
  assert.equal(it.version, 'db+fn')
  assert.equal(it.commit, '1234abcd')
  assert.ok(!JSON.stringify(q).includes('後台已自動部署'), '佇列裡不放文案')
  const a = alertOf(e).alerts['post-failed']
  assert.equal(a.status, 'active')
  assert.equal(a.message, POST_FAILED_FIXED)
})

test('#6345 貼得出去就不進佇列、不留告警', () => {
  const e = env()
  deployRound(e)
  assert.ok(!e.fsMap.has(PENDING))
  assert.ok(!e.fsMap.has(ALERT))
})

test('#6345 部署標記帶了不認得的部署內容：進不了佇列也不丟，留「要人工補貼」告警', () => {
  const e = env()
  postFails(e)
  deployRound(e, 'ASN_BACKEND_DEPLOYED 1234abcd 資料庫、別的東西\n')
  assert.ok(!e.fsMap.has(PENDING) || pendingOf(e).items.length === 0)
  assert.equal(alertOf(e).alerts['pending-write-failed']?.status, 'active')
  assert.equal(alertOf(e).alerts['post-failed']?.status, 'active')
})

test('#6345 發版視窗跑 --post-pending：補貼同一句「已自動部署」、清掉佇列、告警恢復，不問 GitHub', () => {
  const e = env()
  postFails(e)
  deployRound(e)
  const sends = releaseWindow(e)
  const r = runPostPending(opts, e.deps)
  assert.equal(r.code, 0)
  assert.deepEqual(sends, [MESSAGE])
  assert.deepEqual(r.lines, ['後台部署 1234abcd 的通知：已貼到群組'])
  assert.equal(pendingOf(e).items.length, 0)
  assert.notEqual(alertOf(e).alerts['post-failed'].status, 'active')
  assert.equal(e.ghCalls, 0)
})

test('#6345 群組裡自己已經貼過這句：只清待貼、不重貼', () => {
  const e = env()
  postFails(e)
  deployRound(e, 'ASN_BACKEND_DEPLOYED 1234abcd 資料庫\n')
  const sends = releaseWindow(e, ['後台已自動部署（主線 1234abcd：資料庫）'])
  const r = runPostPending(opts, e.deps)
  assert.deepEqual(sends, [])
  assert.deepEqual(r.lines, ['後台部署 1234abcd 的通知：群組已經有這則，只清掉待貼'])
  assert.equal(pendingOf(e).items.length, 0)
})

test('#6345 文案只有一份：佇列補貼的句子就是常駐程式原本要貼的那句', () => {
  for (const [labels, key] of [['資料庫', 'db'], ['relay 函式', 'fn'], ['資料庫、relay 函式', 'db+fn']]) {
    assert.equal(sidesOf(labels), key)
    const e = env()
    postFails(e)
    deployRound(e, `ASN_BACKEND_DEPLOYED abcdef12 ${labels}\n`)
    const sends = releaseWindow(e)
    runPostPending(opts, e.deps)
    assert.deepEqual(sends, [deployedMessage('abcdef12', labels)])
  }
  for (const bad of ['', '別的', '資料庫、資料庫', '資料庫,relay 函式', 'relay 函式、資料庫']) assert.equal(sidesOf(bad), null, bad)
})

test('#6345 後台部署這一類的欄位要成對：平台、部署內容、commit 格式不對整筆不收', () => {
  const now = Date.parse('2026-11-21T10:00:00Z')
  const ok = buildItem({ kind: 'backend-deployed', platform: 'backend', version: 'fn', commit: 'abcdef12' }, now, () => {})
  assert.equal(ok?.id, 'backend@fn#backend-deployed')
  const warned = []
  const bad = (over) => validateItem({ ...ok, ...over, id: `${over.platform ?? ok.platform}@${over.version ?? ok.version}#${over.kind ?? ok.kind}` }, (m) => warned.push(m))
  assert.equal(bad({ platform: 'desktop' }), null)
  assert.equal(bad({ version: '0.4.1' }), null)
  assert.equal(bad({ version: 'db+fn+x' }), null)
  assert.equal(bad({ kind: 'published', platform: 'backend', version: '0.4.1' }), null)
  assert.equal(bad({ kind: 'blocked', platform: 'backend', version: 'db' }), null)
  assert.equal(buildItem({ kind: 'published', platform: 'desktop', version: '0.4.1', commit: 'abcdef12' }, now, () => {}), null, '發版類照舊只收 40 碼')
  assert.equal(buildItem({ kind: 'backend-deployed', platform: 'backend', version: 'db', commit: 'ABCDEF12' }, now, () => {}), null)
  assert.equal(warned.length, 5)
})

