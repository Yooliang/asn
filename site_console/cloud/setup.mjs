import { createHash, randomBytes } from 'node:crypto';
import { OWNER, REPO_NAME } from '../collector/queries.mjs';
import { AT, MANIFEST, PERMISSIONS, SETUP_URL } from './config.mjs';
import { askGithub } from './github-app.mjs';
import { failPage, goPage, installPage, openPage, retryPage } from './setup-pages.mjs';

const TRIES = 3;
const RETRY_MS = 1_000;
export const EXCHANGE_MS = 15_000; 
const LINK_MS = 30 * 60_000;
const GITHUB_MS = 55 * 60_000; 
const SECRET_TEXT = /^[\w-]{43}$/; 
const CODE = /^[\w-]{10,100}$/;

export const digest = (text) => createHash('sha256').update(text).digest('hex');
const random = () => randomBytes(32).toString('base64url');

export function newLink(now) {
  const code = random();
  return { code, url: `${SETUP_URL}#${code}`, record: { step: 'issued', code: digest(code), until: now + LINK_MS } };
}

const USED = failPage(403, '這個連結不能用了', '連結只能用一次，而且 30 分鐘後就會過期。請重新要一個新的連結。');
const ALREADY = failPage(409, '已經設定過了', '不用再做一次。要重新設定的話，請先由管理的人清掉原本的設定。');
const BUSY = failPage(503, '還沒準備好', '這邊還少一個步驟，目前不能設定。這個連結先留著，準備好之後再打開一次。');
const REDO = failPage(502, '沒有設定成功', '請到 GitHub 把剛才建立的 App 刪掉，再重新要一個新的連結。');

class Refused extends Error {}

export function createSetup({ db, fetch, secrets, now, sleep, log }) {
  const isSet = async () => (await db.get(AT.app)) !== null;

  async function insist(work, left = TRIES - 1) {
    try {
      return await work();
    } catch (e) {
      if (left === 0 || e instanceof Refused) throw e;
      await sleep(RETRY_MS);
      return insist(work, left - 1);
    }
  }

  async function startOver() {
    const { code, record } = newLink(now());
    await Promise.all([db.set(AT.app, null), db.set(AT.setup, record)]);
    return retryPage({ owner: OWNER, code, action: SETUP_URL });
  }

  const fits = (held, step, field, text) => held?.step === step && held[field] === digest(text) && now() < held.until;

  async function open() {
    return (await isSet()) ? ALREADY : openPage(random());
  }

  async function begin({ code }) {
    if (await isSet()) return ALREADY;
    if (typeof code !== 'string' || !SECRET_TEXT.test(code)) return USED;
    if (!fits(await db.get(AT.setup), 'issued', 'code', code)) return USED;
    if (!(await secrets.ready())) {
      log('ERROR', '設定 GitHub App：放私鑰的地方還沒準備好');
      return BUSY;
    }
    const state = random();
    const mine = await db.swap(AT.setup, (held) => (fits(held, 'issued', 'code', code) ? { step: 'started', state: digest(state), until: now() + GITHUB_MS } : undefined));
    return mine ? goPage({ owner: OWNER, state, manifest: MANIFEST, nonce: random() }) : USED;
  }

  async function exchange(code) {
    const { status, data } = await askGithub(fetch, 'POST', `app-manifests/${code}/conversions`, { timeout: EXCHANGE_MS });
    if (status >= 500) throw new Error(`GitHub 暫時沒有回應（${status}）`);
    if (status !== 201) throw new Refused(`GitHub 沒有給（${status}）`);
    const same = Object.keys({ ...PERMISSIONS, ...data.permissions }).every((k) => PERMISSIONS[k] === data.permissions?.[k]);
    if (data.owner?.login !== OWNER) throw new Refused('建立的 App 不在這個組織');
    if (!same) throw new Refused('建立的 App 權限跟清單不一樣');
    if (!Number.isInteger(data.id) || !/^[\w-]+$/.test(data.slug ?? '') || !data.pem) throw new Refused('GitHub 給的資料不完整');
    return { id: data.id, slug: data.slug, pem: data.pem };
  }

  async function finish({ code, state }) {
    if (await isSet()) return ALREADY;
    if (typeof code !== 'string' || typeof state !== 'string' || !CODE.test(code) || !SECRET_TEXT.test(state)) return USED;
    const mine = await db.swap(AT.setup, (held) => (fits(held, 'started', 'state', state) ? { step: 'claimed', until: held.until } : undefined));
    if (!mine) return USED;
    try {
      const { id, slug, pem } = await insist(() => exchange(code));
      await insist(() => secrets.add(pem));
      await insist(() => db.set(AT.app, { id, slug, at: now() }));
      await db.set(AT.setup, null).catch((e) => log('ERROR', `設定 GitHub App：用過的狀態沒清掉，不影響使用：${e.message}`));
      log('INFO', `設定 GitHub App：建好 ${slug}（${id}），等擁有者安裝`);
      return installPage({ slug, repo: REPO_NAME });
    } catch (e) {
      log('ERROR', `設定 GitHub App 沒成功：${e.message}`);
      return startOver().catch(() => REDO);
    }
  }

  return { open, begin, finish };
}
