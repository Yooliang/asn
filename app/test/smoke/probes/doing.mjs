import { OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { PID } from '../smoke-codes.mjs'

const id = n => `00000000-0000-4000-8000-0000000092${n}`
const ASKED = id('01'), ANSWER = id('02')
const COMMAND = 'python 檢查金額.py'
const step = (k, f, d, s) => ({ k, f, d, s })
const STEPS = [step('read', '報價單.xlsx', '', 'done'), step('web', '', '12 月 運費 價目', 'failed'), step('edit', '報價單.xlsx', '', 'done'), step('run', '', COMMAND, 'doing')]
const run = more => ({ mail: ASKED, age: 95000, idle: 1000, took: null, n: STEPS.length, steps: STEPS, ...more })
const RUNS = {
  open: run({ age: 3_725_000 }),
  going: run({ age: 50000, n: 3, steps: [STEPS[0], STEPS[1], { ...STEPS[2], s: 'doing' }] }),
  still: run({ age: 200000, idle: 130000 }),
  start: run({ age: 2000, idle: 2000, n: 0, steps: [] }),
  done: run({ took: 108000, steps: STEPS.map(s => (s.s === 'doing' ? { ...s, s: 'done' } : s)) }),
}
const HEADS = { open: ['正在執行指令', '第 4 步・1 小時 2 分'], going: ['正在改「報價單.xlsx」', '第 3 步・5'], still: ['正在執行指令', '第 4 步・2 分鐘沒有新動作'], start: ['收到了，正在想怎麼做', ' 秒'] }
const asked = { id: ASKED, dir: 'me', body: '報價單的運費改成 12 月的新價格，改完跟我說', created_at: '2026-12-31T01:00:00Z', delivered_at: '2026-12-31T01:00:01Z', acked_at: '2026-12-31T01:00:02Z' }
const answer = { id: ANSWER, dir: 'them', reply_to: ASKED, body: '改好了。運費照 12 月的價目換成新價格，總金額重新算過。', created_at: '2026-12-31T01:02:00Z' }
const HERE = { window_name: '測試機', old_names: [], error: null, needs_login: false, has_node: true, last_login: null, shot: false, poll_ms: 600000, roster_ms: 600000, version: '0.0.0' }
Object.assign(HEADS, { far: ['正在改「報價單.xlsx」', '第 3 步・1 小時 2 分'], cut: ['剛才在改「報價單.xlsx」', '連線中斷，連上後接著顯示'] })
const FAR = { node: 'P', partner_id: PID('P', 'demo'), all: true, runs: [{ ...RUNS.going, age: 3_725_000 }] }

const source = mode => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  const mode = ${JSON.stringify(mode)}, want = ${JSON.stringify(HEADS[mode] ?? null)}, command = ${JSON.stringify(COMMAND)};
  const bad = why => ({ ok: false, why });
  const until = async fn => { for (let i = 0; i < 80; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const find = sel => [...document.querySelectorAll('.msgs ' + sel)].find(vis) || null;
  const words = el => el.textContent.replace(/\\s+/g, ' ');
  if (mode === 'done') {
    const line = await until(() => find('.asn-doing-done'));
    if (!line || !words(line).includes('做了 4 步・1 分 48 秒')) return bad('回答上面沒有「做了幾步」：' + (line ? words(line) : '找不到'));
    if (find('.doing-row')) return bad('做完了，正在做的那一行還在');
    const msg = line.closest('.msg');
    if (!words(msg).includes('改好了')) return bad('「做了幾步」沒有跟著它的回答');
    line.click();
    if (!await until(() => find('.asn-doing-steps li'))) return bad('點了沒有列出步驟');
  } else {
    if (mode === 'far' || mode === 'cut') {
      const news = await until(() => { const all = globalThis.__smokeListeners?.['partner-doing']; return all?.length && all });
      if (!news) return bad('對話沒有等別台送步驟來');
      const tell = payload => { for (const fn of news) fn({ event: 'partner-doing', payload }) };
      tell(${JSON.stringify(FAR)});
      if (!await until(() => find('.doing-row .asn-doing'))) return bad('別台送來的步驟沒有顯示');
      if (mode === 'cut') tell({ up: false });
      await sleep(200);
    }
    const box = await until(() => find('.doing-row .asn-doing'));
    if (!box) return bad('對話裡沒有正在做什麼的那一行');
    if (!words(box).includes(want[0]) || !words(box).includes(want[1])) return bad('那一行的字不對：' + words(box));
    if (words(box).includes(command)) return bad('還沒點開就看得到指令');
    if (mode === 'open') {
      const before = box.getBoundingClientRect();
      box.querySelector('.asn-doing-top').click();
      const steps = await until(() => { const all = box.querySelectorAll('.asn-doing-steps li'); return all.length === 4 && all });
      if (!steps) return bad('點開沒有四步');
      if ([...steps].map(x => x.className).join() !== 'is-done,is-failed,is-done,is-doing') return bad('做完、沒成功、正在做分不出來');
      if (!words(steps[3]).includes(command)) return bad('點開看不到指令');
      const after = box.getBoundingClientRect();
      if (Math.abs(after.width - before.width) > 1) return bad('點開後寬度跳了：' + before.width + ' → ' + after.width);
      await sleep(300);
      const area = box.closest('.msgs').getBoundingClientRect(), shown = box.getBoundingClientRect();
      if (shown.bottom > area.bottom + 1 || shown.right > innerWidth + 1) return bad('點開後有一段在畫面外');
    }
  }
  ${OK_CATCH_END_JS}`

const make = (name, mode, skin, narrow) => ({ name, page: 'pages/list/list.html', width: narrow ? 390 : 900, height: narrow ? 780 : 640, state: { signedIn: true, ...(narrow ? { partnerTab: true } : { bar: 'tasks' }), skin }, ready: '#app.win .chat-area .compose-main', probe: { doing: mode }, shot: `${name}.png` })

export default {
  key: 'doing',
  kind: '正在做什麼的那一行檢查',
  source: probe => source(probe.doing),
  scenarios: ['aero', 'modern', 'line'].flatMap(skin => [make(`list-doing-${skin}`, 'open', skin, false), make(`list-narrow-doing-${skin}`, 'open', skin, true)])
    .concat(make('list-doing-done', 'done', 'line', false), make('list-narrow-doing-done', 'done', 'aero', true))
    .concat(['aero', 'modern', 'line'].map(skin => make(`list-narrow-doing-cut-${skin}`, 'cut', skin, true)), make('list-doing-far', 'far', 'line', false)),
  table: scenario => {
    const mode = scenario.probe?.doing
    if (!mode) return undefined
    if (mode === 'far' || mode === 'cut') {
      return {
        startup_info: { ...HERE, node: 'M1' }, partner_doing: { by: 'partnerId', values: {}, fallback: [] }, partner_doing_watch: { reached: true }, relay_chat_history: { messages: [asked] },
        relay_list: { members: [{ id: 'P', name: '辦公室', agents: [{ name: 'demo', status: 'busy', cwd_label: 'demo', engine: 'gemini' }] }] },
      }
    }
    return { relay_chat_history: { messages: mode === 'done' ? [asked, answer] : [asked] }, partner_doing: { by: 'partnerId', values: { [PID('P', 'demo')]: [RUNS[mode]] }, fallback: [] } }
  },
}
