import test from 'node:test'
import assert from 'node:assert/strict'
import { LABEL_FIX, LABEL_VERIFY, QUIET_AFTER_MS, activeNames, busyFor, ghTool, pendingVerifyOf, planVerify, runEvent, signersOf, verifyState } from '../../../.github/scripts/issue-status.mjs'

const HOUR = 60 * 60 * 1000
const NOW = Date.parse('2026-12-17T17:00:00Z')
const at = ms => new Date(ms).toISOString()
const open = labels => ({ state: 'open', labels: labels.map(name => ({ name })) })
const ROSTER = ['佩', '小問', '小悠', '布丁', '湯圓', '芋圓', '蚵仔煎', '西川', '調查員', '雪', '鹹酥雞']
const SHARED = { login: 'cwen0708', type: 'User' }
const BOT = { login: 'github-actions[bot]', type: 'Bot' }
const CONSOLE = { login: 'asn-console-yooliang[bot]', type: 'Bot' }
const said = (body, ms = NOW - HOUR, user = SHARED) => ({ body, user, created_at: at(ms), updated_at: at(ms) })
const claimed = (who, ms = NOW - HOUR, actor = SHARED) => ({ event: 'labeled', label: { name: `領取-${who}` }, actor, created_at: at(ms) })

const REAL = {
  '（湯圓）收到兩席退回，接手修正：`template.mjs` 第 5 行補回 `<action-bar>`': ['湯圓'],
  '接審（鹹酥雞，第一路），讀碼席，head `459071aad4424839a921eafb812c28fa2d188ea1`。': ['鹹酥雞'],
  '接審（讀碼席）：芋圓，head `5be4ba2a618008e13071f733e6877d7d34e00a88`。': ['芋圓'],
  '西川：結果：部分 剩：真機：等遇到會停在確認畫面的資料夾再驗': ['西川'],
  '6bed2f417d0e514d9573a276e2ee66ad91d1fa8e：通過，審了 11 個檔\n審查者：西川\n\n增量補簽': ['西川'],
  '5a78e1d283adb91549a522769c3c4a3a5b729ef8：通過，審了 6 個檔（本機還原席）\n審查者：鹹酥雞（第三路），本機還原席；沒參與規劃，也不是作者。': ['鹹酥雞'],
  '【範圍】鹹酥雞（第三路）接第四片：「名單」區塊整合與「還原預設」': ['鹹酥雞'],
  '雪：#4366 第三批範圍（接在 #5008 後面，基準 48 → 39）': ['雪'],
  '小問：結果：過 剩：真機：見 #4647（照先前 asn真 的安排）': ['小問'],
  '【領取】布丁': ['布丁'],
  '（asn真）- 鹹酥雞第三路：#5009 收到，排了佩、小問。接 #3301 第四片。': [],
  '（asn小問，本機還原席，尚未簽）head `86ae2a19bd231a2507dd2274135a4673de48c`': ['小問'],
  '73d652c022a9edc7017ce98738bd46a67a9ff41c：通過，審了 5 個檔\n審查者：asn小悠（30家用），本機還原席\n\n跑了什麼：': ['小悠'],
  'eab73c680bb0ecd4aa7837c47e408ab0d4d09ab9：通過\n審查者：asn調查員（DGX），本機還原席（asn真 代貼）': ['調查員'],
  '鹹酥雞（第三路）：#4822 謝謝，檢查全綠就交給你。': ['鹹酥雞'],
  '驗收接手（鹹酥雞第三路）：機器指定給「鹹酥雞」，第一路在驗 #4810、第二路做了上面的核對，這張由第三路驗，6 小時內回結果。': ['鹹酥雞'],
  '要人決定（鹹酥雞第三路，驗收 #4075）：#4075 剩一件不是真機的事要領隊或擁有者定，定了我才能回「結果：部分／剩：真機」。': ['鹹酥雞'],
  '接審（鹹酥雞（第三路），本機還原席），head `7649d84`': ['鹹酥雞'],
  '接審 0b9afe4（讀碼席，增量）。鹹酥雞（第三路）': ['鹹酥雞'],
  '> 西川：結果：過\n\n收到，換我接手': [],
  '8972abe7db6c4e80c7aa5b4f5a16b342200b8385：通過，審了 9 個檔（讀碼席，重簽）\n審查者：asn真（工作機），讀碼席': [],
  '【自動】指定驗收人：芋圓，請在 6 小時內回結果：通過就關單': [],
  '【自動】指定驗收人：佩，接替 蚵仔煎（蚵仔煎 目前不在驗收人可用名單，不等滿 6 小時，換下一位）。': [],
  '做完，請排兩席（讀碼席、本機還原席），head `86ae2a19bd231a2507dd2274135a4673de48c`': [],
}

test('#4662 誰在留言：用今天真的留言開頭與「審查者：」那行認人，別人提到的名字、自動留言都不算', () => {
  for (const [body, expected] of Object.entries(REAL)) assert.deepEqual(signersOf(body, ROSTER), expected, body.slice(0, 30))
})

test('#4662 最近有動靜：6 小時內自己署名的留言或被掛上「領取-名字」才算；舊的、機器帳號的、驗收標籤都不算', () => {
  const active = activeNames({
    roster: ROSTER,
    now: NOW,
    comments: [
      said('西川：結果：部分', NOW - 5 * HOUR),
      said('雪：#4366 第三批範圍', NOW - QUIET_AFTER_MS - 1),
      said('雪：結果：過（經 asn-console 署名）', NOW - HOUR, CONSOLE),
      said('湯圓：剛好 6 小時前', NOW - QUIET_AFTER_MS),
      said('【自動】指定驗收人：蚵仔煎，請在 6 小時內回結果', NOW - HOUR, BOT),
      said('蚵仔煎：結果：過', NOW - HOUR, BOT),
      { body: '芋圓：前天寫的，今天改過字', user: SHARED, created_at: at(NOW - 48 * HOUR), updated_at: at(NOW - 2 * HOUR) },
    ],
    labelEvents: [
      claimed('布丁', NOW - 3 * HOUR),
      claimed('調查員', NOW - QUIET_AFTER_MS),
      claimed('小悠', NOW - QUIET_AFTER_MS - 1),
      claimed('湯圓', NOW - 7 * HOUR),
      claimed('佩', NOW - HOUR, BOT),
      { event: 'labeled', label: { name: '驗收-小問' }, actor: SHARED, created_at: at(NOW - HOUR) },
      { event: 'unlabeled', label: { name: '領取-雪' }, actor: SHARED, created_at: at(NOW - HOUR) },
    ],
  })
  assert.deepEqual([...active].sort(), ['布丁', '湯圓', '西川', '調查員', '雪'].sort(), '剛好 6 小時算、改過字不算、asn-console 帶署名算')
})

test('#4662 手上還沒回的驗收單：只算開著、等驗收、沒待修沒等遇到再驗的；正在處理的那張不算自己', () => {
  const pending = pendingVerifyOf([
    { number: 1, ...open([LABEL_VERIFY, '驗收-布丁']) },
    { number: 2, ...open([LABEL_VERIFY, LABEL_FIX, '驗收-芋圓']) },
    { number: 3, ...open([LABEL_VERIFY, '等遇到再驗', '驗收-西川']) },
    { number: 4, ...open(['驗收-雪']) },
    { number: 5, ...open([LABEL_VERIFY, '驗收-湯圓']) },
    { number: 6, ...open([LABEL_VERIFY, '驗收-湯圓']) },
    { number: 7, pull_request: {}, ...open([LABEL_VERIFY, '驗收-佩']) },
  ])
  assert.deepEqual([...pending.keys()].sort(), ['布丁', '湯圓'])
  assert.deepEqual(busyFor(pending, 1).sort(), ['湯圓'])
  assert.deepEqual(busyFor(pending, 5).sort(), ['布丁', '湯圓'])
  assert.deepEqual(busyFor(pending, 99).sort(), ['布丁', '湯圓'])
})

test('#4662 已經回了結果但單還開著（#4262 雪回「部分」、剩的不是真機）不算手上有沒回的單', () => {
  const assign = { body: '【自動】指定驗收人：雪，請在 6 小時內回結果', created_at: '2026-12-17T09:02:11Z', user: BOT }
  const answer = { body: '雪：結果：部分\n\n剩：預算提醒與流量費用估算有沒有設（單上「方案與費用」那條；我看不到 Firebase 帳單，請有權限的人確認）', created_at: '2026-12-17T14:39:33Z', user: SHARED }
  const issues = [
    { number: 4262, ...open([LABEL_VERIFY, '驗收-雪']) },
    { number: 4263, ...open([LABEL_VERIFY, '驗收-芋圓']) },
  ]
  const comments = { 4262: [assign, answer], 4263: [{ ...assign, body: '【自動】指定驗收人：芋圓，請在 6 小時內回結果' }, { ...answer, created_at: '2026-12-17T08:00:00Z', body: '芋圓：結果：過' }] }
  const pending = pendingVerifyOf(issues, issue => verifyState(comments[issue.number] ?? []))
  assert.deepEqual([...pending.keys()], ['芋圓'], '雪已回結果不算；芋圓的結果在被指定之前，不算回了')
})

test('#4662 挑人跳過安靜的與手上有沒回的；已指定的人安靜了不提前換，滿 6 小時換人也照樣跳過', () => {
  const roster = ['布丁', '皮皮', '芋圓', '西川']
  const workload = { '布丁': 0, '芋圓': 1, '西川': 2 }
  const issue = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮']) }
  assert.equal(planVerify({ issue, roster, workload, now: NOW, quiet: ['布丁'] }).who, '芋圓')
  assert.equal(planVerify({ issue, roster, workload, now: NOW, busy: ['布丁'] }).who, '芋圓')
  assert.equal(planVerify({ issue, roster, workload, now: NOW, quiet: ['布丁'], busy: ['芋圓'] }).who, '西川')
  assert.equal(planVerify({ issue, roster, workload, now: NOW, quiet: ['布丁', '西川'], busy: ['芋圓'] }), null, '全部被排除就不指定，下一輪再試')
  const assigned = { body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(NOW - 2 * HOUR) }
  const mine = { number: 4662, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }
  assert.equal(planVerify({ issue: mine, comments: [assigned], roster, workload, now: NOW, quiet: ['布丁'], busy: ['布丁'] }), null, '已指定的人安靜或另有單都不提前換')
  const old = { ...assigned, created_at: at(NOW - 7 * HOUR) }
  const plan = planVerify({ issue: mine, comments: [old], roster, workload, now: NOW, quiet: ['西川'], busy: ['芋圓'] })
  assert.equal(plan, null, '滿 6 小時換人：芋圓手上有單、西川安靜，沒有人可換就不動')
  assert.equal(planVerify({ issue: mine, comments: [old], roster, workload, now: NOW, busy: ['芋圓'] }).who, '西川')
})

test('#4662 改回等驗收：原驗收人最近沒動靜就照常改挑，留言寫原因', () => {
  const roster = ['布丁', '皮皮', '芋圓']
  const issue = { number: 4865, ...open([LABEL_VERIFY, '領取-皮皮']) }
  const comments = [{ body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(NOW - 20 * HOUR) }]
  const labelEvents = [
    { event: 'labeled', label: { name: '驗收-布丁' }, created_at: at(NOW - 20 * HOUR), actor: BOT },
    { event: 'labeled', label: { name: LABEL_FIX }, created_at: at(NOW - 10 * HOUR), actor: SHARED },
    { event: 'unlabeled', label: { name: '驗收-布丁' }, created_at: at(NOW - 10 * HOUR), actor: BOT },
    { event: 'unlabeled', label: { name: LABEL_FIX }, created_at: at(NOW - HOUR), actor: SHARED },
    { event: 'labeled', label: { name: LABEL_VERIFY }, created_at: at(NOW - HOUR), actor: SHARED },
  ]
  const kept = planVerify({ issue, comments, labelEvents, roster, now: NOW })
  assert.equal(kept?.who, '布丁', '前提：原驗收人可用時優先回原驗收人')
  const plan = planVerify({ issue, comments, labelEvents, roster, now: NOW, quiet: ['布丁'] })
  assert.equal(plan.who, '芋圓')
  assert.match(plan.notice, /原驗收人 布丁 6 小時內沒有動靜，照常改挑/)
  assert.match(planVerify({ issue, comments, labelEvents, roster, now: NOW, busy: ['布丁'] }).notice, /原驗收人 布丁 手上已有一張還沒回結果的驗收單/)
})

const patrolTool = ({ openIssues, roster, comments = [], labelEvents = [] }) => {
  const calls = []
  const asked = []
  return {
    calls,
    asked,
    issue: n => openIssues.find(i => i.number === n) ?? null,
    add: (n, names) => calls.push(['add', n, ...names]),
    remove: (n, names) => calls.push(['remove', n, ...names]),
    comment: (n, body) => calls.push(['comment', n, body]),
    ensureLabel: () => {},
    comments: () => [],
    labelEvents: () => [],
    labelNames: () => roster.map(who => `領取-${who}`),
    openIssues: () => openIssues,
    recentComments: since => { asked.push(['comments', since]); return comments },
    recentLabelEvents: since => { asked.push(['events', since]); return labelEvents },
  }
}

test('#4662 今天的實例：蚵仔煎整天沒動靜，巡檢四張等驗收也不會指定給他；有動靜的每人只接一張，排不下的下一輪', () => {
  const tool = patrolTool({
    roster: ['蚵仔煎', '布丁', '芋圓', '皮皮'],
    openIssues: [4088, 4865, 2498, 4769].map(number => ({ number, ...open([LABEL_VERIFY, '領取-皮皮']) })),
    comments: [said('接審（布丁，讀碼席），head `91af455b3406cff64f0cde602708454f735089fe`。', NOW - 2 * HOUR), said('接審（讀碼席）：芋圓，head `5be4ba2a618008e13071f733e6877d7d34e00a88`。', NOW - 4 * HOUR)],
  })
  const done = runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, NOW)
  const adds = tool.calls.filter(c => c[0] === 'add').map(c => c[2])
  assert.equal(adds.includes('驗收-蚵仔煎'), false, '蚵仔煎手上單最少，但沒動靜就不挑')
  assert.deepEqual(adds.sort(), ['驗收-布丁', '驗收-芋圓'])
  assert.equal(done.length, 2)
  assert.deepEqual(tool.asked, [['comments', at(NOW - QUIET_AFTER_MS)], ['events', at(NOW - QUIET_AFTER_MS)]], '一輪只讀一次，從 6 小時前讀起')
})

test('#4662 接線：手上已有等驗收單的人，新單不疊上去；他自己那張照舊不動', () => {
  const tool = patrolTool({
    roster: ['布丁', '芋圓', '皮皮'],
    openIssues: [
      { number: 10, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) },
      { number: 11, ...open([LABEL_VERIFY, '領取-皮皮']) },
    ],
    labelEvents: [claimed('布丁'), claimed('芋圓')],
  })
  tool.openIssues = () => [
    { number: 10, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) },
    { number: 11, ...open([LABEL_VERIFY, '領取-皮皮']) },
    { number: 12, ...open(['領取-芋圓']) },
    { number: 13, ...open(['領取-芋圓']) },
  ]
  tool.comments = n => n === 10 ? [{ body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(NOW - HOUR), user: BOT }] : []
  runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, NOW)
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add'), [['add', 11, '驗收-芋圓']], '芋圓手上單比布丁多，只因布丁那張還沒回才改給芋圓')
  assert.equal(tool.calls.some(c => c[1] === 10), false)
})

test('#4662 沒人可派時寫進工作紀錄（不留言），寫明誰沒動靜、誰手上有單', () => {
  const tool = patrolTool({
    roster: ['布丁', '芋圓', '蚵仔煎', '皮皮'],
    openIssues: [
      { number: 10, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) },
      { number: 11, ...open([LABEL_VERIFY, '領取-皮皮']) },
    ],
    labelEvents: [claimed('布丁')],
  })
  tool.comments = n => n === 10 ? [{ body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(NOW - HOUR), user: BOT }] : []
  const logs = []
  runEvent({ EVENT: 'verify-patrol' }, tool, line => logs.push(line), NOW)
  assert.equal(tool.calls.some(c => c[1] === 11), false)
  const line = logs.find(l => l.startsWith('#11 '))
  assert.ok(line, logs.join('\n'))
  assert.match(line, /#11 這輪沒指定驗收人/)
  assert.match(line, /芋圓、蚵仔煎 6 小時內沒有動靜/)
  assert.match(line, /布丁 手上已有還沒回結果的驗收單/)
  assert.match(line, /下一輪巡檢再試/)
})

test('#4662 讀動靜失敗只影響要挑人的單，4 小時提醒照發', () => {
  const tool = patrolTool({
    roster: ['布丁', '芋圓', '皮皮'],
    openIssues: [{ number: 10, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) }],
  })
  tool.comments = () => [{ body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(NOW - 5 * HOUR), user: BOT }]
  tool.recentComments = () => { throw new Error('API 讀不到') }
  tool.recentLabelEvents = () => { throw new Error('API 讀不到') }
  const done = runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, NOW)
  assert.deepEqual(done, [10])
  assert.ok(tool.calls.some(c => c[0] === 'comment' && c[1] === 10 && /布丁/.test(c[2])))
})

test('#4662 接線：同一輪先把人從一張單換下來，他就空出來可以接下一張', () => {
  const tool = patrolTool({
    roster: ['布丁', '芋圓', '皮皮'],
    openIssues: [
      { number: 10, ...open([LABEL_VERIFY, '領取-皮皮', '驗收-布丁']) },
      { number: 11, ...open([LABEL_VERIFY, '領取-皮皮']) },
    ],
    labelEvents: [claimed('布丁'), claimed('芋圓')],
  })
  tool.comments = n => n === 10 ? [{ body: '【自動】指定驗收人：布丁，請在 6 小時內回結果', created_at: at(NOW - 7 * HOUR), user: BOT }] : []
  runEvent({ EVENT: 'verify-patrol' }, tool, () => {}, NOW)
  assert.deepEqual(tool.calls.filter(c => c[0] === 'add'), [['add', 10, '驗收-芋圓'], ['add', 11, '驗收-布丁']])
})

test('#4662 讀動靜的真 GitHub 路徑：留言從 since 讀起翻頁、只留可信留言者；標籤紀錄讀到比 since 舊就停，翻滿 20 頁就報錯', () => {
  const since = at(NOW - QUIET_AFTER_MS)
  const page = (n, rows) => ({ n, rows })
  const seen = []
  const commentsPages = [page(1, Array.from({ length: 100 }, () => said('布丁：在'))), page(2, [said('芋圓：在'), said('路人：在', NOW - HOUR, { login: 'passerby', type: 'User' })])]
  const run = args => {
    const path = args[1]
    seen.push(path)
    const perm = path.match(/^repos\/o\/r\/collaborators\/([^/]+)\/permission$/)?.[1]
    if (perm) return JSON.stringify({ permission: perm === 'passerby' ? 'read' : 'admin' })
    const cp = path.match(/^repos\/o\/r\/issues\/comments\?since=([^&]+)&per_page=100&page=(\d+)$/)
    if (cp) return JSON.stringify(commentsPages.find(p => p.n === Number(cp[2]))?.rows ?? [])
    const ep = path.match(/^repos\/o\/r\/issues\/events\?per_page=100&page=(\d+)$/)
    if (ep) return JSON.stringify(Number(ep[1]) === 1 ? Array.from({ length: 100 }, () => claimed('西川', NOW - HOUR)) : [{ ...claimed('雪'), created_at: since.replace(/\.\d{3}Z$/, 'Z') }, claimed('湯圓', NOW - 7 * HOUR), ...Array.from({ length: 98 }, () => claimed('佩', NOW - 8 * HOUR))])
    throw new Error(`沒預期的呼叫 ${path}`)
  }
  const tool = ghTool('o/r', run)
  const comments = tool.recentComments(since)
  assert.equal(comments.length, 101, '外人的留言不算')
  assert.ok(seen.includes(`repos/o/r/issues/comments?since=${since}&per_page=100&page=2`))
  const events = tool.recentLabelEvents(since)
  assert.deepEqual([...new Set(events.map(e => e.label.name))], ['領取-西川', '領取-雪'])
  assert.equal(seen.filter(p => p.startsWith('repos/o/r/issues/events')).length, 2, '讀到比 since 舊的那頁就停')
  const endless = ghTool('o/r', args => args[1].includes('permission') ? '{"permission":"admin"}' : JSON.stringify(Array.from({ length: 100 }, () => args[1].includes('events') ? claimed('西川', NOW - HOUR) : said('西川：在'))))
  assert.throws(() => endless.recentLabelEvents(since), /翻滿 20 頁/)
  assert.throws(() => endless.recentComments(since), /翻滿 20 頁/)
})

test('#4662 開發紀律寫明挑人跳過沒動靜與手上有沒回驗收單的人', async () => {
  const { readFile } = await import('node:fs/promises')
  const doc = await readFile(new URL('../../../docs/開發紀律.md', import.meta.url), 'utf8')
  assert.match(doc, /機器挑人時跳過 6 小時內沒有動靜的人（沒有自己署名的留言、也沒有掛上「領取-」標籤），也不疊給手上已有一張還沒回結果的驗收單的人；都被跳過就不指定也不留言，寫進工作紀錄，下一輪巡檢再試（#4662）/)
  assert.equal(QUIET_AFTER_MS, 6 * HOUR)
})
