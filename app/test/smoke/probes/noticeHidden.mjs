import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { OK_CATCH_END_JS, SLEEP_JS, pollJs } from '../smoke-probe-js.mjs'

const source = ({ wide }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${pollJs('waitFor', 80)}
  const page = () => ${wide ? "document.querySelector('.list-pane .asn-notice-feed.list')" : "document.querySelector('.nsw-pg[data-page=\"notice\"]')"};
  const all = s => [...(page()?.querySelectorAll(s) ?? [])];
  document.querySelector('${wide ? '.top-tabs .ttab-notice' : '.list-pane .m-tabs button[data-tab="notice"]'}').click();
  if (!await waitFor(() => { const r = page()?.getBoundingClientRect(); return r && r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1 })) return { ok: false, why: '通知頁沒有打開' };
  await sleep(400);
  const funnel = all('.m-notice-filter')[0];
  funnel?.click();
  await waitFor(() => all('.nt-chip').length > 0);
  all('.nt-chip').find(b => b.textContent.trim() === '額度').click();
  funnel?.click();
  const { core } = await import(new URL('./core-roster.mjs', location.href));
  core.markRead('notice:me');
  await sleep(100);
  if (all('.nt-hidden').length) return { ok: false, why: '沒有新通知，卻說有沒顯示的' };
  await core.pull('test', [{ id: '00000009-1111-4111-8111-111111111111', to_agent: core.windowName, from_node: core.selfNode, from_agent: 'ASN 通知', from_owner: true, kind: 'notice:device_key', body: '有別台設備第一次連到這台', created_at: new Date().toISOString() }]);
  if (!await waitFor(() => all('.nt-hidden').length === 1)) return { ok: false, why: '篩掉的新通知沒有寫出來' };
  const note = all('.nt-hidden')[0], r = note.getBoundingClientRect(), b = note.querySelector('button').getBoundingClientRect();
  if (note.textContent.trim() !== '有 1 則新通知不在這一類，還沒顯示全部顯示') return { ok: false, why: '字不對：' + note.textContent };
  if (r.left < 0 || r.right > innerWidth || b.right > innerWidth) return { ok: false, why: '那一行超出畫面' };
  const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  if (!note.contains(hit)) return { ok: false, why: '「全部顯示」被別的東西蓋住' };
  ${OK_CATCH_END_JS}`

const scenario = (name, x, probe = {}) => ({ name, page: 'pages/list/list.html', state: { signedIn: true, dnotice: 'merged' }, probe: { noticeHidden: true, ...probe }, shot: `${name}.png`, ...x })

export default {
  key: 'noticeHidden',
  kind: '通知頁篩掉的新通知提示檢查',
  source,
  scenarios: [
    ...SKIN_PAIRS.map(([skin, label]) => scenario(`list-390-notice-hidden-${label}`, { width: 390, height: 780, state: { signedIn: true, dnotice: 'merged', ...(skin ? { skin } : {}) }, ready: '#app.win .m-tabs button[data-tab="notice"]' })),
    scenario('list-notice-hidden', { width: 900, height: 640, ready: '#app.win .top-tabs .ttab-notice' }, { wide: true }),
  ],
}
