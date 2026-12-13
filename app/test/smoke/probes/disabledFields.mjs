import { SLEEP_JS } from '../smoke-probe-js.mjs'

const FIELDS = [['input', 'set-input'], ['textarea', 'set-input'], ['textarea', 'set-area'], ['select', 'set-sel']]
const WRAPPERS = { phone: [['m-field'], ['m-form']], desk: [[], ['partner-dlg', 'dlg-body', 'partner-step']] }

export const disabledFieldsSource = ({ platform, skin }) => `(async () => {
  ${SLEEP_JS}
  const skin = ${JSON.stringify(skin)};
  const worn = () => document.documentElement.dataset.skin || 'aero';
  for (let i = 0; i < 40 && worn() !== skin; i++) await sleep(100);
  if (worn() !== skin) return { ok: false, why: '外觀沒有套上：要 ' + skin + '、實際 ' + worn() };
  const host = document.createElement('div');
  document.querySelector('#app').appendChild(host);
  const ref = document.createElement('div');
  ref.style.cssText = 'background:var(--panel-soft);color:var(--muted)';
  host.appendChild(ref);
  const look = el => { const c = getComputedStyle(el); return c.backgroundColor + '／' + c.color };
  const grey = look(ref), bad = [];
  for (const chain of ${JSON.stringify(WRAPPERS[platform])}) {
    let box = host;
    for (const cls of chain) { const d = document.createElement('div'); d.className = cls; box.appendChild(d); box = d }
    for (const [tag, cls] of ${JSON.stringify(FIELDS)}) {
      for (const off of [true, false]) {
        const el = document.createElement(tag);
        el.className = cls;
        el.disabled = off;
        box.appendChild(el);
        if ((look(el) === grey) !== off) bad.push((off ? '停用沒變灰 ' : '啟用中卻是灰的 ') + [...chain, tag + '.' + cls].join(' ') + ' ' + look(el));
        el.remove();
      }
    }
  }
  host.remove();
  return bad.length ? { ok: false, why: '灰色應該是 ' + grey + '：' + bad.join('、') } : { ok: true, why: '' };
})()`

const PAGES = [
  { platform: 'desk', prefix: 'list', page: 'pages/list/list.html', ready: '#app.win', width: 900, height: 760 },
  { platform: 'phone', prefix: 'm', page: 'pages/m/m.html', ready: '#app.m', width: 412, height: 800 },
]

export default {
  key: 'disabledFields',
  kind: '停用的輸入框與下拉變灰檢查',
  source: probe => disabledFieldsSource(probe.disabledFields),
  scenarios: PAGES.flatMap(({ platform, prefix, ...size }) => ['aero', 'modern', 'line'].map(skin => ({
    name: `${prefix}-disabled-fields-${skin}`, ...size,
    state: { signedIn: true, skin }, probe: { disabledFields: { platform, skin } },
  }))),
}
