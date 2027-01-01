import { CATCH_FAIL_END_JS, FAIL_JS, OK_JS, SHOWN_JS, SLEEP_JS, pollJs } from '../smoke-probe-js.mjs'
import { LTERM_ME, LTERM_MEMBERS } from '../smoke-desk-term.mjs'
import { storeWithMe } from '../smoke-me.mjs'

const LONG = '把目前這段對話整理成一份很長很長的摘要，後面還有很多字，放不下就收起來，不可以把選單撐開'
const LIST = {
  commands: [
    { name: 'compact', description: LONG, source: 'builtin' }, { name: 'model', description: '切換模型', source: 'builtin' },
    ...Array.from({ length: 14 }, (_, i) => ({ name: `my-command-${i + 1}`, description: `自己的第 ${i + 1} 個`, source: 'user' })),
    { name: 'mcp__server__a-very-long-command-name-that-does-not-fit', description: LONG, source: 'mcp' },
  ],
  models: ['opus', 'sonnet', 'haiku'],
}

const source = () => `(async () => {
  ${SLEEP_JS}
  ${SHOWN_JS}
  ${pollJs('waitFor', 60)}
  ${FAIL_JS}
  const all = s => [...document.querySelectorAll(s)].filter(shown);
  const input = () => all('.chat-area textarea')[0];
  const menu = () => all('.mention-menu.is-slash')[0];
  const type = text => { const el = input(); el.focus(); el.value = text; el.setSelectionRange(text.length, text.length); el.dispatchEvent(new Event('input', { bubbles: true })) };
  const key = k => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const inside = (el, box) => { const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.left >= b.left - 1 && a.right <= b.right + 1 };
  const page = document.documentElement;
  try {
    if (!await waitFor(input)) return fail('沒有打字框');
    type('/');
    if (!await waitFor(menu)) return fail('打 / 沒有跳出選單');
    const heads = all('.mention-head').map(e => e.textContent.trim()).length;
    if (heads !== 3) return fail('應該分三組，實際 ' + heads);
    const box = menu().getBoundingClientRect(), typed = input().getBoundingClientRect();
    if (box.bottom > typed.top + 1 || box.top < 0) return fail('選單要在打字框上面，而且不能超出畫面');
    if (page.scrollWidth > innerWidth) return fail('選單把畫面撐寬了');
    for (const e of all('.is-slash .mention-name, .is-slash .mention-desc')) if (!inside(e, menu())) return fail('有字超出選單：' + e.textContent);
    if (menu().scrollHeight <= menu().clientHeight) return fail('指令很多時要在選單裡面捲');
    for (let i = 0; i < 16; i++) key('ArrowDown');
    await sleep(100);
    const on = menu().querySelector('button.on').getBoundingClientRect(), now = menu().getBoundingClientRect();
    if (on.top < now.top - 1 || on.bottom > now.bottom + 1) return fail('往下選的時候，選到的那一項要捲到看得見');
    type('/mod');
    await sleep(100);
    if (all('.is-slash button').length !== 1) return fail('打字沒有篩選');
    all('.is-slash button')[0].click();
    if (!await waitFor(() => input().value === '/model ' && all('.is-slash button').length === 3)) return fail('選了 /model 沒有接著列模型：' + input().value);
    all('.is-slash button')[1].click();
    await sleep(100);
    if (input().value !== '/model sonnet' || menu()) return fail('選了模型沒有填好或選單沒關：' + input().value);
    if ((globalThis.__smokeCalls || []).some(c => /send/.test(c[0]))) return fail('只是選，不可以送出');
    type('/');
    if (!await waitFor(menu)) return fail('再打一次 / 沒有跳出選單');
    ${OK_JS}
  ${CATCH_FAIL_END_JS}`

export default {
  key: 'slashMenu',
  kind: '打 / 跳出指令選單',
  source,
  scenarios: [['wide', 900, 700], ['narrow', 390, 780]].map(([where, width, height]) => ({
    name: `list-slash-menu-${where}`, page: 'pages/list/list.html', width, height,
    state: { signedIn: true, chatMsgs: true, slashMenu: true },
    ready: '#app.win .chat-area textarea', probe: { slashMenu: true }, shot: `list-slash-menu-${where}.png`,
  })),
  table: (s, t) => (s.state?.slashMenu ? {
    relay_list: { members: LTERM_MEMBERS.map(m => ({ ...m, agents: (m.agents ?? []).map(a => ({ ...a, mod_loaded: true })) })) },
    store_load: storeWithMe(t, LTERM_ME), partner_commands_local: LIST,
  } : undefined),
}
