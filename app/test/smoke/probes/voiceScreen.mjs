import { OK_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const voiceScreenProbeSource = () => `(async () => {
  ${SLEEP_JS}
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const fail = why => ({ ok: false, why });
  const until = async f => { for (let i = 0; i < 40; i++) { if (f()) return true; await sleep(100) } return false };
  const ta = () => document.querySelector('.m-chat .composer textarea');
  const mic = () => [...document.querySelectorAll('.m-chat .tool.icon.dict, .m-chat .mc-dict')].find(vis);
  const screen = () => document.querySelector('.voice-screen');
  const emit = async e => { globalThis.__asnCallEvent(JSON.stringify(e)); await sleep(60) };
  const held = () => history.state?.sheet === 'voice' || history.state?.asnOverlay === true;
  if (!await until(() => ta() && mic())) return fail('找不到輸入框或麥克風');
  const awake = [];
  globalThis.AsnAndroid.keepAwake = on => awake.push(on);
  const typed = v => { ta().value = v; ta().dispatchEvent(new Event('input', { bubbles: true })) };
  const open = async () => {
    mic().click();
    if (!await until(screen)) return false;
    await emit({ t: 'perm', granted: true });
    return true;
  };
  typed('先打的字，');
  ta().focus();
  await sleep(200);
  if (!await open()) return fail('按麥克風沒有開語音畫面');
  if (document.activeElement === ta()) return fail('語音畫面開著，輸入框還有焦點（鍵盤會跳出來）');
  if (!held()) return fail('沒有佔一筆瀏覽記錄，返回鍵收不掉：' + JSON.stringify(history.state));
  await emit({ t: 'partial', text: '明天下午三點開會' });
  const line = screen().querySelector('.voice-text p').textContent;
  if (line !== '先打的字，明天下午三點開會') return fail('畫面上的字不對：' + line);
  const box = screen().getBoundingClientRect();
  if (box.width < innerWidth - 1 || box.height < innerHeight - 1) return fail('沒有蓋滿整個畫面');
  for (const [x, y] of [[innerWidth / 2, 8], [innerWidth / 2, innerHeight - 8], [innerWidth / 2, innerHeight / 2]]) if (!screen().contains(document.elementFromPoint(x, y))) return fail('語音畫面沒有在最上面：' + x + ',' + y);
  for (const b of screen().querySelectorAll('button')) {
    const r = b.getBoundingClientRect();
    if (r.height < 44 || r.width < 44) return fail('按鈕小於 44px：' + b.textContent);
    if (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight) return fail('按鈕超出畫面：' + b.textContent);
    if (r.width > 72) return fail('按鈕要小，波形才寬：' + b.textContent + ' ' + Math.round(r.width));
  }
  const waveWidth = screen().querySelector('.voice-wave').getBoundingClientRect().width;
  if (waveWidth < innerWidth * 0.45) return fail('波形不夠寬：' + Math.round(waveWidth));
  if (getComputedStyle(screen()).backdropFilter.indexOf('blur') < 0) return fail('背景沒有模糊');
  history.back();
  if (!await until(() => !screen())) return fail('返回鍵沒有收掉語音畫面');
  await sleep(300);
  await sleep(400);
  if (!vis(ta())) return fail('返回鍵把對話也退掉了');
  if (ta().value !== '先打的字，明天下午三點開會') return fail('返回後字沒有帶回輸入框：' + ta().value);
  if (document.activeElement === ta()) return fail('返回後鍵盤跳出來了');
  if (awake.join() !== 'true,false') return fail('螢幕常亮沒有開關：' + awake.join());
  await sleep(200);
  if (!await open()) return fail('第二次開不起來');
  screen().querySelector('.voice-edit').click();
  if (!await until(() => !screen() && !held())) return fail('回去編輯沒有收掉畫面或記錄');
  if (document.activeElement !== ta()) return fail('回去編輯後輸入框沒有焦點');
  if (!ta()) return fail('回去編輯把對話退掉了');
  ta().blur();
  typed('');
  await sleep(200);
  if (!await open()) return fail('第三次開不起來');
  await emit({ t: 'result', text: '我大概十分鐘後到，' });
  await sleep(900);
  await emit({ t: 'partial', text: '你們先開始，不用等我' });
  if (screen().querySelector('.voice-partial').textContent !== '你們先開始，不用等我') return fail('辨識中的字沒有分開顯示：' + screen().querySelector('.voice-text').textContent);
  for (let i = 0; i < 31; i++) globalThis.__asnCallEvent(JSON.stringify({ t: 'level', v: 0.2 + 0.7 * Math.abs(Math.sin(i / 2)) }));
  await sleep(300);
  const heights = new Set([...screen().querySelectorAll('.voice-wave i')].map(i => i.style.height));
  if (heights.size < 4) return fail('音波沒有跟著音量變：' + [...heights].join());
  ${OK_END_JS}`

const scenario = skin => ({ name: `m-voice-${skin}`, page: 'pages/m/m.html', width: 360, state: { signedIn: true, mbar: 'offline', lineMsgs: true, lineDict: true, skin }, ready: '#app.m .m-chat .chatpane', probe: { voiceScreen: true }, shot: `m-voice-${skin}.png` })

const listNarrow = { name: 'list-voice-narrow', page: 'pages/list/list.html', width: 360, height: 760, state: { signedIn: true, partnerTab: true, chatMsgs: true, lineDict: true }, ready: '#app.win', probe: { voiceScreen: true, phoneList: true }, shot: 'list-voice-narrow.png' }

export default {
  key: 'voiceScreen',
  kind: '手機語音輸入整個畫面檢查',
  source: () => voiceScreenProbeSource(),
  table: s => (s.probe?.phoneList ? { __phoneShell: true } : undefined),
  scenarios: [...['aero', 'modern', 'line'].map(scenario), listNarrow],
}
