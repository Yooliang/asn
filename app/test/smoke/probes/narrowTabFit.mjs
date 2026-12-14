import { LIST_SHOWN_JS, OK_CATCH_END_JS, SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const CATS = ['me', 'advanced', 'notify', 'window']

export const narrowTabFitSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${LIST_SHOWN_JS}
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
    if (!b || !s || !ic) return { ok: false, why: where + '找不到第 4 格的按鈕、字或圖示' };
    const full = s.textContent.trim();
    if (!full || full === '通知') return { ok: false, why: where + '第 4 格的字應是內頁標題，實際「' + full + '」' };
    if (b.getAttribute('title') !== full) return { ok: false, why: where + '按鈕應帶全名（title＝「' + full + '」），實際「' + b.getAttribute('title') + '」' };
    const br = b.getBoundingClientRect(), sr = s.getBoundingClientRect(), ir = ic.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(s).fontSize) * 1.6;
    if (sr.height > lh) return { ok: false, why: where + '「' + full + '」折行了（字高 ' + Math.round(sr.height) + '，單行上限 ' + Math.round(lh) + '）' };
    if (b.scrollWidth > b.clientWidth + 1) return { ok: false, why: where + '按鈕內容超出按鈕（內容寬 ' + b.scrollWidth + '、按鈕寬 ' + b.clientWidth + '）' };
    if (ir.width < 17 || ir.height < 17) return { ok: false, why: where + '圖示被擠扁（' + Math.round(ir.width) + '×' + Math.round(ir.height) + '）' };
    if (ir.left < br.left - 1 || ir.right > br.right + 1) return { ok: false, why: where + '圖示跑出按鈕（圖示 ' + Math.round(ir.left) + '～' + Math.round(ir.right) + '，按鈕 ' + Math.round(br.left) + '～' + Math.round(br.right) + '）' };
    if (sr.left < br.left - 1 || sr.right > br.right + 1) return { ok: false, why: where + '字跑出按鈕' };
    if (br.right > W + 1) return { ok: false, why: where + '按鈕超出視窗' };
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
