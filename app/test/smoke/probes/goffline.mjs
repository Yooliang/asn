// 冒煙探測「電腦群組離線人數檢查」（probe.goffline）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { ARIA_OFFLINE_GUARD_JS, BTN_LABEL_GUARD_JS, ESC_JS, FONTS_READY_JS, NAMEPLATE_WIDE_GUARD_JS, NAT_JS, OFFLINE_FIT_JS, OFFLINE_NAMES_GUARD_JS, SLEEP_JS, WNAT_JS } from '../smoke-probe-js.mjs'

export const gofflineProbeSource = ({ goffline }) => `(async () => {
  const want = ${JSON.stringify(goffline)};
  ${SLEEP_JS}
  const vis = sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent !== null || getComputedStyle(e).position === 'fixed');
  const rows = () => [...document.querySelectorAll('.offline-menu .menu-note, .chat-area .m-offline-menu li')].map(e => e.textContent.trim());
  ${ESC_JS}
  let btn = null;
  for (let i = 0; i < 30 && !btn; i++) { btn = vis(".mbar .mbtn-offline, .chat-area .m-chathead .m-offline-btn")[0] || null; if (!btn) await sleep(100) }
  const narrowHead = document.querySelector('.chat-area .m-chathead');
  if (want.center) {
    const pl = document.querySelector('.mbar .mbar-plate'), bar = document.querySelector('.mbar');
    if (!pl || !bar) return { ok: false, why: '找不到名牌或標題列' };
    const p = pl.getBoundingClientRect(), m = bar.getBoundingClientRect(), diff = (p.left + p.right) / 2 - (m.left + m.right) / 2;
    ${WNAT_JS}
    ${NAT_JS}
    window.__center = { plateCenter: (p.left + p.right) / 2, barCenter: (m.left + m.right) / 2, diff, width: p.width, natural: nat, wdiff };
    ${NAMEPLATE_WIDE_GUARD_JS}
    if (Math.abs(diff) > 4) return { ok: false, why: '名牌沒有置中：名牌中心 ' + (p.left + p.right) / 2 + '、標題列中心 ' + (m.left + m.right) / 2 + '、差 ' + diff };
  }
  if (want.none) return btn ? { ok: false, why: '不該出現「離線」按鈕，卻看得到' } : { ok: true, why: window.__center ? '名牌中心差 ' + window.__center.diff + '、名牌寬 ' + window.__center.width + '／內容寬 ' + window.__center.natural : '' };
  if (!btn) return { ok: false, why: '現代外觀的群組頂端沒有「N 人離線」' };
  if (want.scroll) {
    btn.click(); await sleep(300);
    const menu = document.querySelector('.chat-area .m-offline-menu, .offline-menu');
    if (!menu) return { ok: false, why: '名單沒打開' };
    const cs = getComputedStyle(menu), mr = menu.getBoundingClientRect();
    const rowsAll = [...menu.children];
    if (mr.bottom > innerHeight + 1 || mr.top < -1) return { ok: false, why: '名單超出視窗：上 ' + mr.top + '、下 ' + mr.bottom + '、視窗高 ' + innerHeight };
    const over = menu.scrollHeight - menu.clientHeight;
    if (want.scroll === 'few') return over > 1 || cs.overflowY === 'scroll' ? { ok: false, why: '列數少卻出現捲軸：多出 ' + over + '、overflow-y ' + cs.overflowY } : { ok: true, why: '列數少，沒有捲軸、名單下緣 ' + mr.bottom };
    if (rowsAll.length < want.count) return { ok: false, why: '名單列數 ' + rowsAll.length + ' 少於 ' + want.count };
    if (over <= 1) return { ok: false, why: '列數多卻沒有超出名單高度，量不出可捲動' };
    if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll') return { ok: false, why: '名單超出高度但 overflow-y 是 ' + cs.overflowY };
    menu.scrollTop = menu.scrollHeight; await sleep(150);
    const last = rowsAll[rowsAll.length - 1].getBoundingClientRect(), box = menu.getBoundingClientRect();
    if (menu.scrollTop <= 0) return { ok: false, why: '名單捲不動' };
    if (last.bottom > box.bottom + 1 || last.bottom > innerHeight + 1 || last.top < box.top - 1) return { ok: false, why: '捲到底後最後一列仍看不到：列下緣 ' + last.bottom + '、名單下緣 ' + box.bottom + '、視窗高 ' + innerHeight };
    return { ok: true, why: '名單高 ' + box.height + '／內容高 ' + menu.scrollHeight + '／視窗高 ' + innerHeight };
  }
  ${BTN_LABEL_GUARD_JS}
  ${ARIA_OFFLINE_GUARD_JS}
  if (want.fit) {
    // 字型還沒載好時量出來的寬度都不準：先等字型，再每 100ms 量一次、最多 6 秒，這一輪的條件全部成立才往下（#1955）
    ${FONTS_READY_JS}
    const pl = document.querySelector(narrowHead ? '.chat-area .m-chathead .m-plate' : '.mbar .mbar-plate');
    ${OFFLINE_FIT_JS}
    if (want.ell && !ell) return { ok: false, why: '長名字沒有出現省略號（名牌寬 ' + p.width + '、視窗 ' + innerWidth + '、按鈕左 ' + b.left + '、名牌右 ' + p.right + '）' };
    window.__note = '按鈕左緣 ' + b.left + '／名牌右緣 ' + p.right + '／省略號 ' + ell;
    window.__fit = { btnLeft: b.left, plateRight: p.right, btnRight: b.right, vw: innerWidth, ell };
  }
  btn.click(); await sleep(250);
  ${OFFLINE_NAMES_GUARD_JS}
  if (btn.getAttribute('aria-expanded') !== 'true') return { ok: false, why: '打開後 aria-expanded 不是 true' };
  esc(); await sleep(200);
  if (rows().length) return { ok: false, why: 'Esc 關不掉名單' };
  btn.click(); await sleep(250);
  if (!rows().length) return { ok: false, why: '第二次點不開名單' };
  const backdrop = narrowHead && narrowHead.querySelector('.m-plus-back');
  if (narrowHead && !backdrop) return { ok: false, why: '窄版名單打開時沒有背板，點外面關不掉' };
  if (backdrop) backdrop.click(); else document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await sleep(200);
  if (rows().length) return { ok: false, why: '點外面關不掉名單' };
  return { ok: true, why: window.__note || (window.__center ? '名牌中心差 ' + window.__center.diff + '、名牌寬 ' + window.__center.width + '／內容寬 ' + window.__center.natural : '') };
})()`

export default {
  key: 'goffline',
  kind: '電腦群組離線人數檢查',
  source: probe => gofflineProbeSource(probe),
}
