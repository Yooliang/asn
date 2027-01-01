import { CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, pollJs } from '../smoke-probe-js.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'

const PID = n => 'p_' + String(n).padStart(20, '0')
const HUMAN = 'x:00000000-0000-4000-8000-000000000101'
const LONG_AI = '財務報表自動彙整與跨部門對帳小幫手第一號機'
const LONG_OTHER = 'nightly-regression-build-runner-for-payments-service'
const TWINS = ['每日營收報表整理助理甲', '每日營收報表整理助理乙', '每日營收報表整理助理丙']
const QUOTED = '第三季的報表請先核對再送出去給財務那邊，核對完回一聲'
const at = n => `2026-11-13T01:${String(n).padStart(2, '0')}:00Z`

export const ROOM_NARROW_ROOM = {
  id: 'g1', name: '第四季專案', is_host: true, last_seq: 9, created_at: '2026-10-29T00:00:00Z', mine: [{ member: '~u:me', unread: 0 }],
  members: [
    { key: '~u:me', name: '小明', member_kind: 'human', kind: 'human', role: 'owner', host: true, mine: true },
    { key: HUMAN, name: '阿華', member_kind: 'human', kind: 'human', mine: false },
    { key: 'P~審稿', name: LONG_AI, member_kind: 'ai', kind: 'window', mine: true, engine: 'gemini', online: false, partner_id: PID(2) },
    { key: 'x:r2aaaa01', name: LONG_OTHER, member_kind: 'ai', kind: 'ai', mine: false, engine: 'gpt', online: false },
    { key: 'x:r2aaaa02', name: '小寶', member_kind: 'ai', kind: 'ai', mine: false, engine: 'gpt', online: false },
  ],
}
export const ROOM_NARROW_MSGS = [
  ...Array.from({ length: 6 }, (_, i) => ({ seq: i + 1, from: HUMAN, from_name: '阿華', from_kind: 'human', relation: 'other', at: at(i), body: `第 ${i + 1} 件事先記下來。\n這件要等財務回覆。\n回覆了再往下做。` })),
  { seq: 7, from: HUMAN, from_name: '阿華', from_kind: 'human', relation: 'other', at: at(7), body: '看過了', reply_to: { seq: 1, from: 'x:r2aaaa01', from_label: LONG_OTHER, excerpt: QUOTED } },
  { seq: 8, from: HUMAN, from_name: '阿華', from_kind: 'human', relation: 'other', at: at(8), body: '這則也看過了', reply_to: { seq: 2, from: 'x:r2aaaa02', from_label: '小寶', excerpt: QUOTED } },
  { seq: 9, from: HUMAN, from_name: '阿華', from_kind: 'human', relation: 'other', at: at(9), body: '最後一則' },
]
const CARD_NOTES = { notes: [{ key: HUMAN, cards: [{ partner_id: PID(1), ai: 'P~財務', name: '財務', ask: 3, exec: 0 }, { partner_id: PID(2), ai: 'P~審稿', name: LONG_AI, ask: 10000, exec: 2 }] }] }
const MEMBERS = [
  { id: 'P', name: '測試機', agents: [{ name: '財務', status: 'idle', cwd_label: 'f', partner_id: PID(1) }] },
  { id: 'Q', name: 'DESKTOP-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', agents: TWINS.map((name, i) => ({ name, status: i ? 'idle' : 'offline', cwd_label: 'w', partner_id: PID(10 + i) })) },
]

export const roomNarrowProbeSource = ({ floats = false } = {}) => `(async () => { try {
  const floats = ${JSON.stringify(floats)}, twins = ${JSON.stringify(TWINS)};
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${pollJs('waitFor', 60)}
  const bad = [];
  const all = (sel, from = document) => [...from.querySelectorAll(sel)].filter(vis);
  const find = (sel, text, from) => all(sel, from).find(e => e.textContent.includes(text));
  const box = e => e.getBoundingClientRect();
  const textBox = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect() };
  const n = Math.round;
  const inWindow = r => r.left >= -1 && r.right <= innerWidth + 1;
  const hits = e => { const r = box(e), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && (e.contains(t) || t.contains(e)) };
  const cutX = e => e.scrollWidth > e.clientWidth + 1;
  const msgs = await waitFor(() => { const m = all('.chat-area .msgs')[0]; return m && m.querySelectorAll('.m-body').length >= 9 ? m : null });
  if (!msgs) return { ok: false, why: '群組的對話沒有出現' };
  const gap = () => msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight;
  await waitFor(() => gap() <= 2);

  const quotes = all('.quote', msgs);
  if (quotes.length < 2) return { ok: false, why: '沒有出現兩則引用' };
  for (const q of quotes) {
    const [name, said] = [q.querySelector('b'), q.querySelector('span')];
    if (box(said).width < 48 || box(said).right > box(q).right + 1) bad.push('引用只看得到名字：引用的話可見寬 ' + n(box(said).width));
    if (name.textContent.trim() === '小寶' && cutX(name)) bad.push('引用把短名字截掉了');
    if (cutX(name) && box(name).width < 40) bad.push('引用的長名字只剩 ' + n(box(name).width));
  }
  msgs.scrollLeft = 50; if (msgs.scrollLeft > 0) bad.push('整個對話可以左右捲：' + msgs.scrollWidth + '／' + msgs.clientWidth); msgs.scrollLeft = 0;

  if (floats) {
    const btn = all('.m-offline-btn, .mbtn-offline')[0];
    if (!btn) return { ok: false, why: '群組頂端沒有「N 人離線」' };
    btn.click();
    const menu = await waitFor(() => all('.m-offline-menu, .offline-menu')[0]);
    if (!menu) return { ok: false, why: '離線名單沒打開' };
    if (!inWindow(box(menu))) bad.push('離線名單超出畫面：左 ' + n(box(menu).left) + '、右 ' + n(box(menu).right));
    menu.scrollLeft = 0;
    for (const row of all('li, .menu-note', menu)) if (!inWindow(textBox(row)) || textBox(row).right > box(menu).right + 1) bad.push('離線名單的「' + row.textContent.trim().slice(0, 6) + '」看不完整：左 ' + n(textBox(row).left) + '、右 ' + n(textBox(row).right));
    const tall = all('li', menu).find(row => textBox(row).height > 60);
    if (tall && box(menu).width < innerWidth * 0.8) bad.push('離線名單旁邊還有空位，卻把長名字擠成好幾行：名單寬 ' + n(box(menu).width) + '／畫面 ' + innerWidth);
    const back = all('.m-plus-back')[0];
    if (back) back.click(); else document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await sleep(200);
  }

  const reply = async body => {
    const r = box(body);
    body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
    const item = await waitFor(() => find('.msg-menu button', '回覆'));
    if (!item) return false;
    item.click();
    return !!await waitFor(() => all('.reply-bar')[0]);
  };
  const last = () => all('.m-body', msgs).at(-1);
  if (!await reply(last())) return { ok: false, why: '對最後一則按「回覆」沒有出現「回覆 誰」' };
  await sleep(300);
  const bar = all('.reply-bar')[0];
  if (gap() > 2) bad.push('原本在最底下，按回覆後沒有跟到底：差 ' + n(gap()));
  if (box(bar).top < box(last()).bottom - 1) bad.push('「回覆 誰」蓋住最後一則：上緣 ' + n(box(bar).top) + '、那則下緣 ' + n(box(last()).bottom));
  if (box(bar).top < box(msgs).bottom - 1) bad.push('「回覆 誰」疊在訊息區上：上緣 ' + n(box(bar).top) + '、訊息區下緣 ' + n(box(msgs).bottom));
  all('.reply-bar-x')[0].click();
  await sleep(300);
  msgs.scrollTop = 40; await sleep(200);
  const seen = all('.m-body', msgs).find(e => box(e).top >= box(msgs).top);
  const was = box(seen).top;
  if (!await reply(seen)) return { ok: false, why: '往上翻時按「回覆」沒有出現「回覆 誰」' };
  await sleep(300);
  if (Math.abs(box(seen).top - was) > 2) bad.push('往上翻著按回覆，畫面跳了 ' + n(box(seen).top - was));
  all('.reply-bar-x')[0].click();
  await sleep(200);

  const open = async item => {
    const plate = find('.m-chathead .m-head-more', '') || find('.m-chathead .m-plate', '') || all('.actionbar .abtn[data-slot="group"]')[0] || all('.mbtn[data-slot="more"]')[0];
    if (!plate) return null;
    plate.click();
    const pick = await waitFor(() => find('.m-ops-item, .ab-menu button, [role="menuitem"]', item));
    if (!pick) return null;
    pick.click();
    const body = await waitFor(() => all('.gs-panel .gs-body')[0]);
    await sleep(300);
    return body;
  };
  const invite = await open('邀請成員');
  if (!invite) return { ok: false, why: '打不開「邀請成員」' };
  const rows = [...invite.children].filter(vis);
  for (const [i, row] of rows.entries()) {
    const next = rows[i + 1];
    if (next && Math.max(box(row).bottom, row.matches('.gs-seedlist') ? 0 : textBox(row).bottom) > Math.min(box(next).top, textBox(next).top) + 1) bad.push('邀請成員的字疊在一起：「' + row.textContent.trim().slice(0, 8) + '」和「' + next.textContent.trim().slice(0, 8) + '」');
  }
  const consent = find('.gs-consent', '');
  consent.scrollIntoView({ block: 'nearest' });
  if (textBox(consent).bottom > box(invite).bottom + 1 || textBox(consent).top < box(invite).top - 1) bad.push('要先同意的說明捲過去也看不完整');
  find('.gs-panel .gs-foot button', '取消').click();
  await sleep(300);

  const manage = await open('成員與設定');
  if (!manage) return { ok: false, why: '打不開「成員與設定」' };
  await waitFor(() => find('.gs-cardrow .gs-name', '10000'));
  const cards = all('.gs-cardrow .gs-name', manage);
  if (cards.length < 2) return { ok: false, why: '沒有出現剩幾張那兩列' };
  const whole = e => !cutX(e) && textBox(e).right <= box(e).right + 1;
  for (const c of cards) if (!whole(c)) bad.push('剩幾張被切掉：「' + c.textContent.trim().slice(0, 8) + '」內容寬 ' + c.scrollWidth + '／可見 ' + c.clientWidth);
  const mine = all('.gs-members li', manage).filter(li => find('button', '帶進來', li));
  if (twins.some(t => !mine.some(li => li.textContent.includes(t)))) return { ok: false, why: '帶自己的 AI 進來的名單少了：' + mine.map(li => li.textContent.trim()).join('、').slice(0, 80) };
  for (const li of mine) {
    const name = li.querySelector('.gs-name'), add = find('button', '帶進來', li);
    if (!whole(name) || box(name).width < 16) bad.push('要帶進來的名字看不完整：「' + name.textContent.trim() + '」內容寬 ' + name.scrollWidth + '／可見 ' + name.clientWidth);
    add.scrollIntoView({ block: 'nearest' }); manage.scrollLeft = 0;
    if (box(add).right > box(manage).left + manage.clientWidth + 1 || !hits(add)) bad.push('「帶進來」鈕被推出畫面：右緣 ' + n(box(add).right) + '、可見到 ' + n(box(manage).left + manage.clientWidth));
  }
  if (manage.scrollWidth > manage.clientWidth + 1) bad.push('成員與設定可以左右捲：' + manage.scrollWidth + '／' + manage.clientWidth);
  manage.scrollTop = 0;
  const done = box(find('.gs-foot button', '完成'));
  find('.gs-foot button', '退出群組').click();
  const ask = await waitFor(() => find('.gs-panel .asn-confirm-text, .gs-panel .asn-status', '都會一起退出'));
  if (!ask) return { ok: false, why: '按「退出群組」沒有問一次' };
  await sleep(200);
  if (!hits(ask)) bad.push('退出群組那句問話看不到：上緣 ' + n(box(ask).top) + '、視窗高 ' + innerHeight);
  if (box(ask).top < box(manage).bottom - 1 || box(ask).bottom > innerHeight) bad.push('退出群組那句問話不在按鈕旁邊');
  const yes = all('.gs-panel button').filter(b => b.textContent.trim() === '退出群組' && !b.disabled);
  if (yes.length !== 1 || !hits(yes[0])) bad.push('能按的「退出群組」要剛好一顆，現在 ' + yes.length);
  for (const b of yes) { const r = box(b); if (r.left < done.right && r.right > done.left && r.top < done.bottom && r.bottom > done.top) bad.push('紅色的退出鈕落在原本「完成」的位置') }
  const no = find('.gs-panel button', '先不要');
  if (!no || !hits(no)) bad.push('看不到「先不要」');
  else { no.click(); await sleep(200); if (find('.gs-panel .asn-confirm-text, .gs-panel .asn-status', '都會一起退出')) bad.push('按「先不要」沒有收起來') }
  return bad.length ? { ok: false, why: bad.join('；') } : { ok: true, why: innerWidth + '×' + innerHeight };
  ${CATCH_END_JS}`

const scene = (width, height, wide) => SKIN_PAIRS.map(([skin, label]) => ({
  name: `list-room-fit-${width}-${label}`, page: 'pages/list/list.html', width, height,
  state: { signedIn: true, groupTab: true, roomNarrow: true, ...(skin ? { skin } : {}) },
  ready: wide ? '#app.win .actionbar' : '#app.win .chat-area .m-chathead',
  probe: { roomNarrow: { floats: skin !== '' } },
}))

export default {
  key: 'roomNarrow',
  kind: '群組在窄畫面與電腦上看得到完整意思、按得到鈕',
  source: p => roomNarrowProbeSource(p.roomNarrow),
  scenarios: [...scene(320, 568, false), ...scene(360, 640, false), ...scene(390, 664, false), ...scene(900, 480, true)],
  table: (scenario, t) => {
    if (!scenario.state.roomNarrow) return undefined
    const values = { ...t.relay_group.values, group_note_list: CARD_NOTES }
    return { relay_rooms: { rooms: [ROOM_NARROW_ROOM] }, relay_list: { members: MEMBERS }, relay_room_read: { messages: ROOM_NARROW_MSGS }, android_room_read: { messages: ROOM_NARROW_MSGS }, relay_group: { ...t.relay_group, values } }
  },
}
