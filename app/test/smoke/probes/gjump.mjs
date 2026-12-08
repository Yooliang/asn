// 冒煙探測「群組點成員跳一對一檢查」（probe.gjump）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { PID } from '../smoke-codes.mjs'
import { AT_JS, CHATPANE_FN_JS, OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const WAIT_FRIEND_JS = `for (let i = 0; i < 20 && !isFriend(); i++) await sleep(100);`
const WAIT_GROUP_JS = `for (let i = 0; i < 20 && !isGroup(); i++) await sleep(100);`

// mode＝desk／phone；list＝也測「N 人離線」名單（只有現代外觀有那顆鈕）；shotOnly＝只截圖不點（逐像素比對用）
export const gjumpProbeSource = ({ gjump }) => `(async () => {
  try {
  const want = ${JSON.stringify(gjump)};
  const phone = want.mode === 'phone';
  ${SLEEP_JS}
  const vis = e => e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  ${AT_JS}
  const real = async el => { el.scrollIntoView({ block: 'center' }); await sleep(120); globalThis.__smokeInput(JSON.stringify({ click: at(el) })); await sleep(500) };
  ${CHATPANE_FN_JS}
  const isGroup = () => { const p = pane(); return !!p && [...p.querySelectorAll('.m-body')].some(b => b.textContent.includes('審稿這邊看完了')) };
  const isFriend = () => { const p = pane(); return !!p && !isGroup() && (phone ? (document.querySelector('.m-chathead')?.textContent || '').includes('審稿') : (p.querySelector('.to-line')?.textContent || '').includes('審稿')) };
  const spk = (cls, name) => [...(pane()?.querySelectorAll(cls) || [])].find(e => vis(e) && (cls === '.m-av-spk' ? e.closest('.msg')?.textContent.includes(name) : e.textContent.trim() === name));
  for (let i = 0; i < 60 && !isGroup(); i++) await sleep(100);
  if (!isGroup()) return { ok: false, why: '沒有開在群組上' };
  await sleep(300);
  if (want.shotOnly) return { ok: true, why: '' };
  // 審查重現（#1516）：跳過去 → 從夥伴頁換到別人 → 返回 → 再從夥伴頁點回審稿：畫面要停在審稿，不能被舊的跳轉標記拉回群組
  if (want.stale) {
    const showing = name => !isGroup() && (document.querySelector('.m-chathead')?.textContent || '').includes(name);
    const tabBtn = () => [...document.querySelectorAll('button')].find(b => vis(b) && b.getAttribute('role') === 'tab' && b.textContent.trim() === '夥伴');
    const row = name => [...document.querySelectorAll('section[aria-label="夥伴"] button')].find(b => vis(b) && (b.querySelector('.b-nick')?.textContent || '').trim() === name);
    const n0 = spk('.who-name', '審稿');
    if (!n0) return { ok: false, why: '找不到審稿的名字' };
    await real(n0);
    for (let i = 0; i < 20 && !showing('審稿'); i++) await sleep(100);
    if (!showing('審稿')) return { ok: false, why: '第一步沒跳到審稿' };
    let t = tabBtn(); if (!t) return { ok: false, why: '找不到「夥伴」分頁' };
    await real(t);
    let r = row('財務'); if (!r) return { ok: false, why: '夥伴頁找不到財務' };
    await real(r);
    for (let i = 0; i < 20 && !showing('財務'); i++) await sleep(100);
    if (!showing('財務')) return { ok: false, why: '從夥伴頁點財務沒有進到財務' };
    // 跳轉多推的那一筆已經退掉、停在記錄的底（#3009）：這時再按返回就是離開 App，不是空按
    if (navigation.currentEntry.index !== 0) return { ok: false, why: '換過別人之後還留著跳轉多推的那一筆，返回鍵會多按一次（深度 ' + navigation.currentEntry.index + '）' };
    t = tabBtn(); if (!t) return { ok: false, why: '切出去時找不到「夥伴」分頁' };
    await real(t);
    history.back(); await sleep(700);
    if (isGroup()) return { ok: false, why: '換過別人之後按返回，被拉回群組' };
    if (!showing('財務')) return { ok: false, why: '從夥伴頁按返回沒有回到財務' };
    t = tabBtn(); if (!t) return { ok: false, why: '第二次找不到「夥伴」分頁' };
    await real(t);
    r = row('審稿'); if (!r) return { ok: false, why: '夥伴頁找不到審稿' };
    await real(r);
    await sleep(500);
    if (isGroup()) return { ok: false, why: '從夥伴頁點審稿卻進了群組（舊的跳轉標記沒清掉）' };
    if (!showing('審稿')) return { ok: false, why: '從夥伴頁點審稿沒有停在審稿' };
    if (history.state && history.state.jumpFrom) return { ok: false, why: '記錄上還留著跳轉標記' };
    return { ok: true, why: '' };
  }
  // 審查重現（asn#3030）：群組點成員 → 再從那台的設備詳情點同一位 → 返回要回到那台，記錄不能退到底
  if (want.device) {
    const onChat = () => !isGroup() && (document.querySelector('.m-chathead')?.textContent || '').includes('審稿');
    const onDevice = () => { const e = document.querySelector('.m-fourth .m-dv-node'); if (!vis(e)) return false; const r = e.getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1 };   // 收在畫面外的不算
    const until = async fn => { for (let i = 0; i < 30 && !fn(); i++) await sleep(100); await sleep(500); return fn() };
    const depth = () => navigation.currentEntry.index;
    const why = text => ({ ok: false, why: text + '（深度 ' + depth() + '）' });
    const n0 = spk('.who-name', '審稿');
    if (!n0) return why('找不到審稿的名字');
    await real(n0);
    if (!await until(onChat)) return why('第一步沒跳到審稿');
    const t =[...document.querySelectorAll('.m-tabs [role=tab]')].find(b => b.textContent.trim() === '夥伴');
    if (!t) return why('找不到「夥伴」分頁');
    await real(t);
    const opt = [...document.querySelectorAll('.m-group')].find(g => !g.closest('.m-fourth') && g.querySelector('.m-ghead')?.textContent.includes('辦公室'))?.querySelector('.m-ghead-act');
    if (!opt) return why('名單的辦公室那一組旁沒有進詳情的鈕');
    await real(opt);
    if (!await until(onDevice)) return why('沒有進到那台的詳情');
    const row = [...document.querySelectorAll('.m-fourth .m-dv-node .m-group .m-buddy')].find(b => (b.querySelector('.b-nick')?.textContent || '').trim() === '審稿');
    if (!row) return why('詳情裡找不到審稿');
    await real(row);
    if (!await until(onChat)) return why('從詳情點審稿沒有進到對話');
    history.back();
    if (!await until(onDevice)) return why('按返回沒有回到那台的詳情');
    if (depth() < 1) return why('回到詳情後記錄退到底，再按返回就離開 App');
    return { ok: true, why: '' };
  }
  // 1. 點發言者的名字
  const n1 = spk('.who-name', '審稿');
  if (!n1) return { ok: false, why: '找不到群組訊息上「審稿」的名字' };
  if (n1.getAttribute('role') !== 'button' || !/開啟和 審稿 的對話/.test(n1.getAttribute('aria-label') || '')) return { ok: false, why: '名字沒有 role=button 或 aria-label' };
  await real(n1);
  ${WAIT_FRIEND_JS}
  if (!isFriend()) return { ok: false, why: '點名字沒有跳到跟審稿的一對一' };
  const back = async () => {
    if (phone) { history.back(); await sleep(600); return }
    // 復古 Aero 點上面的對話分頁；現代外觀沒有分頁列，點左邊名單的群組
    const find = () => [...document.querySelectorAll('.ctab, .room-btn')].find(e => vis(e) && e.textContent.includes('測試群'));
    let tab = find();
    if (!tab) { const t = [...document.querySelectorAll('.ttab-chats')].find(vis); if (t) { await real(t); tab = find() } }
    if (tab) await real(tab);
  };
  await back();
  ${WAIT_GROUP_JS}
  if (!isGroup()) return { ok: false, why: phone ? '按返回沒有回到群組' : '切回群組分頁失敗' };
  if (phone && history.state && history.state.jumpFrom) return { ok: false, why: '回到群組後記錄上還留著跳轉標記' };
  // 2. 點發言者的頭像
  const a1 = spk('.m-av-spk', '審稿');
  if (!a1) return { ok: false, why: '找不到審稿的頭像' };
  await real(a1);
  ${WAIT_FRIEND_JS}
  if (!isFriend()) return { ok: false, why: '點頭像沒有跳到跟審稿的一對一' };
  await back();
  ${WAIT_GROUP_JS}
  if (!isGroup()) return { ok: false, why: '第二次沒回到群組' };
  // 3. 不在夥伴名單的人：不跳、出現說明
  const n2 = spk('.who-name', '報表');
  if (!n2) return { ok: false, why: '找不到「報表」的名字' };
  await real(n2);
  if (!isGroup()) return { ok: false, why: '點了不在名單的人卻跳走了' };
  if (!(pane()?.textContent || '').includes('不在你的夥伴名單')) return { ok: false, why: '點了不在名單的人沒有說明' };
  // 4. 「N 人離線」名單（現代外觀）
  if (want.list) {
    const btn = [...document.querySelectorAll(phone ? '.m-plate-head .m-offline-btn' : '.mbar .mbtn-offline')].find(vis);
    if (!btn) return { ok: false, why: '找不到「N 人離線」' };
    await real(btn);
    const row = [...document.querySelectorAll(phone ? '.m-offline-menu li' : '.offline-menu .menu-note')].find(e => vis(e) && e.textContent.trim() === '審稿');
    if (!row || row.getAttribute('role') !== 'button') return { ok: false, why: '名單裡的審稿不能點' };
    await real(row);
    ${WAIT_FRIEND_JS}
    if (!isFriend()) return { ok: false, why: '點名單裡的人沒有跳過去' };
    if (document.querySelector(phone ? '.m-offline-menu' : '.offline-menu')) return { ok: false, why: '跳過去後名單還開著' };
    await back();
    ${WAIT_GROUP_JS}
    if (!isGroup()) return { ok: false, why: '從名單跳過去後' + (phone ? '按一次返回' : '切回') + '沒回到群組（記錄層數不對）' };
    if (phone && document.querySelector('.m-offline-menu')) return { ok: false, why: '返回後名單又出現（名單那一筆沒退乾淨）' };
  }
  ${OK_CATCH_END_JS}`

// 設備詳情那條（device）：進得去詳情的是「別台」，所以成員、群組與發言改放在辦公室那台
const otherDevice = () => {
  const member = name => ({ key: `Q~${name}`, name, member_kind: 'ai', kind: 'window', mine: true, engine: 'claude', online: true, partner_id: PID('Q', name) })
  const room = { id: 'g1', name: '測試群', members: [{ key: '~u:me', name: '我', member_kind: 'human', kind: 'owner', mine: true }, member('審稿'), member('財務')], mine: [{ member: 'P~測試機', unread: 0 }], last_seq: 0, created_at: '2026-10-29T00:00:00Z' }
  const messages = [{ seq: 1, from: 'Q~審稿', at: '2026-11-13T01:00:00Z', body: '審稿這邊看完了。', relation: 'mine_ai', from_kind: 'ai', from_name: '審稿' }]
  return {
    relay_list: { members: [{ id: 'Q', name: '辦公室', asn: [{ window_name: 'Q-ASN', version: '0.3.8', status: 'online', psm: '' }], agents: [{ name: '審稿', status: 'idle', cwd_label: 'r' }, { name: '財務', status: 'idle', cwd_label: 'f' }] }] },
    relay_rooms: { rooms: [room] }, relay_room_read: { messages }, android_room_read: { messages },
    android_launchers: { machines: [{ node: 'P', platform: 'android', launcher: null }, { node: 'Q', platform: 'windows', launcher: null }] },
    android_known_list: { peers: [{ node: 'Q', name: '辦公室', confirmed: true, fp: '0123456789abcdef0123456789abcdef', first_seen_ms: Date.now() - 86_400_000 }] },
  }
}

export default {
  key: 'gjump',
  kind: '群組點成員跳一對一檢查',
  source: probe => gjumpProbeSource(probe),
  table: scenario => (scenario.probe?.gjump?.device ? otherDevice() : undefined),
}
