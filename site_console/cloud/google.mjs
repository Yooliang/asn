import { PROJECT, SECRET } from './config.mjs';

const IDENTITY = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
const PLACE = `https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${SECRET}`;
export const SECRET_WAIT_MS = 15_000; 
const ADD = 'secretmanager.versions.add';

export function createSecrets({ fetch }) {
  async function ask(url, { body } = {}) {
    const signal = AbortSignal.timeout(SECRET_WAIT_MS);
    const who = await fetch(IDENTITY, { headers: { 'Metadata-Flavor': 'Google' }, signal });
    if (!who.ok) throw new Error(`拿不到執行身分（${who.status}）`);
    const { access_token: bearer } = await who.json();
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal,
    });
    return { status: res.status, data: res.ok ? await res.json() : null };
  }

  return {
    async read() {
      const { status, data } = await ask(`${PLACE}/versions/latest:access`);
      if (!data) throw new Error(`讀不到 GitHub App 的私鑰（${status}）`);
      return Buffer.from(data.payload.data, 'base64').toString('utf8');
    },
    async add(text) {
      const { status, data } = await ask(`${PLACE}:addVersion`, { body: { payload: { data: Buffer.from(text).toString('base64') } } });
      if (!data) throw new Error(`存不進去（${status}）`);
    },
    async ready() {
      const { data } = await ask(`${PLACE}:testIamPermissions`, { body: { permissions: [ADD] } });
      return Boolean(data?.permissions?.includes(ADD));
    },
  };
}
