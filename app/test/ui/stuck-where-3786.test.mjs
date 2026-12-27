import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { fillName, FIRST_NOT_SENT_MARK, GAVE_UP_MARK, STUCK_TEXT, stuckEntryOf, stuckFromRow, stuckLineOf, stuckShortOf, stuckSubOf, stuckTextOf, stuckViewable } from '../../ui/lib/launch/stuck-where.mjs'
import { launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { launchStage, reachedStep, withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { noticeText } from '../../ui/lib/partner/partner-notice.mjs'
import { applyLaunchStuck, pendingFriend } from '../../ui/lib/partner/partner.mjs'

const rs = rel => fs.readFileSync(new URL(`../../src-tauri/src/${rel}`, import.meta.url), 'utf8')
const unconfirmed = (stuck_code, detail = '還沒收到回報') => ({ id: 'L1', status: 'unconfirmed', detail, stuck_code })
const CODES = ['trust', 'bypass_warning', 'login', 'unknown', 'blank', 'no_window', 'read_failed']

test('代號種類：畫面目錄的代號加 unknown、blank、no_window、read_failed 都查得到白話', () => {
  const have = STUCK_SCREENS.map(s => s.code)
  for (const c of CODES) assert.ok(have.includes(c), c)
  for (const s of STUCK_SCREENS) {
    const line = stuckLineOf(s.code, '小乙')
    assert.ok(line.length > 6 && !line.includes('{name}') && !line.includes(s.code), `${s.code}：${line}`)
  }
})

test('白話字全部來自畫面目錄：信任、略過警告、登入、判不出來各自就是目錄裡那一句', () => {
  const notice = c => STUCK_SCREENS.find(s => s.code === c).notice.body.replaceAll('{name}', '小乙')
  for (const c of ['trust', 'bypass_warning', 'login']) assert.equal(stuckLineOf(c, '小乙'), notice(c).replace(/，請[^。]*。$/, '。'))
  assert.equal(stuckLineOf('trust', '小乙'), '「小乙」在問要不要信任這個資料夾。')
  assert.equal(stuckLineOf('login', '小乙'), '「小乙」需要登入才能繼續。')
  for (const c of ['unknown', 'blank', 'no_window', 'read_failed']) assert.equal(stuckLineOf(c, '小乙'), STUCK_SCREENS.find(s => s.code === c).label)
  assert.equal(stuckLineOf('attention', '小乙'), '「小乙」需要人工確認。')
  assert.match(stuckLineOf('trust', '小乙'), /信任這個資料夾/)
  assert.match(stuckLineOf('login', '小乙'), /需要登入/)
  assert.equal(stuckLineOf('unknown', '小乙'), '停在一個認不得的畫面，要打開來看才知道。')
})

test('看不出來那句的原文在 Rust 清單裡，產出檔跟著它', () => {
  assert.ok(rs('launch/screen_catalog.rs').includes('(UNKNOWN, "停在一個認不得的畫面，要打開來看才知道。")'))
})

test('不認得的代號一律當 unknown 的白話，畫面上不出現代號原文', () => {
  const unknownLine = stuckLineOf('unknown', '小乙')
  for (const c of ['zzz_new_kind', '', undefined, null, '<b>x</b>', 'Trust']) {
    assert.equal(stuckLineOf(c, '小乙'), unknownLine, String(c))
    assert.equal(stuckEntryOf(c).code, 'unknown')
  }
  const t = launchProgressView(unconfirmed('zzz_new_kind'), false, '小乙').text
  assert.ok(!t.includes('zzz_new_kind') && t.includes('要打開來看才知道'), t)
})

test('發起端進度：等太久（未確認）有代號就講停在哪，不再只寫還沒收到回報', () => {
  const trust = launchProgressView(unconfirmed('trust'), false, '小乙')
  assert.equal(trust.phase, 'waiting')
  assert.equal(trust.stuck, 'trust')
  assert.equal(trust.text, stuckLineOf('trust', '小乙'))
  assert.doesNotMatch(trust.text, /還沒收到回報/)
  assert.match(launchProgressView(unconfirmed('login'), false, '小乙').text, /需要登入/)
  assert.match(launchProgressView(unconfirmed('unknown'), false, '小乙').text, /要打開來看才知道/)
})

test('舊後台或舊電腦沒有代號：照舊顯示原本那句，不壞', () => {
  assert.deepEqual(launchProgressView({ status: 'unconfirmed' }, false, '小乙'), { phase: 'waiting', text: '已經送出，還沒收到回報；等一下看看名單。' })
  assert.equal(launchProgressView({ status: 'unconfirmed', detail: '背景夥伴已排入', stuck_code: null }, false, '小乙').stuck, undefined)
  assert.equal(stuckFromRow({ status: 'ok', stuck_code: 'trust' }), null)
})

test('放棄之後：講清楚視窗還開著；有第一句話才說它沒送出（說明文字跟橋端同一句）', () => {
  const stuckRs = rs('bridge/launcher/stuck.rs')
  assert.ok(stuckRs.includes(`"${GAVE_UP_MARK}"`) && stuckRs.includes(`"${FIRST_NOT_SENT_MARK}`), '橋端的固定句改了，這裡要跟著改')
  const bare = launchProgressView(unconfirmed('trust', GAVE_UP_MARK), false, '小乙').text
  assert.ok(bare.includes(stuckLineOf('trust', '小乙')) && bare.includes('它還在跑') && !bare.includes('第一句話'), bare)
  const first = launchProgressView(unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}，開好後請自己送。是否信任`), false, '小乙').text
  assert.ok(first.includes('它還在跑') && first.includes(STUCK_TEXT.firstNotSent), first)
  const noCode = launchProgressView({ status: 'unconfirmed', detail: GAVE_UP_MARK, stuck_code: null }, false, '小乙')
  assert.equal(noCode.text, `「小乙」${STUCK_TEXT.gaveUp}`)
  assert.equal(noCode.stuck, 'unknown')
})

test('開窗精靈：停在確認畫面時（桌面）有「看畫面」，講停在哪，手機沒有這顆鈕也不叫人點', () => {
  const progress = { vphase: 'waiting', text: stuckLineOf('trust', '小乙'), stopped: false, reached: 5, stuck: 'trust' }
  const desk = launchStage({ progress, canView: true })
  assert.deepEqual(desk.actions, ['view', 'roster', 'close'])
  assert.equal(desk.title, progress.text)
  assert.equal(desk.sub, '要你處理才會繼續。按「看畫面」就能在這裡回答。')
  const phone = launchStage({ progress })
  assert.deepEqual(phone.actions, ['roster', 'close'])
  assert.equal(phone.sub, '要你處理才會繼續，請到那台設備上按。')
  const stopped = launchStage({ progress: { ...progress, stopped: true }, canView: true })
  assert.deepEqual(stopped.actions, ['view', 'roster', 'close'], '等太久停手後也不叫人重開（同名會撞）')
  assert.equal(stopped.why, progress.text)
  const gone = launchStage({ progress: { ...progress, stuck: 'no_window' }, canView: true })
  assert.deepEqual(gone.actions, ['roster', 'close'], '找不到視窗時看畫面沒有用，不放')
  const plain = launchStage({ progress: { vphase: 'waiting', text: '已經送出，還沒收到回報；等一下看看名單。', stopped: true, reached: 5 }, canView: true })
  assert.deepEqual(plain.actions, ['roster', 'retry', 'close'], '沒有代號：照舊')
})

test('追進度迴圈：後台回的代號一路帶到畫面更新，名單上出現了就清掉', async () => {
  const updates = []
  const rows = [unconfirmed('trust'), unconfirmed('login'), { id: 'L1', status: 'ok' }]
  let i = 0, appearedNow = false
  const friends = () => (appearedNow ? [{ node: 'n9', agent: '小乙', nick: '小乙', partnerId: 'p_0123456789abcdef0123', status: 'online', id: 'x' }] : [])
  const done = await trackLaunch({ id: 'L1', node: 'n9', name: '小乙', model: '' }, {
    api: { launchers: async () => ({ launches: [rows[Math.min(i++, 2)]] }) }, friends, launcherOf: () => null, refreshRoster: async () => { if (i === 3) appearedNow = true },
    onUpdate: v => updates.push(v), alive: () => true, sleep: async () => {}, now: () => 0,
  })
  assert.equal(done, true)
  assert.deepEqual(updates.map(u => u.stuck), ['trust', 'login', ''])
  assert.equal(updates[0].text, stuckLineOf('trust', '小乙'))
  assert.equal(reachedStep(5, updates[2].vphase), 6)
})

test('名單上的開啟中暫時列：拿到代號就改講停在哪，連上或沒有代號就照舊', () => {
  const pend = pendingFriend({ node: 'n9', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', t0: 1 })
  const tracks = [{ id: 'L1', pendingId: pend.id }]
  assert.equal(applyLaunchStuck([pend], tracks, []).at(0), pend)
  assert.equal(applyLaunchStuck([pend], tracks, [{ id: 'L1', status: 'taken' }]).at(0), pend)
  const [stuck] = applyLaunchStuck([pend], tracks, [unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}`)])
  assert.deepEqual([stuck.stuck, stuck.gaveUp, stuck.firstNotSent, stuck.psm], ['trust', true, true, stuckShortOf('trust')])
  assert.equal(stuck.id, pend.id)
  const same = applyLaunchStuck([stuck], tracks, [unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}`)])
  assert.equal(same.at(0), stuck, '沒變就不換物件（不白白重畫）')
  const lost = applyLaunchStuck([stuck], tracks, [{ id: 'L1', status: 'unconfirmed', detail: '還沒收到回報', stuck_code: null }])
  assert.deepEqual([lost[0].stuck, lost[0].gaveUp, lost[0].firstNotSent, lost[0].psm], ['', false, false, '開啟中'], '代號不見了、還是未確認：舊標籤要清掉')
  assert.equal(applyLaunchStuck([stuck], tracks, [{ id: 'L1', status: 'taken' }]).at(0), stuck, '查不到狀態或還在開就不動')
  const back = applyLaunchStuck([stuck], tracks, [{ id: 'L1', status: 'ok' }])
  assert.deepEqual([back[0].stuck, back[0].psm], ['', '開啟中'])
  assert.equal(applyLaunchStuck([pend], [], [unconfirmed('trust')]).at(0), pend, '不是追蹤中的那一列不碰')
})

test('代號的白話字不另寫一份：新檔只經畫面目錄取字，也沒有任何代按的呼叫', () => {
  const src = fs.readFileSync(new URL('../../ui/lib/launch/stuck-where.mjs', import.meta.url), 'utf8')
  assert.match(src, /from '\.\/stuck-screens\.mjs'/)
  for (const c of CODES) assert.doesNotMatch(src, new RegExp(`['"]${c}['"]\\s*[:,]\\s*['"「]`), `${c} 的白話不在這裡另寫`)
  assert.doesNotMatch(src, /\.(send|input|sendKey|sendLine|answer)\(/)
  assert.deepEqual(stuckViewable('no_window'), false)
  assert.deepEqual(stuckTextOf(null, 'x'), '')
})

test('放棄訊息：有第一句話與沒有第一句話兩種，字照現行文案', () => {
  const base = '「小乙」在問要不要信任這個資料夾。'
  const withFirst = stuckFromRow(unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}，開好後請自己送`))
  const without = stuckFromRow(unconfirmed('trust', GAVE_UP_MARK))
  assert.deepEqual([withFirst.gaveUp, withFirst.firstNotSent, without.gaveUp, without.firstNotSent], [true, true, true, false])
  assert.equal(stuckTextOf(withFirst, '小乙'), `${base}已停止等待，它還在跑。第一句話沒有送出，看完畫面後請自己再送。`)
  assert.equal(stuckTextOf(without, '小乙'), `${base}已停止等待，它還在跑。`)
  assert.equal(stuckTextOf({ code: '', gaveUp: true, firstNotSent: true }, '小乙'), '「小乙」已停止等待，它還在跑。第一句話沒有送出，看完畫面後請自己再送。')
  assert.equal(stuckTextOf({ code: '', gaveUp: true, firstNotSent: false }, '小乙'), '「小乙」已停止等待，它還在跑。')
  assert.equal(stuckTextOf({ code: 'trust', gaveUp: false, firstNotSent: false }, '小乙'), base)
  assert.equal(stuckFromRow(unconfirmed('trust', `還沒收到回報；${FIRST_NOT_SENT_MARK}`)).firstNotSent, false, '沒放棄就不算')
})

test('夥伴名含 $& 與 $1 這類字：原樣顯示，不被當成取代記號', () => {
  for (const name of ['$&', '$1', '甲$`乙', "丙$'丁", '$$', '$<x>']) {
    assert.equal(stuckLineOf('trust', name), `「${name}」在問要不要信任這個資料夾。`, name)
    assert.equal(stuckLineOf('login', name), `「${name}」需要登入才能繼續。`, name)
    assert.equal(fillName('「{name}」{name}', name), `「${name}」${name}`)
    assert.equal(stuckTextOf({ code: 'trust', gaveUp: false }, name).includes(name), true)
  }
  assert.equal(noticeText({ code: 'trust', name: '$&$1' }).body, '「$&$1」在問要不要信任這個資料夾，請打開它的終端確認。', '本機提醒也一樣')
  assert.equal(stuckLineOf('trust', '甲，請乙'), '「甲，請乙」在問要不要信任這個資料夾。', '名字含「，請」也不被當成結尾的請求句')
})

test('停手之後「停在哪」還在：走真的追進度迴圈與開窗精靈的更新方式，看畫面鈕還在、沒有再試一次', async () => {
  const row = { id: 'L1', status: 'unconfirmed', detail: '還沒收到回報', stuck_code: 'trust' }
  const run = async (stuck, ticks = 3) => {
    let n = 0, progress = { vphase: 'sending', reached: 4, stopped: false }
    await trackLaunch({ id: 'L1', node: 'n9', name: '小乙', model: '' }, {
      api: { launchers: async () => ({ launches: [stuck ? row : { id: 'L1', status: 'taken' }] }) },
      friends: () => [], launcherOf: () => null, refreshRoster: async () => {},
      onUpdate: v => { progress = { ...withReached(progress, v) } }, alive: () => true, sleep: async () => {}, now: () => (n++ >= ticks ? 10 ** 9 : 0),
    })
    return launchStage({ progress, canView: true })
  }
  const stage = await run(true)
  assert.equal(stage.title, '等太久了，還沒確認開好')
  assert.equal(stage.why, '「小乙」在問要不要信任這個資料夾。')
  assert.deepEqual(stage.actions, ['view', 'roster', 'close'])
  assert.ok(!stage.actions.includes('retry'))
  assert.deepEqual((await run(false)).actions, ['roster', 'retry', 'close'], '本來就沒有代號的照舊')
})

test('看不出來的副標改講按看畫面可以看它停在哪；信任與登入照舊；手機不變', () => {
  const at = (stuck, canView = true) => launchStage({ progress: { vphase: 'waiting', text: stuckLineOf(stuck, '小乙'), stopped: false, reached: 5, stuck }, canView })
  assert.equal(at('unknown').sub, '要你處理才會繼續。按「看畫面」可以看它停在哪。')
  assert.equal(launchStage({ progress: { vphase: 'waiting', text: 'x', stopped: true, reached: 5, stuck: 'unknown' }, canView: true }).sub, '要你處理才會繼續。按「看畫面」可以看它停在哪。')
  for (const c of ['trust', 'login']) assert.equal(at(c).sub, '要你處理才會繼續。按「看畫面」就能在這裡回答。', c)
  for (const c of ['unknown', 'trust', 'login']) assert.equal(at(c, false).sub, '要你處理才會繼續，請到那台設備上按。', c)
})

test('#4358 每個代號的副標跟著代號走：不在等人就不寫要你處理，沒有看畫面鈕就不提看畫面', () => {
  const answer = '要你處理才會繼續。按「看畫面」就能在這裡回答。'
  const away = '要你處理才會繼續，請到那台設備上按。'
  const expected = {
    permission: answer, trust: answer, external_imports: answer, bypass_warning: answer, login: answer, login_code: answer,
    usage_menu: answer, other_account: answer, plan_approval: answer,
    question: answer, question_view: answer, attention: answer, switch_model: answer, first_run: answer, startup_ask: answer,
    usage_limit: '等額度恢復後才能繼續。',
    held_message: '要你處理才會繼續。請用跳出的提示框，或到那台設備上處理。',
    unknown: '要你處理才會繼續。按「看畫面」可以看它停在哪。',
    blank: '可能還在啟動，再等一下看看。',
    no_window: '這位夥伴的終端可能已經結束了。到名單看它還在不在。',
    read_failed: '暫時讀不到它的畫面，再等一下；一直沒變就到名單看它還在不在。',
  }
  assert.deepEqual(STUCK_SCREENS.map(s => s.code).sort(), Object.keys(expected).sort(), '目錄多了新代號，這裡要逐一決定副標')
  for (const { code } of STUCK_SCREENS) {
    assert.equal(stuckSubOf(code, true), expected[code], code)
    const stage = launchStage({ progress: { vphase: 'waiting', text: stuckLineOf(code, '小乙'), stopped: false, reached: 5, stuck: code }, canView: true })
    assert.equal(stage.sub, expected[code], code)
    if (!stage.actions.includes('view')) assert.ok(!stage.sub.includes('看畫面'), `${code}：沒有鈕卻叫人按，${stage.sub}`)
    const phone = stuckSubOf(code, false)
    if (['blank', 'read_failed', 'no_window', 'usage_limit', 'held_message'].includes(code)) assert.equal(phone, expected[code], code)
    else assert.equal(phone, away, code)
    assert.ok(!phone.includes('看畫面'), `${code}：手機沒有這顆鈕，${phone}`)
  }
  for (const code of ['blank', 'read_failed', 'no_window', 'usage_limit']) {
    assert.ok(!stuckSubOf(code, true).includes('要你處理'), code)
  }
})
