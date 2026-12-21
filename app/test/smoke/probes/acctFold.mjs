import { CATCH_END_JS, SHOWN_JS, SLEEP_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

const MANY = 11
const DESK = { signedIn: true, devicesPage: true, roster: 'resets', localAcct: true }

export const acctFoldProbeSource = ({ acctFold }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const narrow = ${JSON.stringify(acctFold === 'narrow')};
  if (narrow) {
    const tab = () => [...document.querySelectorAll('button, [role=tab]')].find(b => shown(b) && b.textContent.trim() === '設定');
    for (let i = 0; i < 60 && !tab(); i++) await sleep(100);
    if (!tab()) return { ok: false, why: '窄版找不到「設定」分頁' };
    tab().click();
    await sleep(50);
  }
  const open = narrow ? '帳號' : '';
  ${openSettingRowJs()}
  const head = v => [...document.querySelectorAll('[data-vendor="' + v + '"] > header')].find(shown);
  const toggle = v => head(v)?.querySelector('button[aria-expanded]');
  const addsOf = v => [...(head(v)?.querySelectorAll('button[data-adds]') ?? [])];
  const wait = async f => { for (let i = 0; i < 40 && !f(); i++) await sleep(100); return !!f() };
  const page = kind => [...document.querySelectorAll('.ad-page[data-add="' + kind + '"]')].find(shown);
  for (let i = 0; i < 60 && !toggle('claude'); i++) await sleep(100);
  await sleep(400);
  for (const v of ['claude', 'gemini']) {
    const h = head(v), b = toggle(v);
    if (!h || !b) return { ok: false, why: v + ' 那一列沒有收合鈕' };
    h.scrollIntoView({ block: 'center' });
    await sleep(100);
    const cs = getComputedStyle(b);
    if (cs.backgroundImage !== 'none' || cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(cs.borderTopWidth) > 0) return { ok: false, why: v + ' 收合鈕還有底色或框：' + [cs.backgroundColor, cs.backgroundImage.slice(0, 40), cs.borderTopWidth].join(' ') };
    const r = h.getBoundingClientRect(), buttons = addsOf(v);
    const right = buttons.length ? buttons[0].getBoundingClientRect().left - 2 : r.right - 3;
    for (const [x, y] of [[r.left + 3, r.top + 3], [r.left + 3, r.bottom - 4], [right, r.top + 3], [right, r.bottom - 4], [(r.left + right) / 2, (r.top + r.bottom) / 2]]) {
      if (document.elementFromPoint(x, y)?.closest('button') !== b) return { ok: false, why: v + ' 那一列點不到收合：列寬高 ' + Math.round(r.width) + 'x' + Math.round(r.height) + '、點 ' + Math.round(x - r.left) + ',' + Math.round(y - r.top) };
    }
    const was = b.getAttribute('aria-expanded');
    document.elementFromPoint(right, (r.top + r.bottom) / 2).click();
    await sleep(100);
    if (toggle(v).getAttribute('aria-expanded') === was) return { ok: false, why: v + ' 點列尾沒有展開或收合' };
    const labels = addsOf(v).map(x => x.textContent.trim()).join();
    if (labels !== (v === 'gemini' ? '' : narrow ? '＋' : '＋一般設備,＋雲端代理')) return { ok: false, why: v + ' 標題列的鈕不對：' + labels };
    const now = head(v).getBoundingClientRect(), name = toggle(v).querySelector('b').getBoundingClientRect();
    for (const add of addsOf(v)) {
      const a = add.getBoundingClientRect(), label = add.textContent.trim();
      if (add.scrollWidth > add.clientWidth + 1 || a.right > now.right + 1 || a.left < now.left - 1) return { ok: false, why: v + ' 的「' + label + '」放不下' };
      if (document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2)?.closest('button') !== add) return { ok: false, why: v + ' 的「' + label + '」被收合鈕蓋住' };
      if (name.right > a.left - 2 && name.bottom > a.top + 1 && name.top < a.bottom - 1) return { ok: false, why: v + ' 名稱壓到「' + label + '」' };
    }
  }
  if (toggle('claude').getAttribute('aria-expanded') !== 'true') toggle('claude').click();
  await sleep(100);
  const backs = [['pc', 'link'], ['agent', 'link']];
  if (narrow) backs.push(['pc', 'head'], ['agent', 'system']);
  for (const [kind, how] of backs) {
    const go = addsOf('claude').find(x => x.getAttribute('data-adds') === (narrow ? 'pick' : kind));
    if (!go) return { ok: false, why: 'Claude 那一列沒有 ' + kind + ' 鈕' };
    go.click();
    if (narrow) {
      const item = () => [...document.querySelectorAll('.m-ops-item[data-pick="' + kind + '"]')].find(shown);
      if (!await wait(item)) return { ok: false, why: '窄版按「＋」沒有升起 ' + kind + ' 選項的抽屜' };
      item().click();
    }
    if (!await wait(() => page(kind))) return { ok: false, why: '按標題列的鈕沒有到 ' + kind + ' 那一頁' };
    await sleep(200);
    const link = page(kind).querySelector('.ad-back');
    if (link.textContent.trim() !== '← 帳號') return { ok: false, why: kind + ' 頁上面的返回不是「← 帳號」：' + link.textContent.trim() };
    if (how === 'link') link.click();
    else if (how === 'head') {
      const up = [...document.querySelectorAll('.m-icon-btn[aria-label="返回"]')].find(shown);
      if (!up) return { ok: false, why: '窄版找不到左上返回' };
      up.click();
    } else history.back();
    if (!await wait(() => toggle('claude') && !page(kind))) return { ok: false, why: kind + ' 頁用 ' + how + ' 返回沒有回帳號頁' };
    await sleep(300);
    if (!toggle('claude')) return { ok: false, why: kind + ' 頁用 ' + how + ' 返回後又離開了帳號頁' };
    if (toggle('claude').getAttribute('aria-expanded') !== 'true') return { ok: false, why: '返回後 Claude 又收起來了（' + how + '）' };
  }
  return { ok: true, why: '' };
  ${CATCH_END_JS}`

const scene = (name, skin, extra = {}) => ({ name, page: 'pages/list/list.html', width: 1100, height: 800, state: { ...DESK, ...(skin ? { skin } : {}) }, ready: '#app.win .dv-my .dv-vtoggle', probe: { acctFold: 'wide' }, ...extra })

export default {
  key: 'acctFold',
  kind: '帳號頁廠商列整列可點檢查',
  source: probe => acctFoldProbeSource(probe),
  table: (scenario, t) => {
    if (!scenario.probe?.acctFold) return undefined
    const one = t.acct_roster.accounts[0]
    return { acct_roster: { ...t.acct_roster, accounts: Array.from({ length: MANY }, (_, i) => (i ? { ...one, account: `u${i}@example.com` } : one)) } }
  },
  scenarios: [
    scene('list-acct-fold', ''),
    scene('list-acct-fold-modern', 'modern'),
    scene('list-acct-fold-line', 'line'),
    scene('list-acct-fold-narrow', '', { width: 360, ready: '#app.win', probe: { acctFold: 'narrow' } }),
  ],
}
