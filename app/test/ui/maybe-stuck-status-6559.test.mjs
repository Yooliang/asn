import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEVICE_LIVE_STATUSES } from '../../ui/lib/roster/roster.mjs'
import { statusNote } from '../../ui/lib/roster/tabs.mjs'
import { aiChoices } from '../../ui/lib/rooms/groups.mjs'
import { nameplateView } from '../../ui/lib/chat/actionbar.mjs'
import { MY_STATUS_OPTIONS, PLATE_LABEL, RAW_STATUS, SCREEN_STATUS, STATUS_LABEL, STATUS_NOTE, announcesLogin, friendStatusText, screenStatusOf } from '../../ui/lib/partner/partner-status.mjs'
import { DEFAULT_LANG, setLang } from '../../ui/lib/i18n/lang.mjs'
import { MAYBE_STUCK_AFTER_MS, SCREEN_TO_STATE, partnerStateOf } from '../../ui/lib/partner/partner-state.mjs'

const UI = fileURLToPath(new URL('../../ui/', import.meta.url))
const NOW = Date.parse('2026-12-23T10:00:00Z')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).filter(e => e.name !== 'vendor').flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
const report = over => ({ partnerId: 'p_0123456789abcdef0123', source: 'codex-app-server', online: true, status: 'busy', lastProgressAt: NOW - MAYBE_STUCK_AFTER_MS - 1, ...over })
const screensOf = state => Object.keys(SCREEN_TO_STATE).filter(k => SCREEN_TO_STATE[k] === state)

test('#6559 契約 maybe_stuck 有對應的畫面狀態與文字：剛好一種，名稱、名牌字、灰字、說明都有字，說明寫得出下一步', () => {
  const { state } = partnerStateOf(report(), NOW)
  assert.equal(state, 'maybe_stuck')
  const screens = screensOf(state)
  assert.equal(screens.length, 1, `契約 ${state} 要剛好對到一種畫面狀態`)
  const s = SCREEN_STATUS[screens[0]]
  assert.ok(s, `${screens[0]} 沒有登記在 SCREEN_STATUS`)
  for (const key of ['label', 'plate', 'note', 'hint']) assert.ok(typeof s[key] === 'string' && s[key].trim(), `${key} 要有字`)
  assert.match(s.hint, /可以/, '說明要寫使用者可以做什麼')
})

test('#6559 只說「可能」，不說已經停了，也不提自動停止、重送、代答', () => {
  const s = SCREEN_STATUS.maybe_stuck
  for (const key of ['label', 'plate', 'note']) assert.match(s[key], /可能/, key)
  for (const key of ['label', 'plate', 'note', 'hint']) assert.doesNotMatch(s[key], /停止|重送|重開|代答|自動/, key)
})

test('#6559 名單灰字、名牌、手機標題都從對照表拿得到字；灰字只放名稱，長的說明不塞進名單那一列', () => {
  const s = SCREEN_STATUS.maybe_stuck
  assert.equal(statusNote('maybe_stuck'), `(${s.note})`)
  assert.equal(nameplateView({ nick: '甲', device: 'PC', status: 'maybe_stuck' }).state, s.plate)
  assert.equal(friendStatusText({ status: 'maybe_stuck' }), s.label)
  const longest = Math.max(...Object.entries(SCREEN_STATUS).filter(([k]) => k !== 'maybe_stuck').map(([, v]) => [...v.note].length))
  assert.ok([...s.note].length <= longest, '名單灰字不會縮，太長會把名字擠掉')
  assert.notEqual(s.note, s.hint)
})

test('#6559 字只放一份：名稱與說明在畫面程式裡只出現在字串表的產出檔', () => {
  const s = SCREEN_STATUS.maybe_stuck
  const files = walk(UI).filter(f => /\.(mjs|js|html)$/.test(f))
  assert.ok(files.length > 100, `只掃到 ${files.length} 個檔`)
  for (const text of [s.label, s.hint]) {
    const hits = files.filter(f => fs.readFileSync(f, 'utf8').includes(text)).map(f => path.relative(UI, f).replaceAll('\\', '/'))
    assert.deepEqual(hits, ['lib/i18n/catalog.mjs'], text)
  }
})

test('#6559 換成英文後，名稱、名牌、灰字、說明跟著換，換回來也是', t => {
  t.after(() => setLang(DEFAULT_LANG))
  const s = SCREEN_STATUS.maybe_stuck
  const words = () => [s.label, s.plate, s.note, s.hint, STATUS_LABEL.maybe_stuck, PLATE_LABEL.maybe_stuck, STATUS_NOTE.maybe_stuck, statusNote('maybe_stuck'), friendStatusText({ status: 'maybe_stuck' })]
  const before = words()
  setLang('en')
  for (const word of words()) assert.match(word, /^[\x20-\x7e]+$/)
  setLang(DEFAULT_LANG)
  assert.deepEqual(words(), before)
})

test('#6559 屬性：設備算在線、不發「已經登入」、挑夥伴進群組時排在線上與忙碌後面、離線前面', () => {
  assert.ok(DEVICE_LIVE_STATUSES.includes('maybe_stuck'))
  for (const prev of [undefined, 'offline', 'login-required', 'busy']) assert.equal(announcesLogin(prev, 'maybe_stuck'), false, String(prev))
  const friend = (agent, status) => ({ id: `T/${agent}`, node: 'T', agent, nick: agent, status })
  const rows = aiChoices([friend('a', 'quota'), friend('b', 'offline'), friend('c', 'maybe_stuck'), friend('d', 'busy'), friend('e', 'online')])
  assert.deepEqual(rows.map(r => r.status), ['online', 'busy', 'maybe_stuck', 'offline', 'quota'])
  assert.ok(!Object.hasOwn(MY_STATUS_OPTIONS, 'maybe_stuck'), '自己不能把自己設成可能停住了')
})

test('#6559 圓點沿用現有樣式，不另加一個 st- 樣式', () => {
  const { look } = SCREEN_STATUS.maybe_stuck
  assert.ok(Object.hasOwn(SCREEN_STATUS, look) && SCREEN_STATUS[look].look === undefined, `${look} 要是自己有樣式的狀態`)
  const css = walk(UI).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(f, 'utf8')).join('\n')
  for (const box of ['.dp', '.dot', '.m-pic', '.m-plate-pic', '.pin-dot']) assert.ok(css.includes(`${box}.st-${look}`), `${box}.st-${look}`)
  assert.doesNotMatch(css, /\.st-maybe[_-]stuck/)
})

test('#6559 這個狀態只由契約算出來：原始值不登記，收到同名的原始值照不認得的處理＝狀態不明', t => {
  t.mock.method(console, 'info', () => {})
  assert.deepEqual(Object.entries(RAW_STATUS).filter(([raw, v]) => raw === 'maybe_stuck' || v.to === 'maybe_stuck'), [])
  assert.equal(screenStatusOf('maybe_stuck'), 'unknown')
  assert.equal(partnerStateOf(report({ status: 'maybe_stuck' }), NOW).state, 'unknown')
})
