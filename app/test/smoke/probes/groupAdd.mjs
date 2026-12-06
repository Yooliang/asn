// 冒煙探測「群組帶夥伴進來：離線標示與失敗訊息位置」（probe.groupAdd）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 手機寬 390、名單 12 位夥伴（一半離線）：
//   ① 清單裡離線的夥伴那一列有裝置名與「離線」，在線的只有裝置名（建立群組的勾選清單、成員與設定的「帶進來」清單是同一個寫法）；
//   ② 按下去失敗後，失敗訊息真的看得到：在畫面內、不在會捲動的內容區裡、在內容區與按鈕列之間（清單一長，放在內容區底下就會落在畫面外）。
// 真點擊：打開「成員與設定」按「帶進來」（manage）、或打開「建立群組」填名字按「建立」（create）；後台（假的）回失敗。
import { AT_JS, OK_CATCH_END_JS, R_JS, SLEEP_JS, VIS_STRICT_JS, pollJs, realFixedJs } from '../smoke-probe-js.mjs'
import { PID } from '../smoke-codes.mjs'

const ON = ['財務', '報表', '會計', '企劃', '行銷', '客服']
const OFF = ['審稿', '舊帳', '採購', '倉管', '法務', '人資']
const live = (node, name) => ({ name, status: 'idle', engine: 'claude', cwd_label: 'w', partner_id: PID(node, name) })
const closed = (node, name) => ({ name, status: 'offline', online: false, engine: 'claude', cwd_label: null, partner_id: PID(node, name) })   // 後台名單的離線列（asn_relay_list 的 offline_agents，帶夥伴編號）
const MEMBERS = [
  { id: 'Q', name: '辦公室', agents: ON.slice(0, 3).map(n => live('Q', n)), offline_agents: OFF.slice(0, 3).map(n => closed('Q', n)) },
  { id: 'R', name: '家用機', agents: ON.slice(3).map(n => live('R', n)), offline_agents: OFF.slice(3).map(n => closed('R', n)) },
]

// 失敗訊息要的字（groups.mjs 的 ERR）：帶進來被後台拒絕＝bad_member；建立群組撞上限＝room_limit
const WANT = { manage: '這位夥伴不在你的名單裡，帶不進來。', create: '你建立或參加的群組已達上限。' }

export const groupAddProbeSource = mode => `(async () => {
  try {
  const mode = ${JSON.stringify(mode)}, wantErr = ${JSON.stringify(WANT[mode])};
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${AT_JS}
  ${R_JS}
  ${realFixedJs(300)}
  ${pollJs('wait', 80)}
  const tap = el => real({ click: at(el) });
  const subs = el => [...el.querySelectorAll('.gs-sub')].map(x => x.className + '|' + x.textContent.trim());
  const rowOf = (sel, name) => [...document.querySelectorAll(sel)].find(r => r.textContent.includes(name));
  if (mode === 'manage') {
    const opener = await wait(() => [...document.querySelectorAll('.m-chathead .m-icon-btn[aria-label="更多操作"], .m-chathead .m-plate')].find(e => vis(e) && R(e).width > 0));
    if (!opener) return { ok: false, why: '群組對話找不到打開選單的鈕' };
    await tap(opener);
    const item = await wait(() => [...document.querySelectorAll('.m-ops-panel .m-ops-item')].find(e => e.textContent.includes('加我的另一個 AI')));
    if (!item) return { ok: false, why: '選單裡沒有「加我的另一個 AI」' };
    await tap(item);
  } else {
    const plus = await wait(() => [...document.querySelectorAll('.m-plus-wrap .m-icon-btn')].find(vis));
    if (!plus) return { ok: false, why: '夥伴頁找不到右上角的「＋」' };
    await tap(plus);
    const item = await wait(() => [...document.querySelectorAll('.m-plus-menu button')].find(b => vis(b) && b.textContent.includes('建立群組')));
    if (!item) return { ok: false, why: '「＋」選單裡沒有「建立群組」' };
    await tap(item);
  }
  const panel = await wait(() => { const p = document.querySelector('.gs-panel'); return vis(p) ? p : null });
  if (!panel) return { ok: false, why: '群組對話框沒有打開' };
  const body = panel.querySelector('.gs-body'), foot = panel.querySelector('.gs-foot');
  // ① 離線標示：離線的夥伴有裝置名與「離線」，在線的只有裝置名
  const rowSel = mode === 'manage' ? '.gs-members li' : '.gs-pick';
  const off = await wait(() => rowOf(rowSel, '審稿'));
  const on = rowOf(rowSel, '財務');
  if (!off || !on) return { ok: false, why: '清單裡找不到離線的「審稿」或在線的「財務」（共 ' + document.querySelectorAll(rowSel).length + ' 列）' };
  if (JSON.stringify(subs(off)) !== JSON.stringify(['gs-sub|辦公室', 'gs-sub off|離線'])) return { ok: false, why: '離線的夥伴那列要有裝置名與「離線」：' + JSON.stringify(subs(off)) };
  if (JSON.stringify(subs(on)) !== JSON.stringify(['gs-sub|辦公室'])) return { ok: false, why: '在線的夥伴那列只該有裝置名：' + JSON.stringify(subs(on)) };
  const offTag = off.querySelector('.gs-sub.off');
  if (!vis(offTag) || R(offTag).width < 10) return { ok: false, why: '「離線」字看不到或被擠掉了' };
  const row = R(off);
  if (R(offTag).right > row.right + 1 || R(offTag).left < row.left - 1) return { ok: false, why: '「離線」字超出那一列' };
  // 清單一長，內容區要真的會捲動（失敗訊息放在內容區底下就會落在畫面外；要先確定這個前提成立，檢查才不是白過）
  const scrolls = body.scrollHeight > body.clientHeight + 1;
  if (mode === 'manage' && !scrolls) return { ok: false, why: '12 位夥伴的清單內容區沒有捲動（測不到失敗訊息會不會落在畫面外）：內容 ' + body.scrollHeight + '、可視 ' + body.clientHeight };
  // ② 失敗：後台（假的）拒絕
  if (mode === 'manage') {
    const go = [...panel.querySelectorAll('.gs-members li button')].find(b => vis(b) && b.textContent.trim() === '帶進來');
    if (!go) return { ok: false, why: '找不到「帶進來」鈕' };
    await tap(go);
  } else {
    const input = panel.querySelector('.gs-input');
    input.value = '財務小組'; input.dispatchEvent(new Event('input', { bubbles: true }));
    const submit = await wait(() => { const b = [...foot.querySelectorAll('button')].find(x => x.textContent.trim() === '建立'); return b && !b.disabled ? b : null });
    if (!submit) return { ok: false, why: '填了名字，「建立」鈕還是不能按' };
    await tap(submit);
  }
  const err = await wait(() => { const e = panel.querySelector('.gs-err'); return vis(e) ? e : null });
  if (!err) return { ok: false, why: '失敗後看不到失敗訊息' };
  if (!err.textContent.includes(wantErr)) return { ok: false, why: '失敗訊息的字不對：' + err.textContent.trim() };
  if (body.contains(err)) return { ok: false, why: '失敗訊息還放在會捲動的內容區裡（清單一長就落在畫面外）' };
  for (let p = err.parentElement; p && p !== panel; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return { ok: false, why: '失敗訊息在會捲動的容器裡：' + p.className };
  const e = R(err), b = R(body), f = R(foot);
  if (e.top < 0 || e.bottom > innerHeight) return { ok: false, why: '失敗訊息不在畫面內：上 ' + Math.round(e.top) + '、下 ' + Math.round(e.bottom) + '、畫面高 ' + innerHeight };
  if (e.top < b.bottom - 1 || e.bottom > f.top + 1) return { ok: false, why: '失敗訊息要在內容區與按鈕列之間：內容區下緣 ' + Math.round(b.bottom) + '、訊息 ' + Math.round(e.top) + '～' + Math.round(e.bottom) + '、按鈕列上緣 ' + Math.round(f.top) };
  const btns = [...foot.querySelectorAll('button')].filter(vis);
  if (!btns.length || btns.some(x => R(x).bottom > innerHeight + 1 || R(x).top < f.top - 1)) return { ok: false, why: '按鈕列被擠出畫面或被失敗訊息蓋住' };
  if (document.documentElement.scrollWidth > innerWidth + 1) return { ok: false, why: '整頁橫向溢出' };
  ${OK_CATCH_END_JS}`

// 手機寬 390 高 844；manage＝群組對話右上角「⋯」（現代外觀是名牌）→「加我的另一個 AI」；create＝夥伴頁右上角「＋」→「建立群組」
const phone = (name, state, ready, skin) => ({ name, page: 'pages/m/m.html', width: 390, height: 844, state: { signedIn: true, ...state, ...(skin ? { skin } : {}) }, ready, probe: { groupAdd: state.groupAdd } })

export default {
  key: 'groupAdd',
  kind: '群組帶夥伴進來（離線標示與失敗訊息位置）檢查',
  source: probe => groupAddProbeSource(probe.groupAdd),
  scenarios: [
    phone('m-group-add-manage', { mgroup: true, groupAdd: 'manage' }, '#app.m .m-chat .chatpane'),
    phone('m-group-add-manage-modern', { mgroup: true, groupAdd: 'manage' }, '#app.m .m-chat .chatpane', 'modern'),
    phone('m-group-add-create', { mtab: 'list', groupAdd: 'create' }, '#app.m .m-pager .m-search'),
  ],
  // 名單：12 位夥伴分在兩台電腦（辦公室、家用機），各一半離線；後台對「帶進來」「建立」都回失敗
  table: scenario => (scenario.state?.groupAdd
    ? {
        relay_list: { members: MEMBERS },
        relay_group: { by: 'action', values: { group_confirm_list: { confirms: [] }, group_ai_add: { __fail: 'group_ai_add HTTP 400 bad_member' }, group_create: { __fail: 'group_create HTTP 409 room_limit' } }, fallback: null },
      }
    : undefined),
}
