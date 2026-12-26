import { AT_JS, CHAT_LIST_ROWS_JS, NAME_OF_JS, NO_CHAT_TAB_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS, TOP_TAB_CHAT_JS, TXT_NULLSAFE_JS, VIS_JS, pollJs, realJs } from '../smoke-probe-js.mjs'

const WANT_JS = `const want = ['釘選', '移到專案 ▸', '邀請成員', '加我的另一個 AI', '成員與設定'];`

const COMMON = `
  ${SLEEP_JS}
  ${VIS_JS}
  ${AT_JS}
  ${realJs(500)}
  ${pollJs('waitFor', 60)}
  ${TXT_NULLSAFE_JS}
  // 釘選徽章就是狀態燈（#1729）：顏色要等於這個頭像的狀態色（在線綠、忙碌紅、離線灰），不再是固定的藍色
  const statusColor = name => { const e = document.createElement('i'); e.style.background = 'var(--' + name + ')'; document.body.appendChild(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c };
  const pinWant = dot => { const dp = dot.parentElement.querySelector('.dp'); let st = 'online'; for (const k of ['busy', 'away', 'offline']) if (dp && dp.classList.contains('st-' + k)) st = k; return statusColor(st) };
`

export const chatPinsDeskSource = () => `(async () => {
  try {
  ${COMMON}
  ${TOP_TAB_CHAT_JS}
  ${NO_CHAT_TAB_GUARD_JS}
  await real({ click: at(tab) }, 600);
  ${CHAT_LIST_ROWS_JS}
  ${NAME_OF_JS}
  if (!(await waitFor(() => rows().length >= 3))) return { ok: false, why: '對話分頁要有兩位夥伴加一個群組，實際 ' + rows().length + ' 列' };
  const order0 = rows().map(nameOf);
  if (rows().some(li => li.querySelector('.pin-dot'))) return { ok: false, why: '還沒釘任何對話，不該有徽章' };
  const menu = () => [...document.querySelectorAll('.buddy-menu')].filter(vis).find(m => !m.classList.contains('buddy-subpop'));
  const menuLabels = m => [...m.querySelectorAll('li')].filter(vis).map(li => txt(li));
  const rightClick = async li => { li.scrollIntoView({ block: 'center' }); await sleep(150); const [x, y] = at(li.querySelector('button')); await real({ rightClick: [x, y] }, 600); return await waitFor(() => menu()) };
  const clickMenu = async (m, label) => { const b = [...m.querySelectorAll('button')].find(x => vis(x) && txt(x.querySelector('.mi-t') || x) === label); if (!b) return false; await real({ click: at(b) }, 700); return true };
  // 1. 一對一：對最後一位夥伴按右鍵
  const friendRows = rows().filter(li => !li.classList.contains('room-item'));
  const last = friendRows[friendRows.length - 1];
  const lastName = nameOf(last);
  const m = await rightClick(last);
  if (!m) return { ok: false, why: '對話列按右鍵沒有跳出選單' };
  const labels = menuLabels(m);
  if (!labels[0].includes(lastName)) return { ok: false, why: '選單最上面要是對話名稱 ' + lastName + '，實際：' + labels[0] };
  if (labels[1] !== '釘選') return { ok: false, why: '選單第二項要是「釘選」：' + labels.join('／') };
  if (!(await clickMenu(m, '釘選'))) return { ok: false, why: '找不到「釘選」可以按' };
  await sleep(500);
  const after = rows();
  if (nameOf(after[0]) !== lastName) return { ok: false, why: '釘選後它要排到最上面，實際第一列是 ' + nameOf(after[0]) + '（順序：' + after.map(nameOf).join('、') + '）' };
  const dot = after[0].querySelector('.pin-dot');
  if (!dot) return { ok: false, why: '釘選的那一列頭像沒有圖釘徽章' };
  const dcol = getComputedStyle(dot).backgroundColor;
  if (dcol === 'rgb(47, 127, 224)' || dcol !== pinWant(dot)) return { ok: false, why: '徽章顏色要照狀態（不是藍色）：' + dcol + '，應該是 ' + pinWant(dot) };
  if (after.slice(1).some(li => li.querySelector('.pin-dot'))) return { ok: false, why: '沒釘的列不該有徽章' };
  if (JSON.stringify(after.slice(1).map(nameOf)) !== JSON.stringify(order0.filter(n => n !== lastName))) return { ok: false, why: '其餘的列要維持原本順序' };
  // 2. 取消釘選
  const m2 = await rightClick(after[0]);
  if (!m2) return { ok: false, why: '釘選的列按右鍵沒有跳出選單' };
  if (menuLabels(m2)[1] !== '取消釘選') return { ok: false, why: '已釘選的選單第二項要是「取消釘選」：' + menuLabels(m2).join('／') };
  if (!(await clickMenu(m2, '取消釘選'))) return { ok: false, why: '找不到「取消釘選」可以按' };
  await sleep(500);
  if (JSON.stringify(rows().map(nameOf)) !== JSON.stringify(order0)) return { ok: false, why: '取消釘選後順序要回原狀：' + rows().map(nameOf).join('、') };
  if (rows().some(li => li.querySelector('.pin-dot'))) return { ok: false, why: '取消釘選後還有徽章' };
  // 2b. 最近沒往來的夥伴：在「夥伴」分頁按右鍵釘選，「對話」分頁照樣把它排在最上面（不受近期往來限制）
  const topTab = n => [...document.querySelectorAll('.top-tabs .ttab')].find(t => txt(t).startsWith(n));
  await real({ click: at(topTab('夥伴')) }, 700);
  if (rows().some(li => nameOf(li) === '閒置')) return { ok: false, why: '閒置的夥伴不該出現在對話分頁（沒有近期往來）' };
  const devTab = [...document.querySelectorAll('button.rtab.dev')].filter(vis).find(e => txt(e).startsWith('辦'));
  if (devTab) await real({ click: at(devTab) }, 700);   // 夥伴在「辦公室」那台的分頁
  const idle = await waitFor(() => [...document.querySelectorAll('.list li')].filter(vis).find(li => txt(li.querySelector('.b-nick')) === '閒置'));
  if (!idle) return { ok: false, why: '夥伴分頁找不到「閒置」這位夥伴' };
  const im = await rightClick(idle);
  if (!im) return { ok: false, why: '夥伴分頁按右鍵沒有跳出選單' };
  if (!(await clickMenu(im, '釘選'))) return { ok: false, why: '夥伴分頁的右鍵選單找不到「釘選」' };
  await sleep(400);
  await real({ click: at(topTab('對話')) }, 700);
  const r1 = rows();
  if (nameOf(r1[0]) !== '閒置') return { ok: false, why: '釘選的夥伴沒有往來，也要排在對話分頁最上面，實際第一列是 ' + nameOf(r1[0]) + '（順序：' + r1.map(nameOf).join('、') + '）' };
  if (!r1[0].querySelector('.pin-dot')) return { ok: false, why: '沒有往來的釘選夥伴那一列沒有徽章' };
  const im2 = await rightClick(r1[0]);
  if (!im2 || menuLabels(im2)[1] !== '取消釘選') return { ok: false, why: '這一列的右鍵選單要有「取消釘選」' };
  if (!(await clickMenu(im2, '取消釘選'))) return { ok: false, why: '找不到「取消釘選」可以按' };
  await sleep(500);
  if (rows().some(li => nameOf(li) === '閒置')) return { ok: false, why: '取消釘選後，沒有往來的夥伴要從對話分頁消失' };
  // 3. 群組列：原本沒有右鍵選單
  const room = rows().find(li => li.classList.contains('room-item'));
  if (!room) return { ok: false, why: '對話分頁沒有群組列' };
  const rm = await rightClick(room);
  if (!rm) return { ok: false, why: '群組列按右鍵沒有跳出選單' };
  const rl = menuLabels(rm);
  ${WANT_JS}
  if (!rl[0].includes('測試群') || JSON.stringify(rl.slice(1)) !== JSON.stringify(want)) return { ok: false, why: '群組列選單不對，要是 測試群／' + want.join('／') + '，實際 ' + rl.join('／') };
  if (!(await clickMenu(rm, '釘選'))) return { ok: false, why: '群組列找不到「釘選」' };
  await sleep(500);
  const r2 = rows();
  if (!r2[0].classList.contains('room-item') || !r2[0].querySelector('.pin-dot')) return { ok: false, why: '釘了群組，它要排到最上面並有徽章' };
  ${OK_CATCH_END_JS}`

const ROOM = { id: 'g1', name: '測試群', members: [{ member: 'P~測試機', name: '測試機' }], mine: [{ member: 'P~測試機', unread: 0 }], last_seq: 0, created_at: '2026-10-29T00:00:00Z' }

const desk = (name, skin) => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, munread: true, chatPins: true, ...(skin ? { skin } : {}) }, ready: '#app.win .top-tabs .ttab', probe: { chatPins: 'desk' }, shot: `${name}.png` })

export default {
  key: 'chatPins',
  kind: '對話名單釘選檢查',
  source: () => chatPinsDeskSource(),
  scenarios: [
    desk('list-chat-pins'), desk('list-chat-pins-modern', 'modern'), desk('list-chat-pins-line', 'line'),
  ],
  table: scenario => (scenario.state?.chatPins
    ? { relay_list: { members: [{ id: 'Q', name: '辦公室', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }, { name: '小工', status: 'idle', cwd_label: 'work' }, { name: '閒置', status: 'idle', cwd_label: 'idle' }] }] }, relay_rooms: { rooms: [ROOM] }, relay_room_read: { messages: [] }, android_room_read: { messages: [] }, relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] } }, fallback: null } }
    : undefined),
}
