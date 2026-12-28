import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const LIB = fileURLToPath(new URL('../../../src-tauri/src/lib.rs', import.meta.url))
const MARK = '#[cfg(not(desktop))]\n    let builder = builder.invoke_handler('

export const WINDOW_COMMANDS = ['win_ctl', 'frame_native', 'show_main', 'main_visible', 'chat_visible', 'window_watched', 'open_windows', 'main_layout', 'show_toast', 'shake', 'open_chat', 'open_panel', 'close_chats', 'close_panels']

export const PHONE_NOT_YET = Object.freeze({
  acct_roster: '第 6 步：帳號列表改走手機自己的指令',
  acct_remote_list: '第 6 步：別台的帳號清單改走手機自己的指令',
})

export const PHONE_ROSTER = Object.freeze([
  { id: 'P', agents: [] },
  { id: 'M1', name: '辦公室電腦', agents: [{ name: 'demo', status: 'idle', cwd_label: 'demo' }] },
])

export function phoneCommands(source = fs.readFileSync(LIB, 'utf8')) {
  const block = source.replace(/\r\n/g, '\n').split(MARK)[1]?.split(']);')[0]
  if (!block) throw new Error('lib.rs 找不到手機版指令清單')
  const body = block.slice(block.indexOf('[') + 1).replace(/\/\/.*$/gm, '').replace(/#\[[^\]]*\]/g, '')
  return body.split(',').map(s => s.trim().split('::').pop()).filter(Boolean)
}

export const phoneShellProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const shell = () => document.querySelector('.shell');
  const only = () => (shell().classList.contains('only-list') ? 'list' : shell().classList.contains('only-chat') ? 'chat' : '');
  if (!await until(() => only() !== '')) return { ok: false, why: '沒有走窄版：' + shell().className };
  if (shown(document.querySelector('.titlebar'))) return { ok: false, why: '手機上還畫著自畫的標題列' };
  if ([...document.querySelectorAll('.rz')].some(shown)) return { ok: false, why: '手機上還有拖邊把手' };
  const back = () => document.querySelector('.chat-area .m-chathead .m-back');
  const goList = async () => {
    if (only() === 'list') return true;
    if (!await until(() => shown(back()))) return false;
    back().click();
    return until(() => only() === 'list');
  };
  if (!await goList()) return { ok: false, why: '回不到名單：' + shell().className };
  if ([...document.querySelectorAll('.shell > .list-pane .rail')].some(shown)) return { ok: false, why: '左邊還畫著設備頁籤直欄，窄版名單要直接列全部設備' };
  const m1Head = () => [...document.querySelectorAll('.shell > .list-pane .g-head')].find(b => shown(b) && b.textContent.includes('辦公室電腦'));
  if (!await until(() => !!m1Head())) return { ok: false, why: '名單沒有別台電腦（M1）那一組' };
  await sleep(300);
  if ([...document.querySelectorAll('.ng-card')].some(shown)) return { ok: false, why: '手機上還畫著新手引導卡' };
  if ([...document.querySelectorAll('.ad-wrap')].some(shown)) return { ok: false, why: '手機名單底下畫著電腦版的橫幅' };
  if (document.querySelector('.me-this')) return { ok: false, why: '手機上還寫著「這台電腦」' };
  const row = () => [...document.querySelectorAll('.shell > .list-pane .buddy:not(.term-buddy)')].find(b => shown(b) && b.textContent.includes('demo'));
  if (!await until(() => !!row())) return { ok: false, why: '名單沒有夥伴列' };
  const menu = () => document.querySelector('.buddy-menu');
  row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 220 }));
  if (!await until(() => shown(menu()))) return { ok: false, why: '長按夥伴沒有開出選單' };
  await sleep(200);
  if (menu().querySelector('[aria-describedby="buddy-why-console"]')) return { ok: false, why: '手機的長按選單還有切換視窗那一列' };
  menu().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  if (!await until(() => !menu())) return { ok: false, why: '長按選單收不起來' };
  row().click();
  if (!await until(() => only() === 'chat')) return { ok: false, why: '點夥伴後沒有切到對話欄：' + shell().className };
  if (!await goList()) return { ok: false, why: '從對話頁按返回後沒有回名單' };
  const plus = () => [...document.querySelectorAll('.nsw-pg[data-page="partners"] .m-head .m-plus-wrap > button')].find(shown);
  if (!await until(() => !!plus())) return { ok: false, why: '名單沒有新增鈕' };
  plus().click();
  const add = () => [...document.querySelectorAll('.m-plus-menu [role="menuitem"]')].find(b => b.textContent.includes('開新夥伴'));
  if (!await until(() => !!add())) return { ok: false, why: '新增鈕沒有開出選單' };
  add().click();
  const devices = () => [...document.querySelectorAll('.partner-dlg .pdevice')];
  if (!await until(() => devices().length > 0)) return { ok: false, why: '開新夥伴對話框沒有任何設備' };
  await sleep(300);
  if (devices().some(d => d.dataset.node === 'P')) return { ok: false, why: '手機的開新夥伴清單列了手機自己' };
  if (devices().some(d => d.getAttribute('aria-checked') === 'true')) return { ok: false, why: '手機的開新夥伴對話框預先選了設備' };
  const cancel = () => [...document.querySelectorAll('.partner-dlg button')].find(b => shown(b) && b.textContent.trim() === '取消');
  if (!cancel()) return { ok: false, why: '開新夥伴對話框沒有取消鈕' };
  cancel().click();
  if (!await until(() => !shown(document.querySelector('.partner-dlg')))) return { ok: false, why: '開新夥伴對話框關不掉' };
  const tab = key => document.querySelector('.list-pane .m-tabs button[data-tab="' + (({ partners: 'list', settings: 'me' })[key] || key) + '"]');
  if (!await until(() => !!tab('settings'))) return { ok: false, why: '沒有設定分頁' };
  const rows = () => [...document.querySelectorAll('.m-set-list .m-row-btn')].filter(shown);
  const nfBack = () => document.querySelector('.nf-host .m-head button[aria-label="返回"]');
  tab('settings').click();
  if (!await until(() => rows().length > 0)) return { ok: false, why: '設定首頁沒有任何一類' };
  const count = rows().length;
  for (let i = 0; i < count; i++) {
    if (!await until(() => rows().length === count)) return { ok: false, why: '回不到設定首頁（第 ' + (i + 1) + ' 類之前）' };
    rows()[i].click();
    if (!await until(() => shown(nfBack()))) return { ok: false, why: '第 ' + (i + 1) + ' 類沒有開出內頁' };
    await sleep(200);
    nfBack().click();
    if (!await until(() => !shown(nfBack()))) return { ok: false, why: '第 ' + (i + 1) + ' 類返回不了' };
  }
  const registered = new Set(${JSON.stringify(phoneCommands())});
  const asked = [...new Set(globalThis.__smokeMissing || [])].filter(c => !registered.has(c) && !(c in ${JSON.stringify(PHONE_NOT_YET)}));
  if (asked.length) return { ok: false, why: '手機上叫了沒有的指令：' + asked.sort().join('、') };
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: String(e && e.stack || e) } }
})()`

export const phoneWideProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${SHOWN_JS}
  const until = async (f, n = 40) => { for (let i = 0; i < n; i++) { if (f()) return true; await sleep(50) } return !!f() };
  const vis = s => [...document.querySelectorAll(s)].filter(shown);
  const name = e => (e.getAttribute('aria-label') || e.textContent || '').trim();
  const shell = () => document.querySelector('.shell');
  const tab = text => vis('.list-pane .m-tabs button, .list-pane .top-tabs button').find(b => b.textContent.trim() === text);
  if (!await until(() => !!tab('夥伴'))) return { ok: false, why: '寬版名單沒有分頁列' };
  if (/only-|narrow-frame/.test(shell().className)) return { ok: false, why: '寬度 1000 的手機還在走窄版：' + shell().className };
  if (vis('.titlebar').length || vis('.rz').length) return { ok: false, why: '手機寬版畫著視窗標題列或拖邊把手' };
  if (!await until(() => vis('.list-pane .buddy').some(b => b.textContent.includes('demo')))) return { ok: false, why: '寬版手機一打開看不到任何夥伴' };
  const rail = vis('.list-pane .rail button').map(name);
  if (rail.join('|') !== '辦公室電腦') return { ok: false, why: '設備頁籤應只有別台電腦，手機自己不列：' + rail.join('|') };
  if (vis('.hero-nav').length) return { ok: false, why: '沒有宣傳內容還畫著翻頁鈕' };
  vis('.list-pane .buddy').find(b => b.textContent.includes('demo')).click();
  const bar = () => vis('.chat-area .actionbar button').map(b => b.textContent.trim());
  if (!await until(() => ['通話', '終端', '管理'].every(t => bar().some(x => x.startsWith(t))))) return { ok: false, why: '寬版手機聊天頭部缺入口：' + bar().join('|') };
  if (!vis('.list-pane .buddy').length) return { ok: false, why: '開聊天後名單不見了' };
  if (history.state?.asnNarrow) return { ok: false, why: '寬版開聊天不該壓欄位返回記錄' };
  tab('通知').click();
  if (!await until(() => !!vis('.list-pane .asn-notice-feed').length)) return { ok: false, why: '寬版按「通知」左邊沒有通知清單' };
  tab('設定').click();
  if (!await until(() => vis('.list-pane .guide-item').length > 0)) return { ok: false, why: '寬版設定分頁沒有任何一類' };
  tab('夥伴').click();
  if (!await until(() => vis('.list-pane .buddy').some(b => b.textContent.includes('demo')))) return { ok: false, why: '從設定回不到夥伴清單' };
  const registered = new Set(${JSON.stringify(phoneCommands())});
  const asked = [...new Set(globalThis.__smokeMissing || [])].filter(c => !registered.has(c) && !(c in ${JSON.stringify(PHONE_NOT_YET)}));
  if (asked.length) return { ok: false, why: '手機上叫了沒有的指令：' + asked.sort().join('、') };
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: String(e && e.stack || e) } }
})()`

const scene = width => ({ name: `list-phone-shell-${width}`, shot: `list-phone-shell-${width}.png`, page: 'pages/list/list.html', width, height: 760,state: { signedIn: true, partnerTab: true }, ready: '#app.win .shell.merged', probe: { phoneShell: true } })
const wide = { name: 'list-phone-wide-1000', shot: 'list-phone-wide-1000.png', page: 'pages/list/list.html', width: 1000, height: 760, state: { signedIn: true, partnerTab: true }, ready: '#app.win .shell.merged', probe: { phoneShell: 'wide' } }

export default {
  key: 'phoneShell',
  kind: '手機外殼載清單頁',
  source: probe => (probe?.phoneShell === 'wide' ? phoneWideProbeSource() : phoneShellProbeSource(probe)),
  table: s => (s.probe?.phoneShell ? { __phoneShell: true, __only: phoneCommands(), relay_list: { members: PHONE_ROSTER } } : undefined),
  scenarios: [scene(360), wide],
}
