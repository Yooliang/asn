import { CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS, pollJs } from '../smoke-probe-js.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'

const BASE = Date.parse('2026-11-13T01:00:00Z')
const LINES = ['報表我看過了，數字對得起來。', '第二段還要再核一次。\n明天早上給你。', '好', '整份跑完，全部通過。\n另外附上電腦寬度量到的結果。']
export const VOICE_TIP_MSGS = Array.from({ length: 24 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000d${String(i).padStart(4, '0')}`,
  dir: i % 2 ? 'them' : 'me', body: `第 ${i + 1} 則　${LINES[i % LINES.length]}`,
  created_at: new Date(BASE + i * 60_000).toISOString(),
  ...(i % 2 ? {} : { delivered_at: new Date(BASE + i * 60_000 + 1000).toISOString() }),
}))

export const voiceTipWideProbeSource = () => `(async () => { try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${pollJs('waitFor', 80)}
  const all = (sel, from = document) => [...from.querySelectorAll(sel)].filter(vis);
  const box = e => e.getBoundingClientRect();
  const n = Math.round;
  const hits = e => { const r = box(e), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && (e.contains(t) || t.contains(e)) };
  const msgs = await waitFor(() => { const m = all('.msgs')[0]; return m && m.querySelectorAll('.m-body').length >= 20 ? m : null });
  if (!msgs) return { ok: false, why: '對話沒有出現' };
  const gap = () => msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight;
  await waitFor(() => gap() <= 2);
  const last = () => all('.m-body', msgs).at(-1);
  const openTip = async () => {
    const mic = all('.mc-mic, .tool.icon.mic')[0];
    if (!mic) return null;
    mic.click();
    const tip = await waitFor(() => all('.voice-install')[0]);
    await sleep(400);
    return tip;
  };
  const bad = [];
  const clear = (tip, what) => {
    if (box(tip).top < box(last()).bottom - 1) bad.push(what + '語音提示蓋住最後一則：上緣 ' + n(box(tip).top) + '、那則下緣 ' + n(box(last()).bottom));
    if (box(tip).top < box(msgs).bottom - 1) bad.push(what + '語音提示疊在訊息區上：上緣 ' + n(box(tip).top) + '、訊息區下緣 ' + n(box(msgs).bottom));
  };
  const tip = await openTip();
  if (!tip) return { ok: false, why: '按麥克風沒有出現「要先下載辨識引擎」的提示' };
  const yes = [...tip.querySelectorAll('button')].find(b => b.textContent.trim() === '下載');
  if (!yes || !hits(yes)) bad.push('提示上的「下載」看不到或被蓋住');
  if (gap() > 2) bad.push('原本在最底下，出現提示後沒有跟到底：差 ' + n(gap()));
  clear(tip, '');
  const ta = all('.composer textarea')[0];
  if (ta && box(tip).bottom > box(ta).top + 1) bad.push('語音提示蓋到輸入框：下緣 ' + n(box(tip).bottom) + '、輸入框上緣 ' + n(box(ta).top));

  const shut = async () => {
    const t = all('.voice-install')[0];
    const no = t && [...t.querySelectorAll('button')].find(b => b.textContent.trim() !== '下載');
    if (no) no.click();
    return !!await waitFor(() => !all('.voice-install').length);
  };
  if (!await shut()) return { ok: false, why: '按收起後提示還在' };
  await sleep(300);
  if (gap() > 2) bad.push('提示收起後沒有回到底：差 ' + n(gap()));

  const body = last(), r = box(body);
  body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
  const item = await waitFor(() => all('.msg-menu button').find(b => b.textContent.trim().startsWith('回覆')));
  if (!item) return { ok: false, why: '對最後一則按右鍵沒有「回覆」' };
  item.click();
  const bar = await waitFor(() => all('.reply-bar')[0]);
  if (!bar) return { ok: false, why: '按「回覆」沒有出現「回覆 誰」' };
  await sleep(300);
  const tip2 = await openTip();
  if (!tip2) return { ok: false, why: '有「回覆 誰」時按麥克風沒有出現提示' };
  if (gap() > 2) bad.push('提示和「回覆 誰」都在時沒有跟到底：差 ' + n(gap()));
  clear(tip2, '加上「回覆 誰」後，');
  if (box(tip2).bottom > box(bar).top + 1) bad.push('語音提示和「回覆 誰」疊在一起：提示下緣 ' + n(box(tip2).bottom) + '、回覆列上緣 ' + n(box(bar).top));
  await shut();
  const x = all('.reply-bar-x')[0];
  if (x) x.click();
  await sleep(300);
  msgs.scrollTop = 40; await sleep(200);
  const seen = all('.m-body', msgs).find(e => box(e).top >= box(msgs).top);
  const was = box(seen).top;
  const again = await openTip();
  if (!again) return { ok: false, why: '往上翻時按麥克風沒有再出現提示' };
  if (Math.abs(box(seen).top - was) > 2) bad.push('往上翻著時出現提示，畫面跳了 ' + n(box(seen).top - was));
  return bad.length ? { ok: false, why: bad.join('；') } : { ok: true, why: innerWidth + '×' + innerHeight };
  ${CATCH_END_JS}`

const scene = (width, height) => SKIN_PAIRS.map(([skin, label]) => ({
  name: `list-voice-tip-${width}-${label}`, page: 'pages/list/list.html', width, height,
  state: { signedIn: true, partnerTab: true, voiceTip: true, ...(skin ? { skin } : {}) },
  ready: '#app.win .chat-area .compose-main',
  probe: { voiceTipWide: true },
}))

export default {
  key: 'voiceTipWide',
  kind: '電腦版語音下載提示不蓋住訊息',
  source: () => voiceTipWideProbeSource(),
  scenarios: [...scene(901, 640), ...scene(1280, 720)],
  table: scenario => (scenario.state.voiceTip ? { relay_chat_history: { messages: VOICE_TIP_MSGS }, relay_ack: null, relay_read_sync: { marks: [] }, stt_status: { ready: false } } : undefined),
}
