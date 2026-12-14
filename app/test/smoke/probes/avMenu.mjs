import { SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const avMenuProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const menu = () => document.querySelector('.me-av .av-menu');
  const open = async () => {
    if (!menu()) document.querySelector('.me-dp').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await sleep(100);
    return shown(menu());
  };
  const press = el => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, { bubbles: true, cancelable: true })); };
  const cases = [
    ['點選單外面', () => press(document.querySelector('.me-info'))],
    ['按 Esc', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
    ['視窗失去焦點', () => window.dispatchEvent(new Event('blur'))],
  ];
  for (const [name, act] of cases) {
    if (!await open()) return { ok: false, why: '右鍵大頭貼沒有開出選單' };
    press(menu());
    await sleep(100);
    if (!shown(menu())) return { ok: false, why: '點選單裡面就收起來了' };
    act();
    await sleep(100);
    if (menu()) return { ok: false, why: name + '後頭像選單還開著' };
  }
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: String(e && e.stack || e) } }
})()`

export default {
  key: 'avMenu',
  kind: '電腦名單頁頭像選單收起',
  source: avMenuProbeSource,
  scenarios: [
    { name: 'list-av-menu-dismiss', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true }, ready: '#app.win .me-dp', probe: { avMenu: true }, shot: 'list-av-menu-dismiss.png' },
  ],
}
