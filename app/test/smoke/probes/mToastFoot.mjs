// 冒煙探測「手機結果提示避開底部控制項」（probe.mToastFoot，#2604／1763-17）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 畫面規範〈四之一〉位置 D：結果提示不准蓋住控制項（按鈕、輸入框、下拉選單、分頁、功能列、搜尋框），可以短暫蓋住內容列。
// 這支探測把手機頁面真的掛起來、走到該頁，呼叫共用的 showResult 推一則失敗提示（手機呼叫端都不給 at），
// 然後「量」提示的方框有沒有跟該頁的控制項方框重疊——不是只檢查 CSS 字串在不在。
// 情境（probe.mToastFoot 的值）：
//   me      設定 → 個人：底部是狀態、個人訊息、登出
//   relogin 設定 → 帳號 → 重新登入抽屜：底部浮層，整個抽屜都是控制項，提示要完整在抽屜上方
//   chat    對話頁：底部是輸入列（含工具鈕）與下面的額度列
//   list    夥伴列表：沒有底部控制項（line 外觀有底部分頁列）
//   notice  通知頁：底部是待處理通知的去處列（#2730）
//   acct    設定 → 帳號
//   cloud   設定 → 雲端代理
//   devs    設定 → 設備：內容很短，底部的「關閉」停在畫面中間——提示不准往上跳去蓋住設備列的「詳情」
//   sweep   設定裡的每一個內頁逐一打開、各推一則提示、量有沒有蓋到控制項（防「新加的頁面沒人量」）
// 每個情境三套外觀（aero、modern、line）× 手機 412／360 寬；每個情境各推兩則——一則 80 字的長失敗訊息（規格上限，360 寬折成 4～5 行，提示高 100～150）、
// 一句短的——都要過。主流程與 sweep 共用同一個量法（探測原始碼裡的 check）。量完把提示停住（不倒數），截圖才留得到。
// 短提示：不准蓋到該頁任何控制項。長提示：一定要完整在畫面內、不准蓋到錨點那一組控制項（底部的輸入列、登出、關閉鈕、抽屜）與分頁列；
// 錨點上方頁面本身的控制項（個人頁的「上限」輸入框、帳號頁的設備列按鈕）不算——提示高 100～150，放在整組上方就是會蓋到一部分，沒有哪個位置不蓋（規範的退路，見 ui-kit 的 toastPlace）。
// 探測原始碼是字串，裡面不寫反斜線
import { CATCH_END_JS, SLEEP_JS, VIS_JS, pollJs } from '../smoke-probe-js.mjs'

const TEXT = '帳號切換沒有完成，請稍後再試。'
const LONG = '帳號切換沒有完成：這台設備目前連不上伺服器，可能是網路暫時不穩，也可能是登入已經過期。請先確認網路連線正常，再回到帳號頁按一次「重新登入」，仍然不行請稍後再試。'
export const TOAST_FOOT_KINDS = Object.freeze(['me', 'relogin', 'chat', 'list', 'notice', 'acct', 'cloud', 'devs', 'sweep'])
export const TOAST_FOOT_SKINS = Object.freeze(['aero', 'modern', 'line'])
export const TOAST_FOOT_WIDTHS = Object.freeze([412, 360])

// 各情境要量的控制項（選擇器）。分頁列任何外觀都量（line 外觀在底部，其他在頂端）；訊息、名單列這類內容列不量
const CONTROLS = {
  me: '.m-fourth button, .m-fourth input, .m-fourth select',
  relogin: '.m-rl button, .m-rl input',
  chat: '.m-chat .chatpane button, .m-chat .chatpane input, .m-chat .chatpane textarea, .m-chat .chatpane .typing',
  list: '.m-search input, .m-head button',
  notice: '.m-notice-go button',
  acct: '.m-fourth button, .m-fourth input, .m-fourth select',
  cloud: '.m-fourth button, .m-fourth input, .m-fourth select',
  devs: '.m-fourth button, .m-fourth input, .m-fourth select',
  sweep: '.m-fourth button, .m-fourth input, .m-fourth select, .m-fourth textarea',
}
// 不算控制項：訊息串裡的按鈕（內容列）、對話頁頂端的標題列
const CONTENT = '.msgs, .m-chathead'

export const mToastFootProbeSource = kind => `(async () => {
  try {
  const KIND = ${JSON.stringify(kind)};
  const TEXTS = ${JSON.stringify([[LONG, false], [TEXT, true]])};
  const SEL = ${JSON.stringify(CONTROLS[kind] ?? '')} + ', .m-tabs button';
  const CONTENT = ${JSON.stringify(CONTENT)};
  ${SLEEP_JS}
  ${VIS_JS}
  ${pollJs('wait', 60)}
  const kit = await import(new URL('../../lib/core/ui-kit.mjs', document.baseURI).href);
  const tabBtn = label => [...document.querySelectorAll('.m-tabs button')].find(b => vis(b) && b.textContent.includes(label));
  const goTab = async label => { const b = await wait(() => tabBtn(label)); if (!b) return false; b.click(); await sleep(500); return true };
  const rowBtn = label => [...document.querySelectorAll('.m-row-btn')].find(b => vis(b) && (b.querySelector('b')?.textContent ?? '').trim() === label);
  const openRow = async label => { if (!(await goTab('設定'))) return '找不到「設定」分頁'; const b = await wait(() => rowBtn(label)); if (!b) return '設定裡找不到「' + label + '」'; b.click(); await sleep(600); return '' };
  // 推一則失敗提示（手機呼叫端都不給 at，提示自己找底部控制項的位置）並量它：回空字串＝沒問題，否則是原因。主流程與 sweep 共用
  const rectText = r => [r.left, r.top, r.right, r.bottom].map(Math.round).join(',');
  const check = async (text, strict) => {
    kit.showResult('fail', text);
    await sleep(300);
    kit.pauseResult();   // 停住倒數，截圖才留得到
    const t = [...document.querySelectorAll('.asn-toast')].find(vis);
    if (!t) return '沒有出現結果提示';
    if ((t.querySelector('.asn-toast-text')?.textContent || '') !== text) return '提示的字不對';
    const tr = t.getBoundingClientRect();
    if (tr.top < 0 || tr.left < 0 || tr.right > innerWidth + 1 || tr.bottom > innerHeight + 1) return '提示沒有完整在畫面內：' + rectText(tr) + '（畫面 ' + innerWidth + 'x' + innerHeight + '）';
    const name = e => ((e.getAttribute('aria-label') || e.textContent || e.placeholder || '').trim().slice(0, 12)) || e.tagName.toLowerCase();
    const bad = [];
    for (const e of document.querySelectorAll(SEL)) {
      if (t.contains(e) || !vis(e) || e.closest(CONTENT) || (!strict && !e.closest('[data-toast-anchor], .m-tabs'))) continue;
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.left < tr.right && r.right > tr.left && r.top < tr.bottom && r.bottom > tr.top) bad.push(name(e));
    }
    if (bad.length) return '提示蓋到了控制項：' + [...new Set(bad)].join('、') + '（提示 ' + rectText(tr) + '）';
    if (KIND === 'relogin') {
      const d = [...document.querySelectorAll('.m-rl')].find(vis).getBoundingClientRect();
      if (tr.bottom > d.top + 1) return '提示要在整個抽屜上方：提示下緣 ' + Math.round(tr.bottom) + '，抽屜上緣 ' + Math.round(d.top);
    }
    return '';
  };
  const checkAll = async () => { for (const [text, strict] of TEXTS) { const r = await check(text, strict); if (r) return (strict ? '' : '長提示（' + text.length + ' 字）：') + r } return '' };
  let why = '';
  if (KIND === 'list') { if (!(await goTab('夥伴'))) why = '找不到「夥伴」分頁' }
  else if (KIND === 'notice') {
    if (!(await goTab('通知'))) why = '找不到「通知」分頁';
    else if (!(await wait(() => [...document.querySelectorAll('.m-notice-go button')].find(vis)))) why = '通知頁沒有待處理通知的去處列'
  }
  else if (KIND === 'chat') {
    // 開 App 就停在對話頁；line 外觀在對話頁時底下的分頁列收起來（找不到分頁鈕），所以先看輸入列已經在畫面上就不用切
    const inView = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= -1 && r.right <= innerWidth + 1 };
    const row = () => [...document.querySelectorAll('.m-chat .compose-row')].find(e => vis(e) && inView(e));
    if (!row() && !(await goTab('對話'))) why = '找不到「對話」分頁';
    else if (!(await wait(row))) why = '對話頁沒有輸入列'
  }
  else if (KIND === 'me') { why = await openRow('個人'); if (!why && !(await wait(() => [...document.querySelectorAll('.m-logout button')].find(vis)))) why = '個人頁沒有「登出」' }
  else if (KIND === 'cloud') { why = await openRow('雲端代理'); if (!why && !(await wait(() => [...document.querySelectorAll('.m-cloud')].find(vis)))) why = '雲端代理頁沒有出現' }
  else if (KIND === 'acct' || KIND === 'relogin') {
    why = await openRow('帳號');
    if (!why && !(await wait(() => [...document.querySelectorAll('.m-dv-my')].find(vis)))) why = '帳號頁沒有出現';
    if (!why && KIND === 'relogin') {
      const b = await wait(() => [...document.querySelectorAll('.m-dv-my .dv-devbtn.st-relogin')].find(vis), 200);
      if (!b) why = '帳號頁沒有「重新登入」鈕'; else { b.click(); if (!(await wait(() => [...document.querySelectorAll('.m-rl')].find(vis), 100))) why = '按了沒有開重新登入抽屜' }
    }
  }
  else if (KIND === 'devs') { why = await openRow('設備') }
  else if (KIND === 'sweep') { if (!(await goTab('設定'))) why = '找不到「設定」分頁' }
  else why = '不認得的情境 ' + KIND;
  if (why) return { ok: false, why };
  if (KIND === 'sweep') {
    // 逐一打開「設定」裡每一個內頁，各推一則提示、量有沒有蓋到該頁的控制項（不只我們想到的那幾頁）
    const rows = () => [...document.querySelectorAll('.m-set-list .m-row-btn')].filter(vis);
    const total = rows().length;
    if (total < 5) return { ok: false, why: '設定裡的列太少：' + total };
    const failed = []; const titles = [];
    for (let i = 0; i < total; i++) {
      if (!(await goTab('設定'))) return { ok: false, why: '回不到「設定」分頁' };
      const b = await wait(() => rows()[i]);
      if (!b) return { ok: false, why: '設定裡找不到第 ' + (i + 1) + ' 列' };
      const title = (b.querySelector('b')?.textContent ?? '').trim(); titles.push(title);
      b.click(); await sleep(700);
      const r = await checkAll();
      if (r) failed.push(title + '：' + r);
      kit.dismissResult();
      const back = [...document.querySelectorAll('.m-fourth .m-icon-btn')].find(e => vis(e) && e.getAttribute('aria-label') === '返回');
      if (back) { back.click(); await sleep(500) }
    }
    if (failed.length) return { ok: false, why: '這些設定內頁的提示有問題：' + failed.join('；') };
    return { ok: true, why: '設定內頁 ' + total + ' 個都沒有被蓋到：' + titles.join('、') };
  }
  await sleep(300);
  const r = await checkAll();
  if (r) return { ok: false, why: r };
  return { ok: true, why: '提示 ' + rectText([...document.querySelectorAll('.asn-toast')].find(vis).getBoundingClientRect()) };
  ${CATCH_END_JS}`

// sweep 要逐一打開每個設定內頁（每個情境約 18 秒），只在 412 寬跑三套外觀；其餘情境都是 三套外觀 × 兩種寬度
const CASES = TOAST_FOOT_KINDS.flatMap(kind => TOAST_FOOT_SKINS.flatMap(skin => (kind === 'sweep' ? [412] : TOAST_FOOT_WIDTHS).map(width => ({ kind, skin, width }))))
const nameOf = c => `m-toast-${c.kind}-${c.skin}-${c.width}`
const stateOf = c => ({
  signedIn: true,
  ...(c.kind === 'chat' ? { mtermview: true } : c.kind === 'notice' ? { mnotice: 'tab' } : { mlayout: true }),
  ...(c.kind === 'relogin' ? { relogin: 'base' } : {}),
  ...(c.skin === 'aero' ? {} : { skin: c.skin }),
})

export default {
  key: 'mToastFoot',
  kind: '手機結果提示避開底部控制項',
  source: probe => mToastFootProbeSource(probe.mToastFoot),
  // 都開減少動態。不帶 shot：帶了會被「畫面差異比對」（test/smoke/shots/ui-shots-lib.mjs 的 shotScenarios，種子＝帶 shot 的情境）收進去，
  // 一口氣多出幾十個手機情境，擠掉限量取樣的名額（ui-shots-diff.test.mjs 的設定頁情境數）；這裡量的是矩形不是畫面，失敗時 ASN_SMOKE_SHOTS 仍會存 fail-<名稱>.png
  scenarios: CASES.map(c => ({
    name: nameOf(c), page: 'pages/m/m.html', ...(c.width === 412 ? {} : { width: c.width }), state: stateOf(c),
    ready: c.kind === 'chat' ? '#app.m .m-term-switch' : c.kind === 'notice' ? '#app.m .m-notice .msg' : '#app.m .m-row-btn', probe: { mToastFoot: c.kind }, reducedMotion: true,
  })),
}
