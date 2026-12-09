// #2698 帳號卡左右分欄：共用元件 AsnAccountCard（電腦 split、手機 stack 同一份標記，只差版面類別）。
// 輸入都用真的 rosterView／accountDeviceRows 算出來的資料（和設定頁、手機帳號頁餵給它的一樣），不手造剛好會過的形狀。
// 規格（議題 #2698）：標頭只留信箱、方案、⋯；沒有「開放查詢」「使用中」「額度回報」字樣；「N 天前」在負責回報額度的那台設備旁；
// 標頭與下方之間有分隔線；左欄圓環＋百分比、底下額度名稱與重置時間；右欄一台一列；名稱太長截斷不換行、標籤與鈕完整留著。
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnAccountCard, HOLD_MS, SHOW_MS } from '../../ui/parts/account-card.mjs'
import { DEVICE_ROW_TEXT, LOGIN_LOST_TEXT, SUB_LAPSED_TEXT, accountDeviceRows, accountLoginLost, rosterView } from '../../ui/lib/account/account-roster.mjs'
import { PLAN_UNKNOWN } from '../../ui/lib/account/account-quota.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = Date.parse('2026-12-04T10:00:00Z')
const H = 3600_000
const iso = ms => new Date(ms).toISOString()
const NAMES = { W: '工作機', H: '30家用', F: '40家用', L: '案場二樓辦公室的備用電腦' }
const win = (name, left, resetsInH, readAgoMin, node = 'H') => ({ name, left_pct: left, resets_at: iso(NOW + resetsInH * H), read_at: iso(NOW - readAgoMin * 60_000), read_node: node })
const acctDev = (key, self, mails, current, over = {}) => ({ key, label: NAMES[key], self, kind: '電腦', online: true, hidden: false, removed: false,
  vendors: [{ key: 'claude', label: 'Claude', reported: true, accounts: mails.map(m => ({ email: m, plan: 'max', current: m === current })), switchable: true, switchHint: '' }], ...over })
const MAIL = 'me@x.test'
const devices = (over = {}) => [acctDev('W', true, [MAIL], MAIL, over.W), acctDev('H', false, [MAIL], MAIL, over.H), acctDev('F', false, [MAIL], '', { online: false, ...over.F })]
const rosterOf = (windows, over = {}) => ({ now: iso(NOW), accounts: [{ vendor: 'claude', account: MAIL, plan: 'claude_max', windows, seen_at: iso(NOW - 60_000), seen_node: 'H',
  nodes: [{ node: 'W', current: true, reported_at: iso(NOW) }, { node: 'H', current: true, reported_at: iso(NOW) }], ...over }] })
const cardOf = (windows, over, devs = devices()) => {
  const acct = rosterView(rosterOf(windows, over), { nodeLabel: n => NAMES[n] ?? '', now: NOW }).vendors[0].accounts[0]
  return { vendor: 'claude', acct, rows: accountDeviceRows(devs, 'claude', MAIL, acct.usedOn, { now: NOW }), loginLost: false }
}
const TWO = [win('five_hour', 66, 3, 4), win('weekly', 48, 60, 10)]
const NOT_ON_H = { nodes: [{ node: 'W', current: true, reported_at: iso(NOW) }, { node: 'H', current: false, reported_at: iso(NOW) }] }   // 後台說 H 這台目前不是用這個帳號（才會出現「切換」）
const mount = (props, layout = 'split', slots) => mountComponent(AsnAccountCard, { layout, ...props }, { slots })
const withCard = (props, fn, layout = 'split', slots) => { const m = mount(props, layout, slots); try { return fn(m) } finally { m.unmount() } }

test('#2698 標頭只留信箱、方案；沒有「開放查詢」「使用中」「N 天前」「額度回報」字樣，電腦與手機一樣', () => {
  for (const layout of ['split', 'stack']) withCard(cardOf(TWO), m => {
    const head = m.find('.asn-acct-head')
    assert.equal(head.querySelector('.asn-acct-mail').textContent, MAIL)
    assert.equal(head.querySelector('.asn-acct-plan').textContent, 'Max')
    const text = head.textContent
    for (const w of ['開放查詢', '使用中', '額度回報', '天前', '分鐘前', '小時前']) assert.ok(!text.includes(w), `${layout} 標頭不該有「${w}」`)
    assert.ok(!m.container.textContent.includes('開放查詢') && !m.container.textContent.includes(DEVICE_ROW_TEXT.current + '額度'), '整張卡也沒有')
    assert.ok(!m.container.textContent.includes('額度回報'), '整張卡沒有「額度回報」字樣')
  }, layout)
})

test('#2698 沒有回報方案時寫「方案未知」（電腦與手機同一份）；訂閱失效時標頭是紅色標籤、不放方案', () => {
  const noPlan = cardOf(TWO, { plan: '' })
  withCard(noPlan, m => assert.equal(m.find('.asn-acct-plan').textContent, PLAN_UNKNOWN))
  const lapsed = cardOf(TWO, { nodes: [{ node: 'W', current: true, sub_state: 'lapsed' }, { node: 'H', current: true, sub_state: 'lapsed' }] })
  withCard(lapsed, m => {
    assert.equal(m.find('.asn-acct-head .asn-tag-fail').textContent, SUB_LAPSED_TEXT.tag)
    assert.equal(m.find('.asn-acct-plan'), null)
  })
})

test('#2698 標頭右端的「⋯」是插槽（電腦放選單、手機沒有就不留空位）；標頭與下方之間有分隔線的元素', () => {
  withCard(cardOf(TWO), m => assert.equal(m.findAll('.asn-acct-tags > *').length, 1, '沒有選單時標頭右端只有方案'), 'stack')
  withCard(cardOf(TWO), m => {
    assert.ok(m.find('.asn-acct-tags .menu-slot'), '電腦的 ⋯ 放在標頭右端')
    assert.ok(m.find('.asn-acct-head + .asn-acct-body'), '標頭後面緊接下方（圓環＋設備列）；分隔線由標頭下緣畫（樣式測試確認）')
  }, 'split', { menu: () => globalThis.Vue.h('button', { class: 'menu-slot' }, '⋯') })
})

test('#2698 登入失效：標頭多一個「登入已失效」標籤；灰色虛線圈寫「額度暫時看不到」', () => {
  const base = cardOf(TWO)
  withCard({ ...base, loginLost: true }, m => {
    assert.equal(m.find('.asn-acct-head .asn-acct-lost').textContent, LOGIN_LOST_TEXT.tag)
    assert.ok(m.find('.asn-acct-quota .asn-ring.is-blank'))
    assert.ok(m.find('.asn-acct-quota').textContent.includes(LOGIN_LOST_TEXT.quota))
    assert.equal(m.find('.asn-acct-quota .asn-acct-five'), null, '失效時不畫橫條')
  })
})

test('#2698 左欄：兩種額度時圓環是每週（數字、剩餘文字替代）、底下額度名稱與重置時間，再下面是 5 小時橫條且橫條只佔 80% 寬', () => {
  withCard(cardOf(TWO), m => {
    const ring = m.find('.asn-acct-quota .asn-ring')
    assert.ok(ring.classList.contains('lv-ok'))
    assert.equal(ring.querySelector('.asn-ring-num').textContent.replace(/\s/g, ''), '48%')
    assert.equal(ring.getAttribute('role'), 'img')
    assert.equal(ring.getAttribute('aria-label'), '每週剩餘 48%')
    assert.equal(m.find('.asn-acct-qname').textContent, '每週')
    assert.match(m.find('.asn-acct-quota > .asn-acct-qreset').textContent, /重置$/)
    const five = m.find('.asn-acct-five')
    assert.ok(five, '有 5 小時橫條')
    assert.match(five.querySelector('.asn-acct-five-top').textContent.replace(/\s/g, ''), /^5小時66%$/)
    const track = five.querySelector('.asn-acct-five-track')
    assert.equal(track.getAttribute('role'), 'progressbar')
    assert.equal(track.getAttribute('aria-valuenow'), '66')
    assert.equal(track.getAttribute('aria-label'), '5 小時剩餘 66%')
    assert.equal(track.querySelector('.asn-acct-five-fill').style.width, '66%')
    assert.match(five.querySelector('.asn-acct-qreset').textContent, /重置$/)
    assert.deepEqual([...five.children].map(c => c.className.split(' ')[0]), ['asn-acct-five-top', 'asn-acct-five-track', 'asn-acct-qreset'], '上一行字、橫條、重置時間（橫條在中間）')
  })
})

test('#2698 剩不到三成橘、不到一成紅：圓環與橫條各自換色，數字照寫', () => {
  withCard(cardOf([win('five_hour', 8, 3, 4), win('weekly', 25, 60, 10)]), m => {
    assert.ok(m.find('.asn-acct-quota .asn-ring').classList.contains('lv-mid'))
    assert.ok(m.find('.asn-acct-five').classList.contains('lv-low'))
    assert.match(m.find('.asn-acct-quota .asn-ring-num').textContent, /25/)
    assert.match(m.find('.asn-acct-five-top').textContent, /8%/)
  })
  withCard(cardOf([win('weekly', 3, 60, 10)]), m => {
    assert.ok(m.find('.asn-ring').classList.contains('lv-low'))
    assert.match(m.find('.asn-ring-num').textContent, /3/)
  })
})

test('#2698 只有一種額度：沒有橫條、也不留空位（左欄裡沒有 5 小時那一塊）', () => {
  withCard(cardOf([win('w43200', 92, 70, 4)]), m => {
    assert.equal(m.find('.asn-acct-qname').textContent, '30 天')
    assert.equal(m.find('.asn-acct-five'), null)
    assert.equal(m.findAll('.asn-acct-quota > *').length, 3, '只有圓環、額度名稱、重置時間')
  })
})

test('#2698 已重置待更新、讀不到額度：灰色虛線圈（不隱藏），中間「—」，底下寫原因', () => {
  withCard(cardOf([win('weekly', 48, -1, 10), win('five_hour', 66, -2, 10)]), m => {
    const ring = m.find('.asn-ring')
    assert.ok(ring.classList.contains('is-blank'))
    assert.equal(ring.querySelector('.asn-ring-num').textContent, '—')
    assert.equal(m.find('.asn-acct-qname').textContent, '已重置')
    assert.equal(m.find('.asn-acct-quota > .asn-acct-qreset').textContent, '待更新')
    assert.ok(ring.getAttribute('aria-label').includes('已重置'), '文字替代也不是空的')
  })
  withCard(cardOf([]), m => {
    assert.ok(m.find('.asn-ring.is-blank'), '後台有帳號卻沒有額度窗：也畫灰圈，不是整塊消失')
    assert.ok(m.find('.asn-acct-quota').textContent.includes('額度讀不到'))
  })
})

test('#2698 5 小時那條被拿掉時，左欄底下仍有那行灰字說明', () => {
  withCard(cardOf([win('five_hour', 66, 3, 200), win('weekly', 48, 60, 5)]), m => {
    assert.ok(m.find('.asn-acct-fivegone').textContent.length > 0)
    assert.equal(m.find('.asn-acct-five'), null)
  })
})

test('#2698 過舊的額度：左欄整塊淡化（is-stale），不另寫「舊資料」字樣', () => {
  withCard(cardOf([win('weekly', 48, 60, 24 * 60)]), m => {
    assert.ok(m.find('.asn-acct-quota').classList.contains('is-stale'))
    assert.ok(!m.container.textContent.includes('舊資料'))
  })
})

test('#2698 右欄一台一列：設備名、鈕靠這一列右端；使用中／切換／離線中的字與狀態照原本', () => {
  withCard(cardOf(TWO), m => {
    const rows = m.findAll('.asn-acct-dev')
    assert.deepEqual(rows.map(r => r.querySelector('.asn-acct-devlabel').textContent), ['工作機', '30家用', '40家用'])
    assert.deepEqual(rows.map(r => r.querySelector('.dv-devbtn').textContent.trim()), ['使用中', '使用中', '離線中'])
    const [a, b, c] = rows.map(r => r.querySelector('.dv-devbtn'))
    assert.ok(a.classList.contains('st-current') && a.disabled)
    assert.ok(c.classList.contains('st-blocked') && c.disabled)
    assert.ok(b.classList.contains('fixed'), '鈕是設備列的固定尺寸（電腦 92、手機 100）')
    assert.equal(m.find('.asn-acct-devs').getAttribute('role'), 'group')
  })
})

test('#2698 「N 天前」只出現在負責回報額度的那台設備旁（取代原本的「額度回報」標籤）；標頭沒有', () => {
  withCard(cardOf(TWO), m => {
    const ages = m.findAll('.asn-acct-age')
    assert.equal(ages.length, 1, '只有一台設備旁有')
    const row = ages[0].closest('.asn-acct-dev')
    assert.equal(row.querySelector('.asn-acct-devlabel').textContent, '30家用')
    assert.match(ages[0].textContent, /^\d+ 分鐘前$/)
    assert.equal(m.find('.asn-acct-head .asn-acct-age'), null)
    assert.ok(!m.container.textContent.includes('額度回報' + ''), '不再出現「額度回報」字樣（提示文字是「額度回報時間」，只在停住／長按時才出現）')
  })
})

test('#2698 停住（電腦）或長按（手機）「N 天前」時顯示「額度回報時間」；離開或放開就收起', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })   // 用假的計時器推進時間，不真的睡著等
  const m = mount(cardOf(TWO))
  try {
    const age = m.find('.asn-acct-age')
    assert.equal(m.find('.asn-acct-bubble'), null, '平常不顯示')
    assert.equal(DEVICE_ROW_TEXT.readTip, '額度回報時間')
    assert.ok(age.getAttribute('aria-label').includes(DEVICE_ROW_TEXT.readTip), '讀屏也唸得到')
    await m.trigger(age, 'focus')
    assert.equal(m.find('.asn-acct-bubble').textContent, '額度回報時間', '鍵盤聚焦也看得到')
    await m.trigger(age, 'blur')
    assert.equal(m.find('.asn-acct-bubble'), null)
    // 滑鼠停住：要停一下才出現（滑過去不閃一下）
    await m.trigger(age, 'pointerenter', { pointerType: 'mouse' })
    assert.equal(m.find('.asn-acct-bubble'), null, '剛進入還沒到停住的時間')
    mock.timers.tick(HOLD_MS - 1); await m.nextTick()
    assert.equal(m.find('.asn-acct-bubble'), null, '差一點點還不顯示')
    mock.timers.tick(1); await m.nextTick()
    assert.equal(m.find('.asn-acct-bubble')?.textContent, '額度回報時間', '停住夠久就顯示')
    await m.trigger(age, 'pointerleave', { pointerType: 'mouse' })
    assert.equal(m.find('.asn-acct-bubble'), null, '移開就收起')
    // 滑鼠滑過去就離開：不會顯示
    await m.trigger(age, 'pointerenter', { pointerType: 'mouse' })
    await m.trigger(age, 'pointerleave', { pointerType: 'mouse' })
    mock.timers.tick(HOLD_MS * 2); await m.nextTick()
    assert.equal(m.find('.asn-acct-bubble'), null, '滑過去不閃一下')
    // 手指長按
    await m.trigger(age, 'pointerdown', { pointerType: 'touch' })
    assert.equal(m.find('.asn-acct-bubble'), null, '剛按下還不算長按')
    mock.timers.tick(HOLD_MS); await m.nextTick()
    assert.equal(m.find('.asn-acct-bubble')?.textContent, '額度回報時間', '長按夠久就顯示')
    mock.timers.tick(SHOW_MS); await m.nextTick()
    assert.equal(m.find('.asn-acct-bubble'), null, '顯示一陣子自己收起（手指放開後不用再點一次）')
    // 短按（沒到長按時間就放開）不會顯示
    await m.trigger(age, 'pointerdown', { pointerType: 'touch' })
    await m.trigger(age, 'pointerup', { pointerType: 'touch' })
    mock.timers.tick(HOLD_MS * 2); await m.nextTick()
    assert.equal(m.find('.asn-acct-bubble'), null, '短按放開後不顯示')
  } finally { m.unmount(); mock.timers.reset() }
})

test('#2698 設備名稱太長：名稱放進可截斷的元素（不換行），同一列的標籤與鈕留在截斷元素外面', () => {
  const devs = [acctDev('W', true, [MAIL], MAIL), acctDev('L', false, [MAIL], '')]
  const props = cardOf([win('weekly', 48, 60, 10, 'L')], { nodes: [{ node: 'W', current: true }, { node: 'L', current: false }], seen_node: 'L' }, devs)
  for (const layout of ['split', 'stack']) withCard(props, m => {
    const row = m.findAll('.asn-acct-dev').find(r => r.textContent.includes(NAMES.L))
    const label = row.querySelector('.asn-acct-devlabel')
    assert.equal(label.textContent, NAMES.L, '名字整句都在（用樣式截斷，不是剪字）')
    assert.ok(!label.contains(row.querySelector('.asn-acct-age')) && !label.contains(row.querySelector('.dv-devbtn')), '標籤與鈕不在會被截的元素裡')
    assert.ok(row.querySelector('.asn-acct-age'), '標籤在')
    assert.ok(row.querySelector('.dv-devbtn'), '鈕在')
  }, layout)
})

test('#2698 離線設備列：只有「離線中」鈕（不能按），設備名下方沒有原因行', () => {
  withCard(cardOf(TWO), m => {
    const off = m.findAll('.asn-acct-dev').find(r => r.textContent.includes('40家用'))
    assert.equal(off.querySelector('.dv-devbtn').textContent.trim(), DEVICE_ROW_TEXT.offline)
    assert.equal(off.querySelector('.asn-acct-reason'), null)
  })
})

test('#2698 按「切換」送出 switch（帶那一列），按「重新登入」送出 relogin；使用中與忙碌時按不動', async () => {
  const devs = devices({ H: { vendors: [{ key: 'claude', label: 'Claude', reported: true, switchable: true, switchHint: '', accounts: [{ email: MAIL, plan: 'max', current: false }, { email: 'o@x.test', plan: 'max', current: true }] }] } })
  const props = cardOf(TWO, NOT_ON_H, devs)
  const m = mount({ ...props, busy: false })
  try {
    const btn = m.findAll('.dv-devbtn').find(b => b.textContent.trim() === '切換')
    assert.ok(btn, '有一台可以切換')
    await m.trigger(btn, 'click')
    const sw = m.emitted('switch')
    assert.equal(sw.length, 1)
    assert.equal(sw[0][0].node, 'H')
  } finally { m.unmount() }
  const busy = mount({ ...props, busy: true })
  try {
    const btn = busy.findAll('.dv-devbtn').find(b => b.textContent.trim() === '切換')
    assert.ok(btn.disabled, '有動作進行中時不能再按')
  } finally { busy.unmount() }
  const lostDev = devices({ H: { vendors: [{ key: 'claude', label: 'Claude', reported: true, switchable: true, switchHint: '', relogin: { kind: 'remote' }, accounts: [{ email: MAIL, plan: 'max', current: false, loginFailed: true }] }] } })
  const lostRows = accountDeviceRows(lostDev, 'claude', MAIL, [])
  assert.ok(accountLoginLost(lostRows))
  const r = mount({ ...props, rows: lostRows, loginLost: true, reloginDisabled: () => false })
  try {
    const rb = r.findAll('.dv-devbtn').find(b => b.textContent.trim() === LOGIN_LOST_TEXT.button)
    assert.ok(rb, '登入失效的那一列有「重新登入」')
    assert.ok(rb.classList.contains('st-relogin'))
    await r.trigger(rb, 'click')
    assert.equal(r.emitted('relogin')[0][0].node, 'H')
  } finally { r.unmount() }
})

test('#2698 設備列的結果與原因：結果行在那一列下方原位顯示；同一份字', () => {
  const props = { ...cardOf(TWO), resultOf: node => (node === 'H' ? { phase: 'fail', text: '切換沒有成功，請稍後再試' } : null) }
  withCard(props, m => {
    const res = m.find('.dv-devres')
    assert.equal(res.textContent, '切換沒有成功，請稍後再試')
    assert.equal(res.getAttribute('role'), 'status')
    assert.ok(res.classList.contains('fail'))
  })
  const idle = [{ key: 'claude', label: 'Claude', reported: true, switchable: true, switchHint: '', accounts: [{ email: MAIL, plan: 'max', current: false }, { email: 'o@x.test', plan: 'max', current: true }] }]
  const phone = cardOf(TWO, NOT_ON_H, devices({ H: { kind: '手機', vendors: idle } }))
  withCard(phone, m => assert.ok(m.find('.asn-acct-reason').textContent.includes('手機不能切換帳號')), 'stack')
})

test('#2698 版面類別跟著 layout：電腦 is-split、手機 is-stack；其餘標記完全相同', () => {
  const html = layout => withCard(cardOf(TWO), m => m.container.innerHTML.replace(/is-(split|stack)/g, 'is-X').replace(/<!--[\s\S]*?-->/g, ''), layout)
  withCard(cardOf(TWO), m => assert.ok(m.find('li.asn-acct.is-split')), 'split')
  withCard(cardOf(TWO), m => assert.ok(m.find('li.asn-acct.is-stack')), 'stack')
  assert.equal(html('split'), html('stack'), '兩種版面的標記逐字相同（一份畫面，只換樣式）')
})

test('#2698 卡片識別與狀態照舊（給截圖與冒煙探測用）', () => {
  withCard(cardOf(TWO), m => {
    const li = m.find('li.asn-acct')
    assert.equal(li.getAttribute('data-acct-card'), `claude|${MAIL}`)
    assert.equal(li.getAttribute('data-status'), 'normal')
  })
  withCard({ ...cardOf(TWO), loginLost: true }, m => assert.equal(m.find('li.asn-acct').getAttribute('data-status'), 'lost'))
})

// ---- #3196 某台電腦額度讀不到：那一台的設備列多一行白話原因與最後成功時間，恢復後自動消失 ----
const FAIL_H = { nodes: [{ node: 'W', current: true, reported_at: iso(NOW) }, { node: 'H', current: true, reported_at: iso(NOW), quota_fail: 'rate_limited', quota_ok_at: iso(NOW - 2 * H) }] }
const FAIL_NOTE = '額度暫時讀不到（查詢太頻繁，會自動重試），最後成功讀到是 2 小時前'
const noteRows = m => m.findAll('.asn-acct-devrow').filter(r => r.querySelector('.asn-acct-quotafail'))

test('#3196 只有回報了問題的那一列有說明：一般小字（不是紅字、不是狀態框），在名稱與鈕那一行的下面；電腦與手機標記逐字相同', () => {
  for (const layout of ['split', 'stack']) withCard(cardOf(TWO, FAIL_H), m => {
    const notes = m.findAll('.asn-acct-quotafail')
    assert.equal(notes.length, 1, `${layout}：只有 H 這一列`)
    assert.equal(notes[0].textContent, FAIL_NOTE)
    const row = notes[0].closest('.asn-acct-devrow')
    assert.equal(row.querySelector('.asn-acct-devlabel').textContent, '30家用')
    assert.ok(notes[0].previousElementSibling.classList.contains('asn-acct-dev'), '緊接在「名稱＋鈕」那一行後面，不擠進名稱欄')
    assert.ok(notes[0].parentElement === row, '說明是設備列的直接子元素')   // 不用 assert.equal 比元素：失敗時 node 會把整個 DOM 印出來，吃掉幾十 GB 記憶體
    assert.equal(notes[0].getAttribute('class'), 'asn-acct-quotafail', '一般說明：不帶紅字（autostart-blocked）、失敗色（fail）等 class')
    assert.equal(notes[0].getAttribute('role'), null, '不是狀態框、不會被讀屏當成即時通知')
    const w = m.findAll('.asn-acct-devrow').find(r => r.textContent.includes('工作機'))
    assert.ok(!w.querySelector('.asn-acct-quotafail'), '沒有問題的那台完全沒有')
    assert.ok(row.querySelector('.dv-devbtn'), '那一列的鈕還在')
  }, layout)
  const html = layout => withCard(cardOf(TWO, FAIL_H), m => m.container.innerHTML.replace(/is-(split|stack)/g, 'is-X').replace(/<!--[\s\S]*?-->/g, ''), layout)
  assert.equal(html('split'), html('stack'))
})

test('#3196 恢復（後台不再帶 quota_fail）：說明整行消失，卡片其餘部分與沒出過問題時一模一樣', () => {
  const clean = { nodes: FAIL_H.nodes.map(({ node, current, reported_at }) => ({ node, current, reported_at })) }
  const shown = withCard(cardOf(TWO, FAIL_H), m => m.container.innerHTML.replace(/<!--[\s\S]*?-->/g, ''))
  const healed = withCard(cardOf(TWO, clean), m => m.container.innerHTML.replace(/<!--[\s\S]*?-->/g, ''))
  const never = withCard(cardOf(TWO), m => m.container.innerHTML.replace(/<!--[\s\S]*?-->/g, ''))
  assert.ok(shown.includes('asn-acct-quotafail'))
  assert.ok(!healed.includes('asn-acct-quotafail') && !healed.includes('額度暫時讀不到'))
  assert.equal(healed, never, '恢復後的標記與從沒出過問題時逐字相同')
  assert.equal(shown.replace(/<small class="asn-acct-quotafail">[^<]*<\/small>/, ''), never, '出問題時只多了那一行，其餘不動')
})

test('#3196 額度只標最後讀到的那台：另一台出問題，「N 天前」小標籤還在原來那台，沒有搬家', () => {
  withCard(cardOf(TWO, FAIL_H), m => {
    const ages = m.findAll('.asn-acct-age')
    assert.equal(ages.length, 1)
    assert.equal(ages[0].closest('.asn-acct-dev').querySelector('.asn-acct-devlabel').textContent, '30家用', 'TWO 的額度是 H 讀的，H 自己讀不到時照舊標在 H')
  })
  const onW = { nodes: [{ node: 'W', current: true, reported_at: iso(NOW), quota_fail: 'timeout' }, { node: 'H', current: true, reported_at: iso(NOW) }] }
  withCard(cardOf(TWO, onW), m => {
    assert.equal(m.findAll('.asn-acct-age').length, 1)
    assert.equal(m.find('.asn-acct-age').closest('.asn-acct-dev').querySelector('.asn-acct-devlabel').textContent, '30家用', '出問題的是 W，額度標籤不因此搬到 W')
    assert.equal(noteRows(m).length, 1)
    assert.ok(noteRows(m)[0].textContent.includes('工作機'))
  })
})

test('#3196 離線中的設備列不加說明：後台舊回報說它讀不到也一樣', () => {
  const offline = { nodes: [...FAIL_H.nodes, { node: 'F', current: false, reported_at: iso(NOW - 5 * H), quota_fail: 'timeout', quota_ok_at: iso(NOW - 9 * H) }] }
  withCard(cardOf(TWO, offline), m => {
    const f = m.findAll('.asn-acct-devrow').find(r => r.textContent.includes('40家用'))
    assert.equal(f.querySelector('.dv-devbtn').textContent.trim(), DEVICE_ROW_TEXT.offline, '前提：它是離線中')
    assert.ok(!f.querySelector('.asn-acct-quotafail'), '離線中不加說明')
    assert.equal(noteRows(m).length, 1, '只有 H')
  })
})

test('#3196 這一列已經寫了「登入已失效」：額度的登入過期不再重複寫一遍', () => {
  const lost = devices({ H: { vendors: [{ key: 'claude', label: 'Claude', reported: true, switchable: true, switchHint: '', relogin: { kind: 'remote' }, accounts: [{ email: MAIL, plan: 'max', current: true, loginFailed: true }] }] } })
  const nodes = { nodes: [{ node: 'W', current: true }, { node: 'H', current: true, quota_fail: 'login_expired', quota_ok_at: iso(NOW - H) }] }
  const props = cardOf(TWO, nodes, lost)
  assert.ok(props.rows.find(r => r.node === 'H').loginFailed, '前提：H 這一列登入失效')
  withCard({ ...props, loginLost: true }, m => {
    const row = m.findAll('.asn-acct-devrow').find(r => r.textContent.includes('30家用'))
    assert.equal(row.querySelector('.asn-acct-reason').textContent, LOGIN_LOST_TEXT.row)
    assert.ok(!row.querySelector('.asn-acct-quotafail'), '登入已失效的列不重複寫登入過期')
    assert.ok(!row.textContent.includes('額度暫時讀不到'), '登入已失效的列不另外寫額度讀不到')
    assert.ok(!row.textContent.includes('登入過期'), '也不寫「登入過期」（這張卡上登入失效那句已經講了）')
  })
})

test('#3196 太長的說明在窄螢幕換行、不超出卡片：說明是一個獨立的區塊元素（樣式測試確認會換行）', () => {
  const long = { nodes: [{ node: 'W', current: true }, { node: 'H', current: true, quota_fail: 'rate_limited', quota_ok_at: iso(NOW - 2 * 24 * H) }] }
  for (const layout of ['split', 'stack']) withCard(cardOf(TWO, long), m => {
    assert.equal(m.find('.asn-acct-quotafail').textContent, '額度暫時讀不到（查詢太頻繁，會自動重試），最後成功讀到是 2 天前')
    assert.ok(m.find('.asn-acct-devs').contains(m.find('.asn-acct-quotafail')), '在右欄設備列裡面')
  }, layout)
})
