import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FAR, answers, button, dlg, field, fill, holdLaunch, ls, online, openForm, openRig, opening, page, pd, press, reset, sent, settle, waitFor } from '../helpers/launch-dialog-rig.mjs'
import { injectSource, tableFor } from '../smoke/smoke-inject.mjs'
import { pendingFriend, resolvePending } from '../../ui/lib/partner/partner.mjs'
import { pendingHandover } from '../../ui/lib/launch/open-wait.mjs'
import { MODEL_PICK_ERR } from '../../ui/lib/mobile/mobile-launch.mjs'
import { PID, fid } from '../smoke/smoke-codes.mjs'

const OK = { in_term_service: true }
const first = who => `${who}，請看信箱`

test('#8655 開新夥伴的框', async t => {
  await openRig(t)
  t.beforeEach(reset)

  const closeThenNext = async () => {
    const asked = holdLaunch()
    await openForm({ who: '小明', first: first('小明') })
    await press('開始', '關閉')
    await openForm({ who: '阿華', first: first('阿華') })
    return asked
  }
  const untouched = asked => {
    assert.deepEqual([dlg.open, dlg.progress, dlg.error, dlg.busy, dlg.step, dlg.name, dlg.firstMessage], [true, null, '', false, 3, '阿華', first('阿華')])
    assert.deepEqual(asked.map(a => a.body.name), ['小明'])
  }

  await t.test('送出中關掉、馬上再填下一位：前一位開好時框不動，第一句話照送給前一位', async () => {
    const asked = await closeThenNext()
    await asked[0].ok(OK)
    untouched(asked)
    await online(['小明'])
    await waitFor(() => sent.length, { timeout: 8000, what: '第一句話送出' })
    assert.equal(sent.length, 1)
    assert.ok(JSON.stringify(sent[0]).includes(first('小明')))
    untouched(asked)
    assert.equal(ls.launchNotice.open, false)
  })

  await t.test('前一位開失敗：另外說是哪一位、為什麼，下一位的框不動', async () => {
    const asked = await closeThenNext()
    await asked[0].no('找不到 claude 指令')
    untouched(asked)
    assert.equal(ls.launchNotice.open, true)
    assert.match(ls.launchNotice.body, /「小明」[\s\S]*找不到 claude 指令/)
    assert.deepEqual(opening(), [])
  })

  await t.test('前一位其實已經在跑：照樣說，下一位的框不關', async () => {
    const asked = await closeThenNext()
    await asked[0].ok({ existing: true })
    untouched(asked)
    assert.match(ls.launchNotice.body, /「小明」已經在跑/)
  })

  await t.test('下一位也送出了，前一位才開好：下一位照樣忙著、照樣追到開好', async () => {
    const asked = await closeThenNext()
    await press('開始')
    await asked[0].no('找不到 claude 指令')
    assert.deepEqual([dlg.busy, dlg.progress.vphase], [true, 'sending'])
    await asked[1].ok(OK)
    assert.equal(dlg.busy, false)
    await online(['阿華'])
    await waitFor(() => dlg.progress.vphase === 'done', { timeout: 8000, what: '阿華開好' })
    assert.equal(page.core.friends.get(dlg.friendId).agent, '阿華')
  })

  await t.test('兩位都送出、後一位先開好：前一位晚到不打斷後一位的進度', async () => {
    const asked = await closeThenNext()
    await press('開始')
    await asked[1].ok(OK)
    const shown = dlg.progress
    await asked[0].ok(OK)
    assert.equal(dlg.progress, shown)
    await online(['阿華'])
    await waitFor(() => dlg.progress.vphase === 'done', { timeout: 8000, what: '阿華開好' })
  })

  await t.test('只關掉、沒有再開：失敗照舊把框叫回來寫原因，開好照舊送第一句話', async () => {
    const asked = holdLaunch()
    await openForm({ who: '小華', first: first('小華') })
    await press('開始', '關閉')
    assert.equal(dlg.open, false)
    await asked[0].no('找不到 claude 指令')
    assert.deepEqual([dlg.open, dlg.progress.vphase, dlg.name, dlg.busy, ls.launchNotice.open], [true, 'failed', '小華', false, false])
    assert.match(dlg.progress.text, /找不到 claude 指令/)
    await press('再試一次', '開始', '關閉')
    await asked[1].ok(OK)
    assert.equal(dlg.open, false)
    await online(['小華'])
    await waitFor(() => sent.length, { timeout: 8000, what: '第一句話送出' })
  })

  await t.test('別台送出中：不能按上一步；名字欄改了，追的還是送出去的那一位', async () => {
    const asked = holdLaunch('relay_launch', a => a.body)
    await openForm({ who: '小寶', node: FAR })
    await press('開始')
    assert.deepEqual([dlg.busy, button('〈 上一步').disabled], [true, true])
    await fill('夥伴名字', '小美')
    dlg.profile = 'gemini'
    await asked[0].ok({ id: '11111111-1111-1111-1111-111111111111' })
    assert.deepEqual(ls.launchTrack.value.map(x => [x.node, x.name, x.profile]), [[FAR, '小寶', 'claude']])
    assert.deepEqual([asked[0].body.name, opening()], ['小寶', ['小寶']])
  })

  await t.test('連開兩位都用預設名字：第二位接著數', async () => {
    const asked = holdLaunch()
    for (const at of [0, 1]) {
      await openForm()
      await press('開始')
      await asked[at].ok(OK)
      await press('關閉')
    }
    assert.deepEqual(asked.map(a => a.body.name), ['夥伴-1', '夥伴-2'])
  })

  await t.test('名單上有離線的同名夥伴：「開啟中」那一列等到真的上線才收', async () => {
    await online([], ['小明'])
    const asked = holdLaunch()
    await openForm({ who: '小明' })
    await press('開始')
    await asked[0].ok(OK)
    await online([], ['小明', '小美'])
    assert.deepEqual(opening(), ['小明'])
    await online(['小明'], ['小明', '小美'])
    assert.deepEqual(opening(), [])
  })

  await t.test('打好的名字換廠牌、換設備都留著；沒改過的跟著換；下次打開從預設名字開始', async () => {
    const pickCard = async head => { [...document.querySelectorAll('.partner-dlg button')].find(b => b.textContent.includes(head)).click(); await settle() }
    await openForm({ who: '財務小幫手' })
    await press('〈 上一步')
    await pickCard('Codex')
    assert.deepEqual([dlg.vendor, dlg.name], ['codex', '財務小幫手'])
    pd.pickPartnerDevice(FAR)
    assert.deepEqual([dlg.node, dlg.name], [FAR, '財務小幫手'])
    await openForm()
    assert.equal(field('夥伴名字').value, '夥伴-1')
    await press('〈 上一步')
    await pickCard('Codex')
    assert.equal(dlg.name, 'Codex-1')
    await fill('夥伴名字', '  ')
    await pickCard('Claude')
    assert.equal(dlg.name, '夥伴-1')
  })

  await t.test('這台：選好的型號重讀後不在了，擋下來請人重選；改回不指定就能開', async () => {
    let down = false
    answers.agent_models = () => { if (down) throw new Error('spawn'); return { models: [{ vendor: 'codex', status: 'ok', models: [{ id: 'gpt-6-codex', name: 'GPT-6 Codex' }] }] } }
    const asked = holdLaunch()
    pd.openPartnerDlgOn({ node: 'self', vendor: 'codex' })
    await settle()
    await press('下一步')
    await waitFor(() => pd.launchModel.value.models?.length, { what: '型號清單' })
    await settle()
    await fill('型號', 'gpt-6-codex', 'change')
    down = true
    pd.reloadLaunchModels()
    await waitFor(() => !pd.launchModel.value.models?.length, { what: '重讀失敗' })
    await settle()
    const select = field('型號')
    assert.deepEqual([select.value, select.selectedOptions[0]?.textContent, select.selectedOptions[0]?.disabled], ['gpt-6-codex', 'gpt-6-codex', true])
    await press('下一步', '開始')
    assert.deepEqual([asked.length, dlg.error, dlg.busy, opening()], [0, MODEL_PICK_ERR, false, []])
    await press('〈 上一步')
    await fill('型號', '', 'change')
    assert.deepEqual([...field('型號').options].map(o => o.value), [''])
    await press('下一步', '開始')
    assert.equal(asked.length, 1)
    assert.equal('model' in asked[0].body, false)
  })
})

test('#8655 「開啟中」那一列收掉時，分頁交給在線的那位，不交給離線的同名夥伴', () => {
  const row = (who, status, tag = who) => ({ id: fid('H', tag), node: 'H', partnerId: PID('H', tag), agent: who, nick: who, status })
  const pend = pendingFriend({ node: 'H', name: '小明', profileId: 'claude', t0: 1 })
  const old = row('小明', 'offline', '舊小明'), fresh = row('小明', 'online')
  assert.deepEqual(resolvePending([pend], [old]), [pend])
  assert.deepEqual(resolvePending([pend], [old, fresh]), [])
  assert.deepEqual(pendingHandover([pend], [], [old, fresh]), [{ from: pend.id, to: fresh.id }])
  assert.deepEqual(pendingHandover([pend], [], [old]), [{ from: pend.id, to: null }])
})

test('#8655 整頁：等太久時按「看名單」，寬的窄的都到夥伴名單，跟通知列的「看名單」一樣', () => {
  const source = injectSource(tableFor({ name: 'launch-roster', page: 'pages/list/list.html', state: { signedIn: true } }))
  for (const width of [1200, 420]) {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../helpers/roster-go-page.mjs', import.meta.url)), String(width)], { input: source, encoding: 'utf8', timeout: 60_000 })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(JSON.parse(r.stdout), { fromNotice: true, fromDialog: true }, `${width}`)
  }
})
