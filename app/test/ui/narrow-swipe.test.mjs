import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { jsSource } from '../helpers/js-module.mjs'
import { NARROW_SWIPE_BLOCK, createNarrowSwipe, narrowChatTransform, narrowNeighborKey, narrowPageOffset, narrowSettleLoop, narrowTrackIndex, narrowPagerTransform, narrowSwipeShift, narrowSwipeState, narrowSwipeTargetKey, narrowSwipeLanded } from '../../ui/lib/roster/narrow-swipe.mjs'
import { SWIPE_BLOCK_BASE } from '../../ui/lib/core/swipe-pager.mjs'
import { TOP_TABS, TOP_TABS_LINE } from '../../ui/lib/roster/tabs.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui')
const read = rel => fs.readFileSync(path.join(UI, rel), 'utf8').replaceAll('\r\n', '\n')
const WIDTH = 500   // 窄版的視窗寬度；拖過 22%（110px）才換頁
const KEYS = TOP_TABS.map(t => t.key), LINE_KEYS = TOP_TABS_LINE.map(t => t.key)

const touch = (x, y = 300, extra = {}) => ({ touches: [{ clientX: x, clientY: y }], target: null, cancelable: true, preventDefault() { this.prevented = true }, ...extra })
/** 假的按下位置：closest 收到的選擇器清單（逗號分隔）裡有 hit 就算按在它裡面 */
const targetAt = hit => ({ closest: sel => (sel.split(',').map(s => s.trim()).includes(hit) ? {} : null) })

function build({ keys = KEYS, current = 'chats', narrow = true } = {}) {
  const env = { keys, current, narrow }, picked = [], clock = { t: 1000 }
  const state = narrowSwipeState()
  const sw = createNarrowSwipe({
    state, order: () => env.keys, current: () => env.current, pick: k => { picked.push(k) }, narrow: () => env.narrow,
    now: () => clock.t, env: { width: () => WIDTH, selection: () => '' },
  })
  return { sw, state, env, picked, clock }
}
/** 手指從 x0 拖到 x1（分兩段移動）再放開；回傳每次 touchmove 事件，看有沒有被攔截 */
function drag(w, x0, x1, { y = 300, target = null, dy = 0, ms = 400 } = {}) {
  const moves = []
  w.sw.start(touch(x0, y, { target }))
  for (const f of [0.5, 1]) { const ev = touch(x0 + (x1 - x0) * f, y + dy * f); w.sw.move(ev); moves.push(ev) }
  w.clock.t += ms
  w.sw.end()
  return moves
}

test('往左拖過寬度 22% 換到下一個大分頁、往右換到上一個（夥伴／對話／設定／通知）', () => {
  const a = build({ current: 'chats' }); drag(a, 400, 250); assert.deepEqual(a.picked, ['settings'])
  const b = build({ current: 'chats' }); drag(b, 250, 400); assert.deepEqual(b.picked, ['partners'])
  const c = build({ current: 'settings' }); drag(c, 400, 250); assert.deepEqual(c.picked, ['notice'])
})

test('沒拖夠又不夠快就不換；只碰一下也不換', () => {
  const a = build(); drag(a, 400, 330, { ms: 600 }); assert.deepEqual(a.picked, [])
  const b = build(); b.sw.start(touch(300)); b.sw.end(); assert.deepEqual(b.picked, [])
})

test('LINE 外觀的順序是夥伴、對話、通知、設定：順序由呼叫端給，往左換到的是通知', () => {
  const a = build({ keys: LINE_KEYS, current: 'chats' }); drag(a, 400, 250)
  assert.deepEqual(a.picked, ['notice'])
  const b = build({ keys: LINE_KEYS, current: 'notice' }); drag(b, 400, 250)
  assert.deepEqual(b.picked, ['settings'])
  assert.deepEqual(LINE_KEYS, ['partners', 'chats', 'notice', 'settings'])
  assert.deepEqual(KEYS, ['partners', 'chats', 'settings', 'notice'])
})

test('目前第幾個與一共幾個每次放開時才問（是函式，不是寫死四個）：目前分頁中途變了、清單縮成兩個都跟著算', () => {
  const w = build({ current: 'partners' })
  w.sw.start(touch(400)); w.sw.move(touch(250)); w.sw.move(touch(200))
  w.env.current = 'settings'   // 拖到一半目前分頁被別的事改掉（例如點了上方分頁列）
  w.clock.t += 400; w.sw.end()
  assert.deepEqual(w.picked, ['notice'], '以放開時的目前分頁為準')
  const t = build({ keys: ['partners', 'chats'], current: 'chats' }); drag(t, 400, 250)
  assert.deepEqual(t.picked, ['partners'], '只剩兩個時第二個就是最後一個，往左接回第一個')
  const u = build({ current: 'unknown-key' }); drag(u, 400, 250)
  assert.deepEqual(u.picked, ['chats'], '目前分頁不在清單裡就當第一個')
})

test('#4553 頭尾相接：第一頁往右換到最後一頁、最後一頁往左換到第一頁；到頭不打折', () => {
  const a = build({ current: 'partners' }); drag(a, 250, 400)
  assert.deepEqual(a.picked, ['notice']); assert.equal(a.state.loopIndex, -1)
  const b = build({ current: 'notice' }); drag(b, 400, 250)
  assert.deepEqual(b.picked, ['partners']); assert.equal(b.state.loopIndex, KEYS.length)
  const c = build({ current: 'partners' })
  c.sw.start(touch(250)); c.sw.move(touch(300)); c.sw.move(touch(350))
  assert.equal(c.state.shift, 50, '鎖定前那 50 像素不算，位移從鎖定點起算')
  const d = build({ current: 'chats' }); drag(d, 400, 250)
  assert.equal(d.state.loopIndex, null, '中間換頁不繞圈')
})

test('#4553 接回去的那一頁搬到旁邊：拖動中看得到、吸附完不帶動畫歸位；點分頁列切換不繞圈', () => {
  const offsets = (state, current) => KEYS.map(k => narrowPageOffset(state, KEYS, current, k))
  const w = build({ current: 'partners' })
  assert.deepEqual(offsets(w.state, 'partners'), [0, 0, 0, 0])
  w.sw.start(touch(250)); w.sw.move(touch(300)); w.sw.move(touch(400))
  assert.equal(narrowNeighborKey(w.state, KEYS, 'partners'), 'notice')
  assert.deepEqual(offsets(w.state, 'partners'), [0, 0, 0, -4])
  w.clock.t += 400; w.sw.end()
  assert.equal(narrowTrackIndex(w.state, KEYS, 'notice'), -1)
  assert.deepEqual(offsets(w.state, 'notice'), [0, 0, 0, -4])
  const later = []
  narrowSwipeLanded(w.state, KEYS, 'notice')
  narrowSettleLoop(w.state, f => later.push(f))
  assert.equal(w.state.loopIndex, null); assert.equal(w.state.snap, true)
  assert.equal(narrowTrackIndex(w.state, KEYS, 'notice'), 3)
  assert.deepEqual(offsets(w.state, 'notice'), [0, 0, 0, 0])
  later.forEach(f => f()); assert.equal(w.state.snap, false)

  const e = build({ current: 'notice' })
  e.sw.start(touch(400)); e.sw.move(touch(350)); e.sw.move(touch(250))
  assert.equal(narrowNeighborKey(e.state, KEYS, 'notice'), 'partners')
  assert.deepEqual(offsets(e.state, 'notice'), [4, 0, 0, 0])

  assert.equal(narrowTrackIndex({ loopIndex: -1 }, KEYS, 'chats'), 1, '吸附途中點了別的分頁：照那一頁，不沿用繞圈位置')
  assert.deepEqual(offsets({ loopIndex: -1 }, 'chats'), [0, 0, 0, 0])
})

test('#4810 頭尾拖一段放手彈回：接回來的那一頁留到吸附完才歸位，不在放手那一刻撤走', () => {
  const offsets = (state, current) => KEYS.map(k => narrowPageOffset(state, KEYS, current, k))
  for (const [current, x0, x1, want] of [['partners', 250, 320, [0, 0, 0, -4]], ['notice', 320, 250, [4, 0, 0, 0]]]) {
    const w = build({ current })
    drag(w, x0, x1)
    assert.deepEqual(w.picked, [], '沒拖夠，不換頁')
    assert.deepEqual(offsets(w.state, current), want)
    assert.deepEqual(offsets(w.state, 'chats'), [0, 0, 0, 0], '彈回途中點了別的分頁：照那一頁')
    narrowSettleLoop(w.state, f => f())
    assert.deepEqual(offsets(w.state, current), [0, 0, 0, 0])
  }
})

test('#4553 接線：四格各自吃位移、歸位那一下不帶動畫、搬出軌道的頁有底色', () => {
  const html = read('pages/list/list.html')
  for (const page of KEYS) assert.match(html, new RegExp(`data-page="${page}"[^>]*:style="pageStyle\\('${page}'\\)"`))
  assert.match(html, /class="content nsw-pager" :class="\{ dragging: swipe\.dragging \|\| swipe\.snap,/)
  const voice = read('pages/list/use-devices-voice.mjs')
  assert.match(voice, /narrowPagerTransform\(trackIndex\.value,/)
  assert.match(voice, /narrowSettleLoop\(swipe\)/)
  assert.match(read('themes/base/style.css'), /\.shell\.narrow-frame \.nsw-pg\{background:inherit\}/)
})

test('垂直捲動不算：往下捲不換頁、不攔截；斜著拖（水平沒有垂直的 2 倍）也不換', () => {
  const a = build(); const mv = drag(a, 300, 290, { dy: 120 }); assert.deepEqual(a.picked, []); assert.equal(mv.some(e => e.prevented), false)
  const b = build(); drag(b, 400, 250, { dy: 100 }); assert.deepEqual(b.picked, [])
})

test('鎖定水平之後攔掉瀏覽器預設的捲動（才跟得上手指）', () => {
  const a = build(); const mv = drag(a, 400, 250); assert.equal(mv.at(-1).prevented, true)
})

test('寬版（並排）與分離模式不接手：narrow() 回假就什麼都不做', () => {
  const a = build({ narrow: false }); const mv = drag(a, 400, 250)
  assert.deepEqual(a.picked, []); assert.equal(a.state.mode, ''); assert.equal(mv.some(e => e.prevented), false)
})

test('邊緣 24px 不接手（留給系統的手勢）', () => {
  const a = build(); a.sw.start(touch(10)); assert.equal(a.state.mode, '')
  const b = build(); b.sw.start(touch(WIDTH - 10)); assert.equal(b.state.mode, '')
  const c = build(); c.sw.start(touch(24)); assert.equal(c.state.mode, 'narrow', '剛好在線上算接手')
})

test('起手在這些地方不接手：輸入框、聊天分頁列（自己會橫向捲）、選單、對話框、終端畫面；其他地方照接', () => {
  for (const sel of ['input', '.tabbar', '[role="menu"]', '[role="dialog"]', '.term-view-screen']) {
    const w = build(); w.sw.start(touch(400, 300, { target: targetAt(sel) }))
    assert.equal(w.state.mode, '', `${sel} 裡不該接手`)
  }
  const ok = build(); ok.sw.start(touch(400, 300, { target: targetAt('.some-other-box') })); assert.equal(ok.state.mode, 'narrow')
  assert.equal(NARROW_SWIPE_BLOCK, `${SWIPE_BLOCK_BASE}, .tabbar, [role="menu"], [role="dialog"], .m-ops`)
})

test('多指（縮放）不接手', () => {
  const w = build(); w.sw.start({ ...touch(400), touches: [{ clientX: 400, clientY: 300 }, { clientX: 430, clientY: 300 }] })
  assert.equal(w.state.mode, '')
})

test('畫面位移：只有手指拖著的時候有值；放開（換頁或彈回）就是 0', () => {
  const w = build({ current: 'chats' })
  assert.equal(narrowSwipeShift(w.state), 0)
  w.sw.start(touch(400)); w.sw.move(touch(350)); w.sw.move(touch(300.4))
  assert.equal(w.state.dragging, true)
  assert.equal(narrowSwipeShift(w.state), -50, '拖了 99.6px、鎖定時已過 50px，畫面位移是剩下的 49.6px 四捨五入成整數像素')
  w.sw.move(touch(280))
  w.clock.t += 400; w.sw.end()
  assert.equal(w.state.dragging, false); assert.equal(narrowSwipeShift(w.state), 0)
  assert.deepEqual(w.picked, ['settings'])
})

test('不抄第二份：narrow-swipe.mjs 沒有自己的門檻數字、不 import 手機的檔，手勢只用 lib/core/swipe-pager.mjs', () => {
  const src = read('lib/roster/narrow-swipe.mjs')
  const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
  assert.match(code, /from '\.\.\/core\/swipe-pager\.mjs'/)
  assert.doesNotMatch(code, /lib\/mobile|mobile\.mjs/, '電腦不依賴手機的模組')
  assert.doesNotMatch(code, /\b(24|14|22|0\.22|0\.5|0\.3|30)\b/, '手勢的數字只在 swipe-pager.mjs 一份')
})

test('接線：名單頁換分頁走 pickTop（點上方分頁列同一條）、順序跟分頁列一樣、只有窄版接手', () => {
  const src = jsSource('ui/pages/list/list.js') + '\n' + read('pages/list/use-devices-voice.mjs')
  const call = src.slice(src.indexOf('createNarrowSwipe({'), src.indexOf('createNarrowSwipe({') + 400)
  assert.match(call, /pick: key => pickTop\(key, true\)/, '放開換頁叫 pickTop（標記滑動來源，不清目標），不另開第二條切分頁的路')
  assert.match(call, /order: \(\) => TOP_TABS\.map\(t => t\.key\)/, '順序跟窄版手機分頁列一樣，三套外觀同一份')
  assert.match(call, /current: \(\) => topShown\.value/, '目前第幾個＝上方分頁列亮的那一格（正在看借第 4 格的內頁時是第 4 格）')
  assert.match(call, /narrow: \(\) => paneOnly\.value !== ''/)
  assert.match(read('pages/list/list.html'), /<asn-phone-tabs v-if="paneOnly !== ''"/, '窄版分頁列是手機框元件')
  assert.match(read('pages/list/list.html'), /v-for="t in \(skin === 'line' \? TOP_TABS_LINE : TOP_TABS\)"[^>]*>/, '寬版分頁列照舊')
  const listJs = jsSource('ui/pages/list/list.js')
  const setupReturn = listJs.slice(listJs.lastIndexOf('\n    return {'))
  for (const name of ['swipe', 'swipeStart', 'swipeMove', 'swipeEnd', 'swipeStyle', 'pagerStyle', 'pagerMoved', 'chatPeek', 'chatPeekStyle']) assert.match(setupReturn, new RegExp(`\\b${name}\\b`), `list.js 回傳清單要把 ${name} 交給畫面`)
  const voice = read('pages/list/use-devices-voice.mjs')
  const returned = voice.slice(voice.lastIndexOf('\n  return {')).split(',').map(s => s.trim().replace(/^return \{/, '').replace(/\}$/, '').trim())
  for (const name of ['pagerStyle', 'pagerMoved', 'chatPeek', 'chatPeekStyle']) assert.ok(returned.includes(name), `use-devices-voice 的回傳清單要有 ${name}，不然 list.js 解構拿到 undefined`)
})

test('接線：整個 .shell 綁觸控四個事件、沒有綁滑鼠或指標事件（滑鼠拖曳不換分頁）', () => {
  const html = read('pages/list/list.html')
  const shell = html.split('\n').find(l => /<div class="shell"/.test(l))
  assert.ok(shell, '找不到 .shell')
  for (const [ev, h] of [['touchstart.passive', 'swipeStart'], ['touchmove', 'swipeMove'], ['touchend', 'swipeEnd'], ['touchcancel', 'swipeEnd']]) {
    assert.ok(shell.includes(`@${ev}="${h}"`), `.shell 沒有綁 @${ev}="${h}"`)
  }
  assert.doesNotMatch(shell, /@(mouse|pointer|click|drag)/, '只接觸控，不接滑鼠與指標事件')
  assert.match(shell, /:style="shellStyle"/); assert.match(shell, /'nsw-drag': swipe\.dragging/)
  assert.match(jsSource('ui/pages/list/list.js'), /shellStyle = computed\(\(\) => Object\.assign\(\{\}, swipeStyle, listPaneDrag\.style\(\)\)\)/, '滑動頁的 style 要經 shellStyle 併進 .shell（#6316 列表寬度變數同綁一處）')
})

test('四頁並排：軌道寬是頁數倍、位移照手機同一條式子，拖動方向的隔壁頁露出來', () => {
  assert.equal(narrowPagerTransform(0, -40, 4), 'translate3d(calc(0% + -40px), 0, 0)')
  assert.equal(narrowPagerTransform(2, 30, 4), 'translate3d(calc(-50% + 30px), 0, 0)')
  assert.equal(narrowChatTransform(0, -40), 'translate3d(calc(100% + -40px), 0, 0)')
  assert.equal(narrowChatTransform(2, 30), 'translate3d(calc(-100% + 30px), 0, 0)')
  assert.equal(narrowChatTransform(5, 0, 1, 4), 'translate3d(calc(0% + 0px), 0, 0)', '#5363 繞圈目標在軌道外時聊天欄跟最近的對話槽位，不飛出畫面')
  assert.equal(narrowChatTransform(4, -40, 1, 4), 'translate3d(calc(100% + -40px), 0, 0)')
  const w = build({ current: 'partners' })
  w.sw.start(touch(400)); w.sw.move(touch(350)); w.sw.move(touch(300))
  assert.equal(narrowNeighborKey(w.state, KEYS, 'partners'), 'chats', '往左拖隔壁是對話')
  w.sw.move(touch(450))
  assert.equal(narrowNeighborKey(w.state, KEYS, 'partners'), 'notice', '第一格往右拖露出最後一頁')
  const html = read('pages/list/list.html')
  assert.deepEqual([...html.matchAll(/class="nsw-pg" data-page="(\w+)"/g)].map(m => m[1]).filter(k => k !== 'explore'), KEYS, '四格並排順序跟分頁列一樣')
  assert.match(html, /class="content nsw-pager"[^>]*:style="pagerStyle"[^>]*@transitionend="pagerMoved"/)
  assert.equal([...html.matchAll(/class="c-foot"/g)].length, 1, 'c-foot 只留軌道外那一個')
  assert.ok(html.indexOf('data-page="notice"') < html.indexOf('class="c-foot"'), '通知格在軌道內、c-foot 在軌道外')
})

test('#4516 四頁常駐：各頁的顯示條件不看滑動狀態與目前分頁，拖動與放開不掛上也不拆掉任何一頁', () => {
  const html = read('pages/list/list.html')
  const track = html.slice(html.indexOf('class="content nsw-pager"'), html.indexOf('class="c-foot"'))
  const conditions = [...track.matchAll(/ v-(?:if|else-if|show)="([^"]*)"/g)].map(m => m[1])
  assert.ok(conditions.length > 10, '找得到軌道裡的顯示條件')
  assert.deepEqual(conditions.filter(c => /\b(?:swipe\w*|topShown|pageMount)\b/.test(c)), [])
  assert.doesNotMatch(read('pages/list/use-devices-voice.mjs'), /pageMount/)
})

test('樣式：窄版軌道四格並排平移、拖動中不套緩動、放開照手機 0.28 秒吸附或彈回；寬版格子不佔版面', () => {
  const css = read('parts/style-shell.css')
  assert.match(css, /\.nsw-pg\{display:contents\}/, '寬版格子不佔版面')
  assert.match(css, /\.shell\.narrow-frame \.nsw-pager\{[^}]*width:calc\(var\(--nsw-pages,4\) \* 100%\);[^}]*transition:transform \.28s/)
  assert.match(css, /\.shell\.narrow-frame \.nsw-pager\.dragging\{transition:none\}/, '拖動中不套緩動，才跟得上手指')
  assert.match(css, /\.shell\.narrow-frame \.nsw-pg\{[^}]*flex:0 0 calc\(100% \/ var\(--nsw-pages,4\)\)/)
  assert.match(css, /\.shell\.nsw-chat-peek\.only-list > \.chat-area\{display:flex;position:absolute/)
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.shell\.narrow-frame \.nsw-pager/)
})

test('非目前頁 inert＋aria-hidden：Tab／讀螢幕／點擊都進不去隔壁頁，寬版不鎖', () => {
  const html = read('pages/list/list.html')
  for (const page of KEYS) {
    assert.match(html, new RegExp(`data-page="${page}" :inert="paneOnly !== '' && \\(swipeTargetKey \\|\\| topShown\\) !== '${page}'"`), page + ' 非目前頁要 inert')
    assert.match(html, new RegExp(`data-page="${page}"[^>]*:aria-hidden="paneOnly !== '' && \\(swipeTargetKey \\|\\| topShown\\) !== '${page}'`), page + ' 非目前頁要 aria-hidden')
  }
})

test('開設定內頁等返回結算：滑動中點列不會被遲到的 popstate 關掉', () => {
  assert.match(read('lib/roster/narrow-settings-view.mjs'), /const afterSettle = run => \{ const waiting = settle\(\); if \(waiting\) void waiting\.then\(run\); else run\(\) \}/)
  assert.match(read('pages/list/list.js'), /settle: \(\) => \(narrowBack\.busy\(\) \? narrowBack\.whenSettled\(\) : null\)/)
})

test('窄版設定探測裁切檢查：非目前頁整組略過，目前頁跑出視窗照樣紅', () => {
  const src = fs.readFileSync(path.join(UI, '..', 'test', 'smoke', 'smoke-set-narrow.mjs'), 'utf8')
  const seg = src.slice(src.indexOf('const describe'), src.indexOf("const where ="))
  const el = (page, left, right) => ({ tagName: 'SECTION', className: 'nsw-pg', textContent: '', scrollWidth: right - left, clientWidth: right - left, classList: { contains: c => c === 'nsw-pg' }, closest: s => (s === '.nsw-pg' ? { getAttribute: () => page } : null), getBoundingClientRect: () => ({ left, right, width: right - left, height: 100 }) })
  const run = (tab, els) => new Function('W', 'document', 'getComputedStyle', 'els', seg + 'return cut({ querySelectorAll: () => els }, false)')(360, { querySelector: () => ({ getAttribute: () => tab }) }, () => ({ display: 'block', visibility: 'visible', textOverflow: 'clip', overflowX: 'visible' }), els)
  for (const [tab, cur, other] of [['list', 'partners', 'chats'], ['me', 'settings', 'partners'], ['page', 'notice', 'settings']]) {
    assert.equal(run(tab, [el(cur, 0, 358), el(other, 359, 718)]), '', tab + ' 隔壁頁排在視窗外不是裁切')
    assert.match(run(tab, [el(cur, 0, 718)]), /跑出視窗/, tab + ' 目前頁跑出視窗還是要紅')
  }
})

test('#4516 窄版停在清單時聊天欄不畫電腦版分頁列：拖向或拖離對話的途中不露出', () => {
  const line = read('pages/list/list.html').split('\n').find(l => l.includes('class="tabbar" role="tablist"'))
  const shown = new Function('narrow', 'paneOnly', `return ${line.match(/v-if="([^"]*)"/)[1]}`)
  assert.equal(shown({ friend: null }, ''), true, '寬版照舊')
  assert.equal(shown({ friend: null }, 'chat'), true, '窄版停在通知或面板分頁時保留返回鈕那一列')
  assert.equal(shown({ friend: {} }, 'chat'), false)
  assert.equal(shown({ friend: null }, 'list'), false, '滑動途中露出來的聊天欄')
})

test('#5363 放開到閥值先記目標頁：換頁還沒落地（目前頁未變）軌道與目標鍵已是新頁，不先回彈；落地才清掉', () => {
  const w = build({ current: 'chats' })
  drag(w, 400, 250)
  assert.deepEqual(w.picked, ['settings'])
  assert.equal(w.state.targetIndex, 2)
  assert.equal(narrowTrackIndex(w.state, KEYS, 'chats'), 2, '目前頁還沒變，軌道已朝目標頁，不回彈回對話頁')
  assert.equal(narrowSwipeTargetKey(w.state, KEYS), 'settings', '分頁列高亮與指示條跟目標頁走')
  assert.equal(narrowTrackIndex(w.state, KEYS, 'settings'), 2, '換頁落地後位置不變，不再跳一次')
  narrowSettleLoop(w.state, f => f())
  assert.equal(w.state.targetIndex, 2, '吸附結束不清除目標：落地慢過吸附時不能先彈回舊頁')
  assert.equal(narrowSwipeLanded(w.state, KEYS, 'chats'), false, '還停在出發頁＝還沒落地，目標留著')
  assert.equal(narrowSwipeLanded(w.state, KEYS, 'settings'), true, '落地才清目標')
  assert.equal(w.state.targetIndex, null)
  assert.equal(narrowSwipeTargetKey(w.state, KEYS), '')
  assert.equal(narrowTrackIndex(w.state, KEYS, 'settings'), 2)
})

test('#5363 繞圈換頁未落地：接回來的那頁留著不撤走；沒拖夠不記目標、照舊回彈', () => {
  const w = build({ current: 'partners' })
  drag(w, 250, 400)
  assert.deepEqual(w.picked, ['notice'])
  assert.equal(narrowTrackIndex(w.state, KEYS, 'partners'), -1)
  assert.equal(narrowSwipeTargetKey(w.state, KEYS), 'notice')
  assert.deepEqual(KEYS.map(k => narrowPageOffset(w.state, KEYS, 'partners', k)), [0, 0, 0, -4], '換頁未落地前通知頁還搬在左邊，滑過去看得到')
  narrowSettleLoop(w.state, f => f())
  assert.equal(w.state.loopIndex, -1, '吸附先結束、落地未到：繞圈頁不撤走，不露空白')
  assert.deepEqual(KEYS.map(k => narrowPageOffset(w.state, KEYS, 'partners', k)), [0, 0, 0, -4])
  const b = build({ current: 'chats' })
  drag(b, 400, 330, { ms: 600 })
  assert.deepEqual(b.picked, [])
  assert.equal(b.state.targetIndex, null)
  assert.equal(narrowTrackIndex(b.state, KEYS, 'chats'), 1)
})

test('#5363 接線：分頁列亮哪格看目標頁優先於目前頁，軌道與高亮同一拍', () => {
  assert.match(read('pages/list/list.js'), /narrowPhoneCur\(swipeTargetKey\.value \|\| topShown\.value/)
  assert.match(read('pages/list/use-devices-voice.mjs'), /swipeTargetKey = computed\(\(\) => narrowSwipeTargetKey\(swipe, swipeOrder\)\)/)
})

test('#5363 等落地期間再拖一次：鄰頁從眼前那頁（目標頁）算，不是從舊頁算；被別的導航取代就清目標', () => {
  const w = build({ current: 'chats' })
  drag(w, 400, 250)
  assert.deepEqual(w.picked, ['settings'])
  drag(w, 400, 250)
  assert.deepEqual(w.picked, ['settings', 'notice'], '第二拖從設定往左到通知，不重送設定')
  assert.equal(w.state.from, 'settings')
  assert.equal(narrowSwipeLanded(w.state, KEYS, 'partners'), true, '目前頁變成出發與目標以外的頁＝被取代，清目標')
  assert.equal(w.state.targetIndex, null)
  const loop = build({ current: 'notice' })
  drag(loop, 400, 250)
  assert.deepEqual(loop.picked, ['partners'])
  drag(loop, 400, 250)
  assert.deepEqual(loop.picked, ['partners', 'chats'], '繞圈目標再拖一次照樣往下一頁，不超出軌道範圍')
  assert.equal(loop.state.targetIndex, 5, '目標位置不折回軌道內，吸附不長距離掃頁；落地後歸位')
})

test('#5363 第四格有內頁時滑向通知格：分頁列亮內頁格、指示條不跳回第一格', () => {
  const list = read('pages/list/list.js')
  assert.match(list, /swipeTargetKey\.value === 'notice' && !!narrowFourthSt\.fourth/, '目標是通知格且第四格有內頁時，亮的是內頁格')
  assert.match(read('pages/list/list.html'), /\(swipeTargetKey \|\| topShown\) !== 'notice'/, 'inert／aria-hidden 跟目標頁走')
})
