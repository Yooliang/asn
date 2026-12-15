import { syncClock } from './time.js';

const URL_ = 'https://asnmessenger-default-rtdb.asia-southeast1.firebasedatabase.app/console.json';
const POLL_MS = 30_000;

export function subscribe({ onData, onLink }) {
  let state = null;
  let source = null;
  let timer = 0;

  const accept = (next) => {
    state = next;
    onLink('open');
    onData(state);
  };

  async function readOnce() {
    try {
      const res = await fetch(URL_, { cache: 'no-store' });
      if (!res.ok) throw new Error(`讀取失敗 ${res.status}`);
      accept(await res.json());
      return true;
    } catch (e) {
      console.info('[主控台] 讀不到資料', e);
      onLink('lost');
      return false;
    }
  }

  const onPut = (ev) => {
    const { path, data } = JSON.parse(ev.data);
    if (path === '/') return accept(data);
    const key = path.slice(1);
    if (key.includes('/')) return readOnce(); 
    return accept({ ...state, [key]: data });
  };
  const onPatch = (ev) => {
    const { path, data } = JSON.parse(ev.data);
    if (path !== '/' || Object.keys(data).some((k) => k.includes('/'))) return readOnce();
    return accept({ ...state, ...data });
  };

  function stop() {
    clearTimeout(timer);
    source?.close();
    source = null;
  }

  function start() {
    stop();
    source = new EventSource(URL_);
    source.addEventListener('put', onPut);
    source.addEventListener('patch', onPatch);
    source.addEventListener('error', () => {
      stop();
      const retry = async () => {
        if (await readOnce()) start();
        else timer = setTimeout(retry, POLL_MS / 3);
      };
      timer = setTimeout(retry, 2000);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return stop();
    syncClock();
    return start();
  });
  window.addEventListener('online', start);
  window.addEventListener('offline', () => onLink('lost'));
  syncClock();
  start();
}
