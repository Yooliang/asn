// 每個預覽頁在畫面程式之前載入的腳本：假後台（冒煙那一套）前後再加上預覽需要的幾段。這裡的字串在瀏覽器裡執行。

// 一份只活在這個頁面裡的儲存：目錄頁的多個框同網域，用真的 localStorage 會互相蓋掉外觀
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

export const DATA_JS = `(() => {
  const core = window.__TAURI__.core, invoke = core.invoke;
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const copy = v => JSON.parse(JSON.stringify(v ?? null));
  let data = {};
  core.invoke = async (cmd, args) => {
    if (!has(data, cmd)) return invoke(cmd, args);
    const v = data[cmd];
    if (!v?.by) return copy(v);
    const k = args?.[v.by];
    return copy(has(v.values, k) ? v.values[k] : v.fallback);
  };
  ${SEND_SET_JS}
  addEventListener('message', e => {
    if (e?.data?.type !== 'preview-data' || e.source !== window.parent || e.origin !== location.origin) return;
    data = e.data.data ?? {};
    sendSet({ op: 'reload' });
  });
})();`

export const FRAME_JS = `(() => {
  const core = window.__TAURI__.core, invoke = core.invoke;
  let native = new URLSearchParams(location.search).get('frame') === '0';
  core.invoke = async (cmd, args) => (cmd === 'frame_native' ? native : invoke(cmd, args));
  addEventListener('message', e => {
    if (e?.data?.type !== 'preview-frame' || e.source !== window.parent || e.origin !== location.origin) return;
    native = e.data.show === false;
    document.documentElement.classList.toggle('frame-native', native);
  });
})();`

// 網址帶 ?skin= 時蓋掉存檔裡的外觀（開機前由 skin-boot.js 讀本機偏好，開機後畫面以存檔為準，兩邊都要給）
export const skinJs = skins => `(() => {
  const SKINS = ${JSON.stringify(skins)};
  const asked = new URLSearchParams(location.search).get('skin');
  let want = SKINS.includes(asked) ? asked : null;
  if (want) localStorage.setItem('asnSkin', want);
  const core = window.__TAURI__.core, invoke = core.invoke;
  core.invoke = async (cmd, args) => {
    const r = await invoke(cmd, args);
    if (!want || cmd !== 'store_load' || args?.name !== 'me' || typeof r !== 'string') return r;
    const me = JSON.parse(r);
    return JSON.stringify({ ...me, skin: want, mobilePrefs: { ...(me.mobilePrefs ?? {}), skin: want } });
  };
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
      const el = await find(s.click ?? s.wait, s.text, !!s.click, s.within);
      if (!el) throw new Error('找不到 ' + (s.click ?? s.wait) + (s.text ? '「' + s.text + '」' : ''));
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

// backend＝冒煙的假時鐘＋假後台原始碼
export const pageShimSource = ({ backend, steps, skins }) => [STORAGE_JS, LINKS_JS, FRAMED_JS, backend, FRAME_JS, skinJs(skins), DATA_JS, stepsJs(steps)].join('\n')
