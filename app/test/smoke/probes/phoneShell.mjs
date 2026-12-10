import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SHOWN_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

const LIB = fileURLToPath(new URL('../../../src-tauri/src/lib.rs', import.meta.url))
const MARK = '#[cfg(not(desktop))]\n    let builder = builder.invoke_handler('

export const WINDOW_COMMANDS = ['win_ctl', 'frame_native', 'show_main', 'main_visible', 'chat_visible', 'open_windows', 'main_layout', 'show_toast', 'shake', 'open_chat', 'open_panel', 'close_chats', 'close_panels']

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
  const row = () => [...document.querySelectorAll('.shell > .list-pane .buddy:not(.term-buddy)')].find(shown);
  if (!await until(() => !!row())) return { ok: false, why: '名單沒有夥伴列' };
  row().click();
  if (!await until(() => only() === 'chat')) return { ok: false, why: '點夥伴後沒有切到對話欄：' + shell().className };
  if (!await goList()) return { ok: false, why: '從對話頁按返回後沒有回名單' };
  const asked = (globalThis.__smokeMissing || []).filter(c => ${JSON.stringify(WINDOW_COMMANDS)}.includes(c));
  if (asked.length) return { ok: false, why: '手機上還在叫視窗指令：' + [...new Set(asked)].join('、') };
  return { ok: true, why: '' };
  } catch (e) { return { ok: false, why: String(e && e.stack || e) } }
})()`

const scene = width => ({ name: `list-phone-shell-${width}`, shot: `list-phone-shell-${width}.png`, page: 'pages/list/list.html', width, height: 760,state: { signedIn: true, partnerTab: true }, ready: '#app.win .shell.merged', probe: { phoneShell: true } })

export default {
  key: 'phoneShell',
  kind: '手機外殼載清單頁',
  source: phoneShellProbeSource,
  table: s => (s.probe?.phoneShell ? { __phoneShell: true, __only: phoneCommands() } : undefined),
  scenarios: [360, 900].map(scene),
}
