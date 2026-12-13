import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { FIRST_NOT_SENT_MARK, GAVE_UP_MARK, STUCK_TEXT, stuckEntryOf, stuckFromRow, stuckLineOf, stuckShortOf, stuckTextOf, stuckViewable } from '../../ui/lib/launch/stuck-where.mjs'
import { launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { trackLaunch } from '../../ui/lib/mobile/launch-track.mjs'
import { launchStage, reachedStep } from '../../ui/lib/launch/launch-stage.mjs'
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
  assert.ok(bare.includes(stuckLineOf('trust', '小乙')) && bare.includes('那扇視窗還開著') && !bare.includes('第一句話'), bare)
  const first = launchProgressView(unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}，開好後請自己送。是否信任`), false, '小乙').text
  assert.ok(first.includes('那扇視窗還開著') && first.includes(STUCK_TEXT.firstNotSent), first)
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
  const pend = pendingFriend({ node: 'n9', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0: 1 })
  const tracks = [{ id: 'L1', pendingId: pend.id }]
  assert.equal(applyLaunchStuck([pend], tracks, []).at(0), pend)
  assert.equal(applyLaunchStuck([pend], tracks, [{ id: 'L1', status: 'taken' }]).at(0), pend)
  const [stuck] = applyLaunchStuck([pend], tracks, [unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}`)])
  assert.deepEqual([stuck.stuck, stuck.gaveUp, stuck.firstNotSent, stuck.psm], ['trust', true, true, stuckShortOf('trust')])
  assert.equal(stuck.id, pend.id)
  const same = applyLaunchStuck([stuck], tracks, [unconfirmed('trust', `${GAVE_UP_MARK}；${FIRST_NOT_SENT_MARK}`)])
  assert.equal(same.at(0), stuck, '沒變就不換物件（不白白重畫）')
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
