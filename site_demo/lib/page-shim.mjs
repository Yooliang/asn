import { DEMO_BACKEND_JS } from './demo-backend.mjs'
import { DEFAULT_SCENARIO, SCENARIOS, SCENARIO_KEY, scenarioOf } from './scenarios.mjs'
import { liffRouteJs } from './liff-page.mjs'

const STORAGE_JS = `(() => {
  const make = () => {
    const m = new Map();
    return {
      getItem: k => (m.has(String(k)) ? m.get(String(k)) : null), setItem: (k, v) => { m.set(String(k), String(v)) },
      removeItem: k => { m.delete(String(k)) }, clear: () => m.clear(), key: i => [...m.keys()][i] ?? null, get length() { return m.size },
    };
  };
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { configurable: true, value: make() });
})();`

// 預覽頁一律不通往站外：點到不同源的連結（含 target=_blank、滑鼠中鍵）不導覽、不開新分頁，window.open 什麼都不做。站內連結照舊。
// 用捕獲階段攔：畫面自己的點擊處理再怎麼停止傳遞，也在這一關之後。
export const LINKS_JS = `(() => {
  const external = a => { try { return new URL(a.href, location.href).origin !== location.origin } catch { return true } };
  const guard = e => {
    const a = e.target instanceof Element ? e.target.closest('a[href], area[href]') : null;
    if (!a || !external(a)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.open = () => null;
  for (const type of ['click', 'auxclick']) document.addEventListener(type, guard, true);
})();`

// 放在目錄頁的框裡時：畫面自己搶焦點、捲到某一列，只能捲自己裡面，不可以把目錄頁一起帶走
const FRAMED_JS = `(() => {
  if (window.parent === window) return;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (o) { return focus.call(this, { ...o, preventScroll: true }) };
  const shift = (pos, start, size, boxStart, boxSize) => {
    if (pos === 'center') return start + size / 2 - (boxStart + boxSize / 2);
    if (pos === 'end') return start + size - (boxStart + boxSize);
    if (pos === 'nearest') return start < boxStart ? start - boxStart : Math.max(0, start + size - (boxStart + boxSize));
    return start - boxStart;
  };
  Element.prototype.scrollIntoView = function (arg) {
    const o = typeof arg === 'object' ? arg : { block: arg === false ? 'end' : 'start' };
    for (let p = this.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const s = getComputedStyle(p), r = this.getBoundingClientRect(), b = p.getBoundingClientRect();
      if (/(auto|scroll)/.test(s.overflowY)) p.scrollTop += shift(o.block ?? 'start', r.top, r.height, b.top, b.height);
      if (/(auto|scroll)/.test(s.overflowX)) p.scrollLeft += shift(o.inline ?? 'nearest', r.left, r.width, b.left, b.width);
    }
  };
})();`

const SEND_SET_JS = `const sendSet = async payload => {
    for (let i = 0; i < 200; i++) {
      const heard = window.__smokeListeners?.['asn:set'];
      if (heard?.length) return heard.forEach(fn => fn({ payload }));
      await new Promise(r => setTimeout(r, 50));
    }
    console.error('[預覽] 畫面沒有收指令的入口：' + payload.op);
  };`

export const DEMO_REFUSED_TEXT = '示範站不會真的執行這個動作'
export const REFUSE_JS = `(() => {
  window.__smokeAround.push(async (cmd, args, next) => {
    try { return await next(cmd, args) } catch (e) {
      if (!/^command \\S+ not found$/i.test(String(e?.message ?? e))) throw e;
      console.info('[預覽] 沒有假資料的指令：' + cmd);
      throw ${JSON.stringify(DEMO_REFUSED_TEXT)};
    }
  });
})();`

export const FRAME_JS = `(() => {
  const native = new URLSearchParams(location.search).get('frame') === '0';
  window.__smokeAround.push(async (cmd, args, next) => (cmd === 'frame_native' ? native : next(cmd, args)));
})();`

export const skinJs = skins => `(() => {
  const SKINS = ${JSON.stringify(skins)};
  const asked = new URLSearchParams(location.search).get('skin');
  let want = SKINS.includes(asked) ? asked : null;
  if (want) localStorage.setItem('asnSkin', want);
  window.__smokeAround.push(async (cmd, args, next) => {
    const r = await next(cmd, args);
    if (!want || cmd !== 'store_load' || args?.name !== 'me' || typeof r !== 'string') return r;
    const me = JSON.parse(r);
    return JSON.stringify({ ...me, skin: want, mobilePrefs: { ...(me.mobilePrefs ?? {}), skin: want } });
  });
  ${SEND_SET_JS}
  const apply = value => {
    want = value;
    localStorage.setItem('asnSkin', value);
    return sendSet({ op: 'skin', value });
  };
  addEventListener('message', e => {
    if (e?.data?.type !== 'preview-skin' || e.source !== window.parent || e.origin !== location.origin) return;
    if (SKINS.includes(e.data.skin) && e.data.skin !== want) apply(e.data.skin);
  });
})();`

// 走到要看的狀態：依序點按鈕、等畫面出現。結果寫在 <html data-preview>（ready／failed），檢查腳本看它
export const stepsJs = steps => `(() => {
  const STEPS = ${JSON.stringify(steps)};
  const root = document.documentElement;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // within＝[外層選擇器, 外層裡要有的字]：同一種按鈕每一列都有時，指定是哪一列的
  const find = async (sel, text, clickable, within, tries = 200) => {
    for (let i = 0; i < tries; i++) {
      const el = [...document.querySelectorAll(sel)].find(e => e.getClientRects().length > 0 && !(clickable && e.disabled) && (!text || e.textContent.includes(text)) && (!within || e.closest(within[0])?.textContent.includes(within[1])));
      if (el) return el;
      await sleep(50);
    }
    return null;
  };
  const otherWidth = s => (s.below && window.innerWidth >= s.below) || (s.from && window.innerWidth < s.from);
  const patched = s => {
    if (s.override) window.__smokeOverride = { ...(window.__smokeOverride ?? {}), ...s.override };
    if (s.advance) { const now = Date.now.bind(Date); Date.now = () => now() + s.advance; }
    return !!(s.override || s.advance);
  };
  const run = async () => {
    if (!(await find('#app:not([v-cloak])'))) throw new Error('畫面沒有掛上');
    for (const s of STEPS) {
      if (otherWidth(s) || patched(s)) continue;
      const el = await find(s.click ?? s.fill ?? s.wait, s.text, !!(s.click || s.fill), s.within);
      if (!el) throw new Error('找不到 ' + (s.click ?? s.fill ?? s.wait) + (s.text ? '「' + s.text + '」' : ''));
      if (s.fill) { el.value = s.value; el.dispatchEvent(new Event('input', { bubbles: true })); await sleep(80) }
      if (s.click) { el.click(); await sleep(80) }
    }
  };
  const replay = async () => {
    for (let i = 0; i < 200 && !root.dataset.preview; i++) await sleep(50);
    for (const s of STEPS) {
      if (!(s.below || s.from) || otherWidth(s) || patched(s) || !s.click) continue;
      const el = await find(s.click, s.text, true, s.within, 20);
      if (el) { el.click(); await sleep(80) }
    }
  };
  addEventListener('message', e => {
    if (e?.data?.type === 'preview-resize' && e.source === window.parent && e.origin === location.origin) replay();
  });
  addEventListener('DOMContentLoaded', () => run().then(
    () => { root.dataset.preview = 'ready' },
    e => { root.dataset.preview = 'failed'; root.dataset.previewWhy = e.message; console.error('[預覽] ' + e.message) },
  ));
})();`

export const SCENARIO_JS = `(() => {
  const scenarioOf = ${scenarioOf.toString()};
  const pick = (search, stored) => scenarioOf(search, stored, ${JSON.stringify(SCENARIOS.map(s => s.id))}, ${JSON.stringify(DEFAULT_SCENARIO)});
  const KEY = ${JSON.stringify(SCENARIO_KEY)};
  const real = (() => { try { return localStorage } catch { return null } })();
  Object.defineProperty(window, '__demoRealStorage', { value: real });
  const stored = (() => { try { return real.getItem(KEY) } catch { return null } })();
  window.__demoScenario = pick(location.search, stored);
  addEventListener('storage', e => { if (e.key === KEY && pick(location.search, e.newValue) !== window.__demoScenario) location.reload() });
})();`

export const WEB_JS = "window.__demoScenario = 'web';"

export const pageShimSource = ({ backend, steps, skins, scenario = false, web = false, route = null }) => [...(scenario ? [SCENARIO_JS] : []), ...(web ? [WEB_JS] : []), STORAGE_JS, LINKS_JS, FRAMED_JS, backend, REFUSE_JS, ...(scenario ? [DEMO_BACKEND_JS] : []), FRAME_JS, ...(route === null ? [] : [liffRouteJs(route)]), skinJs(skins), stepsJs(steps)].join('\n')
