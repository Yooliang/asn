// 冒煙探測「手機對話裡的選項框檢查」（probe.askBox，asn#2439）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 情境（正在看 demo 的對話）：
//  show ＝有訊息的對話出框：捲到看得到每一顆選項（截圖也停在框上）
//  choose＝demo 在問權限：框接在對話裡、上方不另外出一條、按住的保護照舊、按了送出一次並在對話留一行
//  open ＝名單看得出停著等人選、但沒有可按的請求：只給「開啟終端選擇」
//  away ＝同上，但這支手機看不了那台的終端：只寫請到那台，名字下那行照舊
//  other＝別的夥伴在問：上方出一條（不蓋標題列、這則對話不出框、沒有抽屜），點了進那位的框
//  entry＝同上但停在那一條（截圖用）
//  lost ＝請求認不出是哪位：上方照樣出一條（寫請到那台），沒有鈕、點了沒有動作
//  relogin＝詢問在時登入掉了：只出「需要重新登入」（回答不了，詢問那一條讓位）
//  expire ＝清單查不到時，過期的那一筆在手機上自己拿掉
//  leave＝框開著時離開對話：框收掉、上方出一條；電腦那邊處理掉了，那一條自己消失
//  fail ＝按了但沒送成、畫面還停著：寫原因，而且馬上有「開啟終端選擇」可按
//  away_fail＝按了馬上退回名單、改看別位：按過的不列在上方、等結果時別位的對話不出框；沒送成的原因寫在原本那位的對話
//  arm  ＝延遲啟用：框出現的瞬間按不下去、換一筆要重新等；按住到一半換了一筆就取消
import { OK_END_JS, PAGE_OVERFLOW_JS, PERM_DECIDED_JS, SLEEP_JS } from '../smoke-probe-js.mjs'
import { PID } from '../smoke-codes.mjs'

const ID = '11111111-2222-3333-4444-555555555558'
const ID2 = '11111111-2222-3333-4444-555555555559'
const ID3 = '11111111-2222-3333-4444-55555555555a'
const HASH = 'e'.repeat(64)
const FULL = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 2, label: "Yes, and don't ask again", kind: 'allow_always' }, { n: 3, label: 'No', kind: 'deny' }]
const rows = partner => [{ id: ID, node: 'Q', partner_id: PID('Q', partner), window_name: partner, prompt_text: 'Bash command\n  npm run build\nDo you want to proceed?', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], options_full: FULL, risk: { codes: [], uncertain: false }, body_hash: HASH, expires_at: new Date(Date.now() + 600000).toISOString() }]
const roster = (...agents) => [{ id: 'Q', name: '辦公室', agents: agents.map(a => ({ status: 'idle', cwd_label: a.name, ...a })) }]
const STUCK = roster({ name: 'demo', detail: '等你回答：信任資料夾' })
const STUCK_PERM = roster({ name: 'demo', detail: '等你回答：權限' })
const TWO = roster({ name: 'demo' }, { name: '小工' })

const START = `
  ${SLEEP_JS}
  ${PERM_DECIDED_JS}
  const bell = () => { for (const fn of ((globalThis.__smokeListeners || {})['relay-bell'] || [])) fn({ event: 'relay-bell', payload: null }) };
  const box = () => document.querySelector('.m-chat .msgs .asn-askbox');
  const bar = () => document.querySelector('.m-askbar');
  const head = () => (document.querySelector('.m-chat .chatpane')?.closest('.m-chat')?.querySelector('header, .m-chathead')?.textContent || '');
  const until = async (fn, n = 80, each) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; each?.(); await sleep(100) } return null };`

const FLOWS = {
  show: `
  if (!await until(box, 80, bell)) return { ok: false, why: '對話裡沒有出框' };
  await sleep(900);
  const area = box().closest('.msgs').getBoundingClientRect();
  const hidden = [...box().querySelectorAll('.m-term-opt')].filter(x => { const r = x.getBoundingClientRect(); return r.top < area.top - 1 || r.bottom > area.bottom + 1 || r.right > window.innerWidth + 1 });
  if (hidden.length) return { ok: false, why: '出框後有 ' + hidden.length + ' 顆選項看不到（沒捲到最下面或超出畫面）' };`,
  choose: `
  const b = await until(box, 80, bell);
  if (!b) return { ok: false, why: '正在看的夥伴在問，對話裡沒有出框' };
  if (bar()) return { ok: false, why: '正在看的這位不該另外在上方出一條' };
  if (!b.textContent.includes('demo 等待選擇')) return { ok: false, why: '框的標題不對：' + b.textContent.slice(0, 40) };
  if (!head().includes('等待選擇')) return { ok: false, why: '名字下沒有「等待選擇」：' + head().slice(0, 60) };
  if (!b.textContent.includes('npm run build')) return { ok: false, why: '框裡看不到它要做什麼' };
  await sleep(900);   // 等 ARM_MS
  const btns = [...b.querySelectorAll('.m-term-opt')];
  if (btns.length !== 3) return { ok: false, why: '應該有三顆選項：' + btns.length };
  if (!btns[1].classList.contains('m-hold')) return { ok: false, why: '「不再詢問」那顆在框裡也要按住' };
  btns[1].click();
  await sleep(300);
  if (decided().length) return { ok: false, why: '「不再詢問」點一下就送出了' };
  btns[0].click();
  globalThis.__smokeOverride = { perm_req_list: { requests: [], recent: [{ id: '${ID}', status: 'done' }] } };
  for (let i = 0; i < 30 && !decided().length; i++) await sleep(100);
  const d = decided();
  if (d.length !== 1) return { ok: false, why: '按「同意」沒有送出（或送了 ' + d.length + ' 次）' };
  const a = d[0][1] || {};
  if (a.choiceN !== 1 || a.hash !== '${HASH}') return { ok: false, why: '送出的選項或雜湊不對：' + JSON.stringify(a) };
  if (!await until(() => !box(), 100)) return { ok: false, why: '電腦回報送出後框沒收掉' };
  if (!(document.querySelector('.m-chat .msgs')?.textContent || '').includes('已同意')) return { ok: false, why: '對話裡沒有留下「已同意」那一行' };
  await sleep(500);
  if (box() || bar()) return { ok: false, why: '按過之後又跳出來' };`,
  open: `
  const b = await until(box, 80, bell);
  if (!b) return { ok: false, why: '停著等人選，對話裡沒有出框' };
  const find = () => [...(box()?.querySelectorAll('button') || [])].find(x => x.textContent.includes('開啟終端選擇'));
  const go = await until(find);   // 看不看得了那台的終端要問一下才知道
  if (!go) return { ok: false, why: '沒有「開啟終端選擇」：' + (box()?.textContent || '').slice(0, 60) };
  if (box().querySelector('.m-term-opt')) return { ok: false, why: '認不出選項時不該放可按的選項' };
  if (!head().includes('等待選擇')) return { ok: false, why: '名字下沒有「等待選擇」：' + head().slice(0, 60) };
  go.click();
  if (!await until(() => document.querySelector('.m-chat .term-remote'))) return { ok: false, why: '按了沒有切到終端' };
  if (decided().length) return { ok: false, why: '開終端不該送出任何選擇' };`,
  away: `
  const b = await until(box, 80, bell);
  if (!b) return { ok: false, why: '停著等人選，對話裡沒有出框' };
  await sleep(800);
  if (!b.textContent.includes('請到「辦公室」選擇')) return { ok: false, why: '看不了終端時沒寫請到那台：' + b.textContent.slice(0, 60) };
  if (b.querySelector('button')) return { ok: false, why: '這裡處理不了就不該放鈕' };
  if (head().includes('等待選擇')) return { ok: false, why: '這裡處理不了時名字下那行應該照舊' };`,
  fail: `
  if (!await until(box, 80, bell)) return { ok: false, why: '對話裡沒有出框' };
  await sleep(900);
  box().querySelector('.m-term-opt').click();
  globalThis.__smokeOverride = { perm_req_list: { requests: [], recent: [{ id: '${ID}', status: 'failed', detail: '畫面已經換了' }] } };
  const line = () => (document.querySelector('.m-chat .msgs')?.textContent || '').includes('沒有送出：畫面已經換了');
  if (!await until(line, 100)) return { ok: false, why: '沒送成，對話裡沒有寫原因' };
  const retry = () => [...(box()?.querySelectorAll('button') || [])].find(x => x.textContent.includes('開啟終端選擇'));
  if (!await until(retry, 30)) return { ok: false, why: '沒送成、畫面還停著，卻沒有「開啟終端選擇」可按：' + (box()?.textContent || '（沒有框）').slice(0, 60) };`,
  away_fail: `
  if (!await until(box, 80, bell)) return { ok: false, why: '對話裡沒有出框' };
  await sleep(900);
  box().querySelector('.m-term-opt').click();
  document.querySelector('.m-chathead .m-back').click();   // 按了馬上退回名單
  const buddy = name => [...document.querySelectorAll('.m-buddy')].find(x => x.textContent.includes(name));
  if (!await until(() => buddy('小工'))) return { ok: false, why: '名單上找不到小工' };
  if (bar()) return { ok: false, why: '按過的那一筆還列在上方' };
  buddy('小工').click();   // 再開別位的對話
  await sleep(600);        // demo 那筆還在等電腦回報
  if (box() || head().includes('等待選擇')) return { ok: false, why: '別位的對話出現了 demo 的框' };
  globalThis.__smokeOverride = { perm_req_list: { requests: [], recent: [{ id: '${ID}', status: 'failed', detail: '畫面已經換了' }] } };
  await sleep(3500);       // 結果在看別位的時候回來
  const msgs = () => document.querySelector('.m-chat .msgs')?.textContent || '';
  if (msgs().includes('沒有送出')) return { ok: false, why: '結果寫到別位的對話' };
  document.querySelector('.m-chathead .m-back').click();
  await sleep(300);
  buddy('demo').click();
  if (!await until(() => msgs().includes('沒有送出：畫面已經換了'))) return { ok: false, why: '回到那則對話看不到沒送成的原因' };`,
  arm: `
  // 到期時間要輪到時才算：這段字串在整套開跑時就組好，不分段跑超過 10 分鐘（發版建置）那筆詢問早就過期、框不出
  const base = { ...${JSON.stringify({ ...rows('demo')[0], expires_at: undefined })}, expires_at: new Date(Date.now() + 600000).toISOString() };
  const ask = (id, cmd) => { globalThis.__smokeOverride = { perm_req_list: { requests: [{ ...base, id, prompt_text: 'Bash command: ' + cmd }], recent: [] } }; bell() };
  const buttons = () => box().querySelectorAll('.m-term-opt');
  // 框（或換上來的新一筆）出現的那一刻就看按鈕按不按得下去，順手點一下
  const atOnce = text => new Promise(resolve => {
    const mo = new MutationObserver(() => { const btn = box()?.textContent.includes(text) && box().querySelector('.m-term-opt'); if (!btn) return; mo.disconnect(); const off = btn.disabled; btn.click(); resolve(off) });
    mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    setTimeout(() => { mo.disconnect(); resolve('沒出框') }, 5000);
  });
  await sleep(300);
  let seen = atOnce('step one'); ask('${ID}', 'step one');
  let off = await seen;
  if (off !== true) return { ok: false, why: '框剛出現就按得下去：' + off };
  await sleep(900);
  if (buttons()[0].disabled) return { ok: false, why: '等了之後還是按不了' };
  seen = atOnce('step two'); ask('${ID2}', 'step two');
  off = await seen;
  if (off !== true) return { ok: false, why: '換了一筆沒有重新等：' + off };
  if (decided().length) return { ok: false, why: '還沒開放就送出了' };
  await sleep(900);
  const hold = () => buttons()[1].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  hold();
  await sleep(100);
  ask('${ID3}', 'step three');
  await sleep(1500);
  if (decided().length) return { ok: false, why: '按住到一半換了一筆，卻照樣送出了' };
  hold();
  if (!await until(() => decided().length, 25)) return { ok: false, why: '按滿一秒沒有送出' };
  const sent = decided()[0][1] || {};
  if (sent.id !== '${ID3}' || sent.choiceN !== 2) return { ok: false, why: '送出的不是現在這一筆：' + JSON.stringify(sent) };`,
  other: `
  if (!await until(bar, 80, bell)) return { ok: false, why: '別的夥伴在問，畫面上方沒有出那一條' };
  if (!bar().textContent.includes('小工 等待選擇')) return { ok: false, why: '那一條寫的不是在問的那位：' + bar().textContent };
  if (box() || document.querySelector('.m-ops-panel')) return { ok: false, why: '別的夥伴的詢問跑進這則對話、或蓋了抽屜' };
  const r = bar().getBoundingClientRect(), h = document.querySelector('.m-chathead').getBoundingClientRect();
  if (r.height < 24 || r.bottom > h.top + 1) return { ok: false, why: '那一條蓋住了標題列（或看不到）：' + Math.round(r.top) + '～' + Math.round(r.bottom) + '，標題列從 ' + Math.round(h.top) };
  bar().click();
  if (!await until(box)) return { ok: false, why: '點了那一條，沒有進到那位的框' };
  if (!box().textContent.includes('小工 等待選擇') || !head().includes('小工')) return { ok: false, why: '進到的不是在問的那位' };
  if (bar()) return { ok: false, why: '進了那位的對話，上方那一條還在' };
  if (decided().length) return { ok: false, why: '點那一條不該送出任何選擇' };`,
  entry: `
  if (!await until(bar, 80, bell)) return { ok: false, why: '別的夥伴在問，畫面上方沒有出那一條' };
  await sleep(300);
  if (box() || document.querySelector('.m-ops-panel')) return { ok: false, why: '那一條出現時不該同時出框或抽屜' };`,
  lost: `
  if (!await until(bar, 80, bell)) return { ok: false, why: '認不出是哪位的請求，畫面上完全沒有講' };
  await sleep(600);
  if (bar().textContent.trim() !== '小記 等待選擇，請到「辦公室」選擇') return { ok: false, why: '那一條寫的不對：' + bar().textContent };
  if (bar().querySelector('button')) return { ok: false, why: '進不去的那一條不該放鈕' };
  const r = bar().getBoundingClientRect(), h = document.querySelector('.m-chathead').getBoundingClientRect();
  if (r.height < 24 || r.bottom > h.top + 1) return { ok: false, why: '那一條蓋住了標題列（或看不到）' };
  bar().click();
  await sleep(300);
  if (box() || document.querySelector('.m-ops-panel') || !head().includes('demo')) return { ok: false, why: '認不出是哪位的那一條點了不該有任何動作' };
  if (decided().length) return { ok: false, why: '點那一條不該送出任何選擇' };`,
  relogin: `
  if (!await until(bar, 80, bell)) return { ok: false, why: '別的夥伴在問，畫面上方沒有出那一條' };
  const relogin = () => document.querySelector('.relogin-bar');
  for (const fn of ((globalThis.__smokeListeners || {})['auth-signed-out'] || [])) fn({ event: 'auth-signed-out', payload: null });
  if (!await until(relogin, 20)) return { ok: false, why: '登入掉了，沒有出「需要重新登入」' };
  await sleep(300);
  if (bar()) return { ok: false, why: '登入掉了回答不了，詢問那一條還佔著頂端（同時出了兩條）' };`,
  expire: `
  if (!await until(bar, 80, bell)) return { ok: false, why: '別的夥伴在問，畫面上方沒有出那一條' };
  const core = globalThis.__TAURI__.core, real = core.invoke;   // 之後清單查不到（沒網路）
  core.invoke = (cmd, args) => (cmd === 'perm_req_list' ? Promise.reject('暫時連不上') : real(cmd, args));
  if (!await until(() => !bar(), 200)) return { ok: false, why: '查不到清單時，過期的那一條一直掛著' };`,
  leave: `
  if (!await until(box, 80, bell)) return { ok: false, why: '對話裡沒有出框' };
  document.querySelector('.m-chathead .m-back').click();   // 回夥伴清單
  if (!await until(() => !box())) return { ok: false, why: '離開對話後框還在' };
  if (!await until(bar, 20)) return { ok: false, why: '離開對話後，上方沒有出那一條' };
  if (!bar().textContent.includes('demo 等待選擇')) return { ok: false, why: '那一條寫錯人：' + bar().textContent };
  if (decided().length) return { ok: false, why: '離開對話不該送出任何選擇' };
  globalThis.__smokeOverride = { perm_req_list: { requests: [], recent: [] } };   // 電腦那邊處理掉了，沒有門鈴
  if (!await until(() => !bar(), 90)) return { ok: false, why: '電腦處理掉了，上方那一條還在' };`,
}

export const askBoxProbeSource = kind => `(async () => {${START}${FLOWS[kind]}
  ${PAGE_OVERFLOW_JS}
  ${OK_END_JS}`

const scenario = (name, askBox, extra = {}) => ({ name, page: 'pages/m/m.html', state: { signedIn: true, mbar: 'claude', askBox, ...extra }, ready: '#app.m .m-chat .chatpane', probe: { askBox }, shot: `${name}.png` })

export default {
  key: 'askBox',
  kind: '手機對話裡的選項框檢查',
  source: probe => askBoxProbeSource(probe.askBox),
  scenarios: [
    scenario('m-askbox', 'choose'),
    scenario('m-askbox-line', 'choose', { skin: 'line' }),
    scenario('m-askbox-show', 'show', { chatMsgs: true }),
    scenario('m-askbox-show-line', 'show', { chatMsgs: true, skin: 'line' }),
    scenario('m-askbox-open', 'open'),
    scenario('m-askbox-away', 'away'),
    scenario('m-askbox-other', 'other'),
    scenario('m-askbox-other-line', 'other', { skin: 'line' }),
    scenario('m-askbox-entry', 'entry', { chatMsgs: true }),
    scenario('m-askbox-entry-line', 'entry', { chatMsgs: true, skin: 'line' }),
    scenario('m-askbox-lost', 'lost', { chatMsgs: true }),
    scenario('m-askbox-lost-line', 'lost', { chatMsgs: true, skin: 'line' }),
    scenario('m-askbox-relogin', 'relogin'),
    scenario('m-askbox-expire', 'expire'),
    scenario('m-askbox-leave', 'leave'),
    scenario('m-askbox-fail', 'fail'),
    scenario('m-askbox-fail-away', 'away_fail'),
    scenario('m-askbox-arm', 'arm'),
  ],
  table: s => {
    const kind = s.state?.askBox
    if (!kind) return undefined
    const stuck = kind === 'open' || kind === 'away'
    const another = kind === 'other' || kind === 'entry' || kind === 'relogin' || kind === 'expire'   // 在問的是別位
    const lost = kind === 'lost'                          // 舊電腦沒帶夥伴代號
    const asked = () => (kind === 'expire' ? rows('小工').map(r => ({ ...r, expires_at: new Date(Date.now() + 9000).toISOString() })) : rows(another ? '小工' : 'demo'))   // expire：很快過期
    const requests = stuck || kind === 'arm' ? [] : lost ? [{ ...rows('小記')[0], partner_id: null }] : asked()
    const members = stuck ? STUCK : kind === 'fail' ? STUCK_PERM : kind === 'away_fail' || another || lost ? TWO : null
    // 這支手機看得了那台的終端：開之前的本人確認（__confirmViewer）一起給，跟 mtermview 的假後台同一套
    const term = kind === 'open' || kind === 'fail' ? { __confirmViewer: 'ok', term_view_remote_available: true, term_view_remote_start: { id: 'v1', expires_s: Math.floor(Date.now() / 1000) + 600 }, term_view_remote_set: null, term_view_remote_stop: null } : {}
    return { ...(members ? { relay_list: { members } } : {}), ...term, perm_req_list: { requests, recent: [] }, perm_req_decide: { ok: true, status: 'decided' } }
  },
}
