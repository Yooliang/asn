import { createSign } from 'node:crypto';
import { createPeople } from '../collector/people.mjs';
import { REPO, REPO_NAME } from '../collector/queries.mjs';
import { PERMISSIONS } from './config.mjs';

const API = 'https://api.github.com/';
const TIMEOUT_MS = 30_000;
const MINUTE = 60_000;
const RENEW_BEFORE = 5 * MINUTE;
const HEADERS = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'asn-console', 'Content-Type': 'application/json' };

const parse = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

export async function askGithub(fetch, method, path, { bearer, body, timeout = TIMEOUT_MS } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { ...HEADERS, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  return { status: res.status, data: parse(await res.text()), headers: res.headers };
}


const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function signJwt(appId, pem, now) {
  const at = Math.floor(now / 1000);
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: at - 60, exp: at + 540, iss: String(appId) })}`;
  return `${head}.${createSign('RSA-SHA256').update(head).sign(pem, 'base64url')}`;
}

export function appToken({ fetch, appId, readPem, meter, now }) {
  let held = null;

  async function renew() {
    const jwt = signJwt(appId, await readPem(), now());
    meter.count();
    const { status, data: install } = await askGithub(fetch, 'GET', `repos/${REPO}/installation`, { bearer: jwt });
    if (status === 404) throw new Error(`GitHub App 還沒安裝到 ${REPO}`);
    if (status !== 200) throw new Error(`問不到 GitHub App 裝在哪（${status}）`);
    meter.count();
    const res = await askGithub(fetch, 'POST', `app/installations/${install.id}/access_tokens`, { bearer: jwt, body: { repositories: [REPO_NAME], permissions: PERMISSIONS } });
    if (res.status !== 201) throw new Error(`拿不到 GitHub 的權杖（${res.status}）：${res.data?.message ?? ''}`);
    if (res.data.repository_selection !== 'selected') throw new Error(`GitHub App 裝到整個組織了，請改成只裝 ${REPO}`);
    return { token: res.data.token, until: Date.parse(res.data.expires_at) - RENEW_BEFORE };
  }

  let renewing = null;
  const get = async () => {
    if (held && now() < held.until) return held.token;
    renewing ??= renew().finally(() => {
      renewing = null;
    });
    held = await renewing;
    return held.token;
  };
  return Object.assign(get, {
    forget() {
      held = null;
    },
  });
}


export function createAppGithub({ fetch, token, meter, now, alive, log }) {
  async function send(method, path, body, { writes = false } = {}) {
    const bearer = await token();
    if (writes) alive();
    meter.count(path === 'graphql' ? 'graphql' : 'core');
    const res = await askGithub(fetch, method, path, { bearer, body });
    meter.note(res.status, (name) => res.headers.get(name));
    if (res.status === 401) token.forget();
    return res;
  }

  async function graphql(query, variables = {}) {
    const { status, data } = await send('POST', 'graphql', { query, variables });
    if (status !== 200) throw new Error(`GitHub 查詢沒成功（${status}）：${data?.message ?? ''}`);
    if (data?.errors) throw new Error(`GitHub 回報：${data.errors[0].message}`);
    return data.data;
  }

  async function rest(method, route, body) {
    const { status, data } = await send(method, route, body, { writes: method !== 'GET' });
    return status < 400 ? { status, data } : { status, data: null, message: data?.message ?? '' };
  }

  return { graphql, rest, vouch: createPeople({ rest, graphql, now, spare: meter.spare, log }) };
}
