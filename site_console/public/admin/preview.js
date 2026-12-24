export const KIND = 'asn-explore-preview';
export const SKINS = [['aero', '復古'], ['modern', '現代'], ['line', '清新']];
export const PLATFORMS = [['desktop', '電腦'], ['phone', '手機']];
const FRAME = '../explore-preview/index.html';
const TEXTS = { refused: '沒有權限看預覽', offline: '連不上 ASN', error: '讀不到這次要發的內容' };

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

export const localInput = (at) => {
  const d = new Date(at);
  return new Date(at - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const timeOf = (value, now) => {
  const at = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(at) ? now : at;
};

export function choices(name, list, picked, onpick) {
  const buttons = list.map(([key, label]) => el('button', { type: 'button', textContent: label, onclick: () => pick(key) }));
  const mark = (key) => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(list[i][0] === key)));
  function pick(key) {
    mark(key);
    onpick(key);
  }
  mark(picked);
  const group = el('div', { className: 'pv-set' }, ...buttons);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', name);
  return group;
}

export function mountPreview(box, { read, win = window, now = () => Date.now() }) {
  const view = { skin: 'aero', platform: 'desktop', at: now(), doc: null };
  let ready = false;
  const say = el('p', { className: 'say' });
  const frame = el('iframe', { className: 'pv-frame', title: '探索頁預覽', src: FRAME });
  const send = () => {
    frame.dataset.platform = view.platform;
    if (ready) frame.contentWindow.postMessage({ kind: KIND, ...view }, win.location.origin);
  };
  const change = (part) => {
    Object.assign(view, part);
    send();
  };
  const when = el('input', { type: 'datetime-local', value: localInput(view.at) });
  when.addEventListener('change', () => change({ at: timeOf(when.value, now()) }));
  const heard = (e) => {
    if (e.source !== frame.contentWindow || e.origin !== win.location.origin || e.data?.kind !== KIND) return;
    if (e.data.ready) {
      ready = true;
      send();
    }
    if (typeof e.data.why === 'string') say.textContent = e.data.why;
  };
  const load = async () => {
    say.textContent = '';
    const r = await read();
    if (r.kind === 'ok') change({ doc: r.doc });
    else say.textContent = TEXTS[r.kind] ?? TEXTS.error;
  };
  win.addEventListener('message', heard);
  box.replaceChildren(
    el('div', { className: 'pv-bar' },
      choices('外觀', SKINS, view.skin, (skin) => change({ skin })),
      choices('寬度', PLATFORMS, view.platform, (platform) => change({ platform })),
      el('label', { className: 'pv-when' }, '看哪個時間 ', when),
      el('button', { type: 'button', className: 'act', textContent: '重新讀取', onclick: load })),
    say,
    el('div', { className: 'pv-stage' }, frame));
  send();
  load();
  return { load, stop: () => win.removeEventListener('message', heard) };
}

export const showPreview = (box, { call }) => {
  mountPreview(box, {
    read: async () => {
      const r = await call('explore_check');
      return r.kind === 'ok' ? { kind: 'ok', doc: r.result?.doc ?? null } : r;
    },
  });
};
