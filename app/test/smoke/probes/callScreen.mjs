import { OK_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const callScreenProbeSource = () => `(async () => {
  ${SLEEP_JS}
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const fail = why => ({ ok: false, why });
  const until = async f => { for (let i = 0; i < 40; i++) { if (f()) return true; await sleep(100) } return false };
  const ta = () => document.querySelector('.m-chat .composer textarea');
  const line = document.documentElement.dataset.skin === 'line';
  const dial = () => [...document.querySelectorAll(line ? '.m-head-call:not(.m-head-wake)' : '.m-chat .tool.icon.call')].find(vis);
  const screen = () => document.querySelector('body > .callview.mobile');
  if (!await until(() => vis(ta()) && dial())) return fail('找不到輸入框或通話鈕');
  const awake = [];
  globalThis.AsnAndroid.keepAwake = on => awake.push(on);
  const open = async () => {
    dial().click();
    if (!await until(screen)) return false;
    globalThis.__asnCallEvent(JSON.stringify({ t: 'perm', granted: true }));
    await sleep(100);
    return true;
  };
  if (!await open()) return fail('按通話鈕沒有開通話畫面');
  for (const [x, y] of [[innerWidth / 2, 8], [innerWidth / 2, innerHeight - 8], [innerWidth / 2, innerHeight / 2]]) if (!screen().contains(document.elementFromPoint(x, y))) return fail('通話畫面沒有在最上面：' + x + ',' + y);
  if (!screen().querySelector('.call-status').textContent.includes('聽你說')) return fail('沒有開始聽：' + screen().querySelector('.call-status').textContent);
  history.back();
  if (!await until(() => !screen())) return fail('返回鍵沒有掛斷');
  await sleep(500);
  if (!vis(ta())) return fail('返回鍵把對話也退掉了');
  if (history.state?.asnNarrow !== 'narrow-chat') return fail('掛斷後沒有停在對話那一筆瀏覽記錄：' + JSON.stringify(history.state));
  if (awake.join() !== 'true,false') return fail('螢幕常亮沒有開關：' + awake.join());
  if (!await open()) return fail('第二次開不起來');
  [...screen().querySelectorAll('button')].find(b => b.textContent.includes('掛斷')).click();
  if (!await until(() => !screen())) return fail('掛斷鈕沒有收掉通話畫面');
  await sleep(200);
  history.back();
  if (!await until(() => !vis(ta()))) return fail('掛斷之後返回鍵回不到名單');
  history.forward();
  if (!await until(() => vis(ta()))) return fail('回不到對話');
  ${OK_END_JS}`

const listNarrow = skin => ({ name: `list-call-${skin}`, page: 'pages/list/list.html', width: 360, height: 760, state: { signedIn: true, partnerTab: true, chatMsgs: true, lineDict: true, skin }, ready: '#app.win', probe: { callScreen: true } })

export default {
  key: 'callScreen',
  kind: '清單頁窄版手機通話檢查',
  source: () => callScreenProbeSource(),
  table: s => (s.probe?.callScreen ? { __phoneShell: true, relay_list: { members: [{ id: 'P', agents: [{ name: 'demo', status: 'idle', engine: 'claude', cwd_label: 'demo' }] }] } } : undefined),
  scenarios: ['aero', 'line'].map(listNarrow),
}
