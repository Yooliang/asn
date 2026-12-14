// 冒煙探測「帳號頁左右分欄」（probe.acctshots，#2698）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 一份假資料把議題裡的每一種畫面都放進去：兩種額度（圓環＋5 小時橫條，紅／橘／綠各一）、只有一種額度（Codex 30 天）、
// 讀不到（灰色虛線圈）、已重置待更新（灰色虛線圈）、名字很長的設備、離線的設備、「N 天前」標籤在讀額度的那台。
// 三套外觀 × 電腦／手機（390 寬）共六張截圖；探測量的是：圓環顏色（各外觀的設計稿值）、橫條 80% 寬置中、標頭分隔線橫貫整張卡、
// 長名字截斷加省略號而「N 天前」和鈕都完整在卡片裡且不互相壓到、標頭沒有「使用中」「開放查詢」、畫面上沒有「額度回報」。
// 探測原始碼是字串，裡面不寫反斜線
import { CATCH_END_JS, SLEEP_JS, VIS_OFFSET_JS, openSettingRowJs } from '../smoke-probe-js.mjs'
import { officeNode, staleNode, toMinute } from '../smoke-roster.mjs'

export const LONG_NAME = '第三會議室旁邊靠窗戶那台很久沒有關機也沒有重新開機過的展示用測試電腦'
// 各外觀圓環的三個顏色（設計稿的值）：綠／橘／紅
const COLORS = {
  aero: { ok: 'rgb(60, 181, 33)', mid: 'rgb(240, 160, 32)', low: 'rgb(217, 48, 43)' },
  modern: { ok: 'rgb(58, 167, 109)', mid: 'rgb(224, 160, 48)', low: 'rgb(196, 70, 61)' },
  line: { ok: 'rgb(31, 157, 85)', mid: 'rgb(224, 160, 48)', low: 'rgb(196, 70, 61)' },
}

export const acctshotsProbeSource = ({ acctshots, skin }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  const mobile = ${JSON.stringify(acctshots)} === 'mobile', open = ${mobileOpen(acctshots)}, want = ${JSON.stringify(COLORS[skin || 'aero'])}, LONG = ${JSON.stringify(LONG_NAME)};
  ${openSettingRowJs()}
  const root = mobile ? '.m-dv-my' : '.dv-my';
  let cards = [];
  for (let i = 0; i < 80; i++) { cards = [...document.querySelectorAll(root + ' .asn-acct')].filter(vis); if (cards.length >= 5) break; await sleep(100) }
  if (cards.length !== 5) return { ok: false, why: '帳號卡應有 5 張，現在 ' + cards.length };
  await sleep(500);
  const card = mail => cards.find(c => (c.querySelector('.asn-acct-mail')?.textContent ?? '').includes(mail));
  const ring = c => c.querySelector('.asn-ring');
  const rgb = e => getComputedStyle(e).stroke;
  const arc = c => c.querySelector('.asn-ring-arc');
  const five = c => c.querySelector('.asn-acct-five');
  const area = document.querySelector(root).getBoundingClientRect();
  // 每張卡：標頭只有信箱／方案／⋯、分隔線橫貫整張卡、圓環有文字替代、沒超出窗格
  for (const c of cards) {
    const k = c.getBoundingClientRect(), head = c.querySelector('.asn-acct-head'), who = c.querySelector('.asn-acct-mail').textContent.trim();
    if (k.right > area.right + 0.5 || k.left < area.left - 0.5) return { ok: false, why: who + ' 的帳號卡超出窗格' };
    if (head.textContent.includes('使用中') || head.textContent.includes('開放查詢') || /[0-9]+ (分鐘|小時|天)前/.test(head.textContent)) return { ok: false, why: who + ' 的標頭不該有「使用中」「開放查詢」「N 天前」：' + head.textContent.trim() };
    const hr = head.getBoundingClientRect();
    if (Math.abs(hr.width - (k.width - 2)) > 1 || getComputedStyle(head).borderBottomWidth === '0px') return { ok: false, why: who + ' 標頭下方的分隔線沒有橫貫整張卡（標頭寬 ' + Math.round(hr.width) + '、卡寬 ' + Math.round(k.width) + '）' };
    const r = ring(c);
    if (!r || r.getAttribute('role') !== 'img' || !(r.getAttribute('aria-label') ?? '').trim()) return { ok: false, why: who + ' 的圓環沒有文字替代' };
    const rr = r.getBoundingClientRect();
    if (Math.abs(rr.width - (mobile ? 68 : 76)) > 0.6) return { ok: false, why: who + ' 的圓環寬 ' + Math.round(rr.width) + '，應為 ' + (mobile ? 68 : 76) };
  }
  // 兩種額度：圓環放每週、5 小時是橫條（寬 80% 置中、字撐滿整格）；剩不到三成橘、不到一成紅、數字照寫
  const a = card('alpha'), b = card('beta');
  if (ring(a).getAttribute('aria-label') !== '每週剩餘 3%' || !ring(a).classList.contains('lv-low') || rgb(arc(a)) !== want.low) return { ok: false, why: 'alpha 的圓環應為紅色的「每週剩餘 3%」：' + ring(a).className + ' ' + rgb(arc(a)) };
  if (!ring(a).textContent.includes('3')) return { ok: false, why: '剩 3% 的圓環中央沒有寫出數字' };
  if (!five(a) || !five(a).classList.contains('lv-ok') || !five(a).textContent.includes('58%') || !five(a).textContent.includes('5 小時')) return { ok: false, why: 'alpha 的 5 小時橫條不對：' + (five(a)?.textContent ?? '沒有') };
  if (ring(b).getAttribute('aria-label') !== '每週剩餘 48%' || !ring(b).classList.contains('lv-ok') || rgb(arc(b)) !== want.ok) return { ok: false, why: 'beta 的圓環應為綠色的「每週剩餘 48%」：' + ring(b).className + ' ' + rgb(arc(b)) };
  if (!five(b).classList.contains('lv-mid') || !five(b).textContent.includes('22%')) return { ok: false, why: 'beta 的 5 小時橫條應為橘色的 22%：' + five(b).className };
  const fill = e => getComputedStyle(e.querySelector('.asn-acct-five-fill')).backgroundColor;
  if (fill(five(a)) !== want.ok || fill(five(b)) !== want.mid) return { ok: false, why: '橫條顏色不對：' + fill(five(a)) + ' ／ ' + fill(five(b)) };
  for (const f of [five(a), five(b)]) {
    const fr = f.getBoundingClientRect(), tr = f.querySelector('.asn-acct-five-track').getBoundingClientRect(), top = f.querySelector('.asn-acct-five-top').getBoundingClientRect();
    if (Math.abs(tr.width / fr.width - 0.8) > 0.02) return { ok: false, why: '橫條寬度占格寬 ' + (tr.width / fr.width).toFixed(2) + '，應為 0.8' };
    if (Math.abs((tr.left + tr.width / 2) - (fr.left + fr.width / 2)) > 1.5) return { ok: false, why: '橫條沒有置中' };
    if (Math.abs(top.width - fr.width) > 1) return { ok: false, why: '「5 小時」那一行沒有撐滿整格' };
  }
  // 只有一種額度（Codex 30 天）：圓環放它、沒有橫條也不留空位；讀不到、已重置：灰色虛線圈（不隱藏）
  const e = card('epsilon');
  if (ring(e).getAttribute('aria-label') !== '30 天剩餘 92%' || five(e) || e.querySelector('.asn-acct-fivegone')) return { ok: false, why: 'epsilon 只有一種額度，應是「30 天剩餘 92%」、沒有橫條：' + ring(e).getAttribute('aria-label') };
  for (const [mail, why] of [['gamma', '讀不到'], ['delta', '已重置']]) {
    const c = card(mail), r = ring(c);
    if (!r.classList.contains('is-blank') || r.textContent.trim() !== '—' || five(c)) return { ok: false, why: mail + '（' + why + '）應是灰色虛線圈、中央寫「—」、沒有橫條：' + r.className + '「' + r.textContent.trim() + '」' };
    if (getComputedStyle(r.querySelector('.asn-ring-track')).strokeDasharray === 'none') return { ok: false, why: mail + ' 的圈不是虛線' };
    if (!c.querySelector('.asn-acct-quota').textContent.replace('—', '').trim()) return { ok: false, why: mail + ' 圈子底下沒有寫原因' };
  }
  if (!card('delta').textContent.includes('已重置')) return { ok: false, why: 'delta 沒寫「已重置」' };
  // 設備列：一台一列、鈕在右端、「N 天前」在讀額度的那台、離線的是「離線中」、名字太長截斷加省略號
  const rowOf = (c, name) => [...c.querySelectorAll('.asn-acct-devrow')].find(r => r.querySelector('.asn-acct-devlabel').textContent.includes(name));
  const longRow = rowOf(a, LONG.slice(0, 8));
  if (!longRow) return { ok: false, why: 'alpha 卡上找不到名字很長的那台' };
  const label = longRow.querySelector('.asn-acct-devlabel'), age = longRow.querySelector('.asn-acct-age'), btn = longRow.querySelector('.dv-devbtn'), k = a.getBoundingClientRect();
  if (!label.textContent.includes(LONG)) return { ok: false, why: '長名字的文字被改掉了（應完整留在標記裡、用省略號顯示）' };
  if (getComputedStyle(label).textOverflow !== 'ellipsis' || getComputedStyle(label).whiteSpace !== 'nowrap') return { ok: false, why: '長名字不是「不換行、截斷加省略號」' };
  if (mobile && label.scrollWidth <= label.clientWidth) return { ok: false, why: '手機上名字這麼長應該被截斷（加省略號）' };
  if (!age || !/^[0-9]+ (分鐘|小時|天)前$/.test(age.textContent.trim())) return { ok: false, why: '讀額度的那台沒有「N 天前」標籤：' + (age?.textContent ?? '沒有') };
  const boxes = [label, age, btn].map(x => x.getBoundingClientRect());
  for (const r of boxes) if (r.right > k.right + 0.5 || r.left < k.left - 0.5) return { ok: false, why: '長名字那列有東西超出帳號卡' };
  const hit = (p, q) => p.left < q.right - 0.5 && q.left < p.right - 0.5 && p.top < q.bottom - 0.5 && q.top < p.bottom - 0.5;
  if (hit(boxes[0], boxes[1]) || hit(boxes[0], boxes[2]) || hit(boxes[1], boxes[2])) return { ok: false, why: '長名字、「N 天前」、鈕互相重疊' };
  if (age.scrollWidth > age.clientWidth + 1 || btn.scrollWidth > btn.clientWidth + 1) return { ok: false, why: '「N 天前」或鈕的字被切' };
  const off = rowOf(b, '書房電腦');
  if (!off || off.querySelector('.dv-devbtn').textContent.trim() !== '離線中') return { ok: false, why: '離線的書房電腦那一列應是「離線中」：' + (off?.textContent ?? '沒有這一列') };
  if (document.querySelector(root).textContent.includes('額度回報')) return { ok: false, why: '畫面上不該再有「額度回報」' };
  return { ok: true, why: (mobile ? '手機' : '電腦') + '：5 張卡，圓環與橫條的顏色、80% 寬、長名字截斷、離線中、N 天前都對' };
  ${CATCH_END_JS}`

// 手機要先從設定點進「帳號」；電腦直接就在頁上
const mobileOpen = acctshots => JSON.stringify(acctshots === 'mobile' ? '帳號' : '')

// 手機寬：復古 Aero 用 390（設計稿的寬度；ui-shots 本來就有這一組）；現代、LINE 用 412——
// 多開 390 寬的現代、LINE 兩組，會讓 ui-shots 的 --limit 60 輪替擠掉設定頁情境（ui-shots-diff.test.mjs 的「設定頁至少 8 個」）。390 寬的現代、LINE 截圖用 smoke 工具臨時改寬度拍
const MOBILE_WIDTH = { aero: 390, modern: 412, line: 412 }
const SKINS = [['aero', ''], ['modern', 'modern'], ['line', 'line']]
const scenarios = SKINS.flatMap(([name, skin]) => [
  { name: `acct-shot-${name}-desktop`, page: 'pages/list/list.html', width: 1100, height: 1500, state: { signedIn: true, devicesPage: true, localAcct: true, roster: true, acctshots: 'desktop', ...(skin ? { skin } : {}) }, ready: '#app.win .dv-my .asn-acct', probe: { acctshots: 'desktop', skin: name }, shot: `acct-${name}-desktop.png` },
  { name: `acct-shot-${name}-mobile`, page: 'pages/m/m.html', width: MOBILE_WIDTH[name], height: 1900, state: { signedIn: true, mnoself: 'android', acctshots: 'mobile', ...(skin ? { skin } : {}) }, ready: '#app.m .m-row-btn', probe: { acctshots: 'mobile', skin: name }, shot: `acct-${name}-mobile.png` },
])

// 這份假資料的帳號：alpha（每週 3% 紅＋5 小時 58% 綠，長名字那台讀的）、beta（每週 48% 綠＋5 小時 22% 橘，辦公室讀的）、
// gamma（讀不到額度）、delta（兩條都已重置、等下次回報）、Codex 的 epsilon（只有 30 天這一條）
const acctRow = (vendor, account, plan, seenNode, readAt, nodes, windows) => ({ vendor, account, plan, seen_at: readAt, seen_node: seenNode, nodes, windows })
const node = (id, readAt, current = false) => ({ node: id, current, reported_at: readAt })
const win = (now, name, pct, aheadMs, readAt, readNode) => ({ name, left_pct: pct, resets_at: toMinute(now + aheadMs), read_at: readAt, read_node: readNode })

export const acctshotsRoster = (now = Date.now()) => {
  const hour = toMinute(now - 12 * 60_000), min10 = toMinute(now - 10 * 60_000), old = toMinute(now - 5 * 24 * 3600_000), min4 = toMinute(now - 4 * 60_000)
  const all = at => [node('Q', at), node('R', at), node('S', at)]
  const us = [node('Q', min10, true), node('R', min10), node('S', min10)]
  return {
    now: toMinute(now),
    accounts: [
      acctRow('claude', 'alpha@example.com', 'claude_max', 'S', hour, all(hour), [win(now, 'five_hour', 58, 3 * 3600_000, hour, 'S'), win(now, 'weekly', 3, 2 * 24 * 3600_000, hour, 'S')]),
      acctRow('claude', 'beta@example.com', 'claude_max', 'Q', min10, us, [win(now, 'five_hour', 22, 2 * 3600_000, min10, 'Q'), win(now, 'weekly', 48, 3 * 24 * 3600_000, min10, 'Q')]),
      acctRow('claude', 'gamma@example.com', 'claude_max', 'Q', min10, all(min10), []),
      acctRow('claude', 'delta@example.com', 'claude_max', 'Q', old, all(old), [win(now, 'five_hour', 60, -4 * 24 * 3600_000, old, 'Q'), win(now, 'weekly', 35, -2 * 24 * 3600_000, old, 'Q')]),
      acctRow('codex', 'epsilon@example.com', 'plus', 'Q', min4, [node('Q', min4, true)], [win(now, 'w43200', 92, 6 * 24 * 3600_000, min4, 'Q')]),
    ],
  }
}

// 電腦版的設備列看「後台說這台用過這個帳號」（夥伴沒有 engine＝設備樹裡沒有 Claude 的登入資料）；離線＝夥伴標 online: false
const members = () => [
  { id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] },
  { id: 'R', name: '書房電腦', agents: [{ name: 'demo', status: 'idle', online: false, cwd_label: 'demo' }] },
  { id: 'S', name: LONG_NAME, agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] },
]

export default {
  key: 'acctshots',
  kind: '帳號頁左右分欄檢查',
  source: probe => acctshotsProbeSource(probe),
  scenarios,
  table: (scenario, t) => {
    const kind = scenario.state?.acctshots
    if (!kind) return undefined
    const now = Date.now(), roster = acctshotsRoster(now)
    if (kind === 'desktop') {
      return { acct_roster: roster, relay_list: { members: members() }, claude_accounts_list: [{ email: 'beta@example.com', plan: 'claude_max', current: true }] }
    }
    const read = toMinute(now - 5 * 60_000)
    const acct = (email, current = false) => ({ vendor: 'claude', email, plan: 'claude_max', current })
    const four = cur => ['alpha', 'beta', 'gamma', 'delta'].map(n => acct(n + '@example.com', n === cur))
    const list = { by: 'node', values: { Q: { ...officeNode(now), accounts: four('beta') }, S: { asn_online: true, reported_at: read, accounts: four('alpha') }, R: { ...staleNode(now), accounts: four('') } }, fallback: null }
    return { android_acct_roster: roster, android_acct_list: list, relay_list: { members: members() } }
  },
}
