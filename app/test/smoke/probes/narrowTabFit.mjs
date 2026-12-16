import { judgeTabFit } from '../lib/narrow-tab-fit-judge.mjs'
import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const CATS = ['me', 'advanced', 'notify', 'window', 'launch', 'usage']

export const narrowTabFitSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
  const judgeTabFit = ${judgeTabFit.toString()};
  const px = () => { const a = document.querySelector('#app'); const v = a && a.__vue_app__; const c = v && v._container && v._container._vnode && v._container._vnode.component; return c && c.proxy };
  const until = async (f, n = 60) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const list = () => document.querySelector('.shell > .list-pane');
  const backBtn = () => document.querySelector('.chat-area .m-chathead .m-back');
  const fourth = () => { const b = [...document.querySelectorAll('.list-pane .m-tabs button[role="tab"]')]; return b[b.length - 1] };
  const W = window.innerWidth;
  if (shown(backBtn())) { backBtn().click(); if (!await until(() => listShown(list()) && !shown(backBtn()))) return { ok: false, why: '「回夥伴」沒有回到名單' } }
  const api = px();
  if (!api || !api.narrowFourth) return { ok: false, why: '拿不到名單頁的 narrowFourth' };
  for (const cat of ${JSON.stringify(CATS)}) {
    const where = '寬 ' + W + ' 設定「' + cat + '」第 4 格：';
    if (api.narrowFourth.open({ kind: 'setting', cat }) !== true) return { ok: false, why: where + 'open 回 false' };
    if (!await until(() => shown(document.querySelector('.nf-host')))) return { ok: false, why: where + '內頁沒出現' };
    const b = fourth(), s = b && b.querySelector('span:not(.red)'), ic = b && b.querySelector('.m-tab-ic');
    if (!b || !s) return { ok: false, why: where + '找不到第 4 格的按鈕或字' };
    const br = b.getBoundingClientRect(), sr = s.getBoundingClientRect(), ir = ic && ic.getBoundingClientRect();
    const bad = judgeTabFit({
      full: s.textContent.trim(), title: b.getAttribute('title'), spanH: sr.height, lineMax: parseFloat(getComputedStyle(s).fontSize) * 1.6,
      scrollW: b.scrollWidth, clientW: b.clientWidth, expectIcon: true, inset: parseFloat(getComputedStyle(document.querySelector('.list-pane .m-tabs .m-ind')).borderLeftWidth) || 0,
      icon: ic ? { display: getComputedStyle(ic).display, width: ir.width, height: ir.height, left: ir.left, right: ir.right } : null,
      bLeft: br.left, bRight: br.right, sLeft: sr.left, sRight: sr.right, W
    });
    if (bad) return { ok: false, why: where + bad };
    document.querySelector('.nf-host .m-back, .nf-host .nf-back, .m-chathead .m-back')?.click();
    if (!await until(() => !shown(document.querySelector('.nf-host')))) { api.narrowFourth.close(); await sleep(200) }
  }
  ${OK_CATCH_END_JS}`

const scene = (width, skin) => ({ name: 'list-narrow-tab-fit-' + width + (skin ? '-' + skin : ''), page: 'pages/list/list.html', width, height: 780, state: { signedIn: true, partnerTab: true, ...(skin ? { skin } : {}) }, ready: '#app.win .m-tabs button[data-tab="chats"]', probe: { narrowTabFit: true } })

export default {
  key: 'narrowTabFit',
  kind: '電腦窄版第 4 格借用時分頁字不折行、圖示不被擠出',
  source: () => narrowTabFitSource(),
  scenarios: [320, 360, 390].flatMap(w => [scene(w, ''), scene(w, 'modern'), scene(w, 'line')]),
}
