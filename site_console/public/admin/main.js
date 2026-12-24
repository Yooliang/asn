import { createApi } from './api.js';
import { finishBrowserLogin, startBrowserLogin } from './browser-login.mjs';
import { ANON_KEY, AUTH_BASE, RELAY_URL } from './config.mjs';
import { PAGES, pick } from './pages.js';
import { createSession } from './session.js';
import { isOpen } from './switch.js';

export const HOME = 'https://console.myasn.app';
export const OLD_HOST = 'asn-console.web.app';
const NOTICE_KEY = 'asnConsoleNotice';
const PROVIDERS = [['google', '用 Google 登入'], ['github', '用 GitHub 登入']];
export const NOTICES = {
  expired: '太久沒有動作，已經登出，請再登入一次',
  denied: '登入取消了',
  network: '連不上 ASN，請檢查網路後再登入一次',
  failed: '登入沒有完成，請再登入一次',
};

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k !== null));
  return node;
};

export function createAdmin({ root, win = window, fetchFn = (...a) => fetch(...a), pages = PAGES, open }) {
  const { sessionStorage: tab, localStorage: shared, location, history } = win;
  const session = createSession({ storage: tab, base: AUTH_BASE, anon: ANON_KEY, fetchFn });
  const run = createApi({ base: RELAY_URL, session, fetchFn });
  const boxes = new Map();
  let me = null;
  let shell = null;
  let shown = null;

  const screen = (...kids) => root.replaceChildren(el('main', { className: 'gate-card' }, el('h1', { textContent: 'ASN 管理後台' }), ...kids));
  const button = (textContent, onclick, className = 'act') => el('button', { type: 'button', textContent, onclick, className });

  function restart(notice = '') {
    if (notice) tab.setItem(NOTICE_KEY, notice);
    location.reload();
  }

  function askLogin(notice = '') {
    const say = el('p', { className: 'say', role: 'alert', textContent: notice });
    const go = async (provider) => {
      try {
        location.assign(await startBrowserLogin({ base: AUTH_BASE, provider, storage: tab, origin: location.origin, pathname: location.pathname }));
      } catch (e) {
        console.warn('[後台] 開不了登入頁', e);
        say.textContent = NOTICES.failed;
      }
    };
    screen(...PROVIDERS.map(([id, text]) => button(text, () => go(id), 'act wide')), say);
  }

  const leave = () => {
    session.leave();
    restart();
  };

  const meNow = async () => {
    const r = await run('me');
    return r.kind === 'ok' ? { kind: 'ok', actions: r.result?.actions ?? [] } : r;
  };

  async function enter() {
    const r = await meNow();
    if (r.kind === 'ok') {
      me = r;
      draw();
    } else if (r.kind === 'refused') screen(el('p', { textContent: '沒有權限' }), button('換一個帳號登入', leave));
    else if (r.kind === 'expired' || r.kind === 'out') askLogin(NOTICES.expired);
    else screen(el('p', { textContent: '連不上 ASN' }), button('再試一次', enter));
  }

  async function call(action, args) {
    const r = await run(action, args);
    if (r.kind === 'expired' || r.kind === 'out') restart('expired');
    if (r.kind === 'refused') {
      const again = await meNow();
      if (again.kind === 'refused' || (again.kind === 'ok' && again.actions.join() !== me.actions.join())) restart();
    }
    return r;
  }

  function boxOf(page) {
    const box = el('div', { className: 'page' });
    const fill = async () => {
      box.replaceChildren();
      try {
        await page.show(box, { call, fetchFn });
      } catch (e) {
        console.warn('[後台] 頁面打不開', e);
        box.replaceChildren(el('p', { className: 'say', textContent: '這一頁打不開' }), button('再試一次', fill));
      }
    };
    fill();
    return box;
  }

  function build() {
    const { menu } = pick(pages, me, '');
    const links = menu.map((p) => el('a', { href: `#/${p.id}`, textContent: p.name }));
    const none = el('p', { className: 'say', textContent: '沒有權限' });
    const body = el('div', { className: 'body' }, none);
    const nav = el('nav', { ariaLabel: '後台選單' }, el('b', { textContent: 'ASN 管理後台' }), ...links, button('登出', leave, 'out'));
    root.replaceChildren(el('div', { className: 'shell' }, nav, body));
    return { menu, links, none, body };
  }

  function draw() {
    if (!me) return;
    shell ??= build();
    const { page } = pick(pages, me, location.hash, shown);
    shown = page;
    shell.links.forEach((a, i) => (shell.menu[i] === page ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    shell.none.hidden = page !== null;
    if (page && !boxes.has(page.id)) {
      boxes.set(page.id, boxOf(page));
      shell.body.append(boxes.get(page.id));
    }
    for (const [id, box] of boxes) box.hidden = id !== page?.id;
  }

  const watch = () => {
    if (session.check() === 'expired') restart('expired');
  };
  const touch = () => {
    if (session.touch() === 'expired') restart('expired');
  };

  return {
    async start() {
      if (location.hostname === OLD_HOST) return location.replace(`${HOME}${location.pathname}${location.hash}`);
      if (!isOpen(shared, open)) return screen(el('p', { textContent: '還沒開放' }));
      win.addEventListener('hashchange', draw);
      win.addEventListener('pointerdown', touch, true);
      win.addEventListener('keydown', touch, true);
      win.addEventListener('visibilitychange', watch, true);
      win.setInterval(watch, 30_000);
      const back = await finishBrowserLogin({ base: AUTH_BASE, anon: ANON_KEY, storage: tab, search: location.search, fetchFn });
      if (location.search) history.replaceState(null, '', location.pathname + location.hash);
      if (back.ok) session.start(back);
      else if (back.code !== 'none') return askLogin(NOTICES[back.code] ?? NOTICES.failed);
      const state = session.check();
      if (state === 'in') return enter();
      const notice = state === 'expired' ? state : tab.getItem(NOTICE_KEY);
      tab.removeItem(NOTICE_KEY);
      return askLogin(NOTICES[notice] ?? '');
    },
  };
}

if (document.getElementById('admin')) createAdmin({ root: document.getElementById('admin') }).start();
