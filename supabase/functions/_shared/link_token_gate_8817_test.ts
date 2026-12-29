import { assert, assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { handleLinkToken, LINK_ACCOUNT_FN, LINK_KEY_UNTIL_FN, LINK_SECRET_ENV, type LinkMe } from "./link_token.ts";

const NOW = 1_800_000_000;
const ME: LinkMe = { id: "wrk9b2", tenant_id: "t-1", key_hash: "a".repeat(64) };
const ON: Record<string, string> = { [LINK_SECRET_ENV]: "k".repeat(40), [LINK_INTERNAL_SECRET_ENV]: "i".repeat(40), [LINK_INTERNAL_URL_ENV]: "https://relay.example.test/link/internal" };

type Account = { data?: unknown; error?: unknown; throws?: boolean };

async function ask(account: Account, env: Record<string, string> = ON, keyUntil: unknown = { current: true }) {
  const asked: string[] = [];
  const rpc = (fn: string, _args: Record<string, unknown>) => {
    asked.push(fn);
    if (fn === LINK_KEY_UNTIL_FN) return Promise.resolve({ data: keyUntil, error: null });
    if (account.throws) return Promise.reject(new Error("壞了"));
    return Promise.resolve({ data: account.data, error: account.error ?? null });
  };
  const res = await handleLinkToken({ env: (k) => env[k], now: () => NOW * 1000, limiter: { take: () => true }, rpc }, ME, false);
  const body = await res.json();
  return { status: res.status, body, asked };
}

Deno.test("#8817 帳號旗標開著：電腦、手機、無畫面、雲端代理照發憑證，並告知會推送", async () => {
  const r = await ask({ data: true });
  assertEquals([r.status, r.body.push, typeof r.body.token], [200, true, "string"]);
  assertEquals(r.asked.filter((f) => f === LINK_ACCOUNT_FN).length, 1);
});

Deno.test("#8817 帳號旗標沒開、查不到、不是真值：403，不發憑證，用戶端照「後台沒有開放」退避", async () => {
  for (const data of [false, null, undefined, "true", 1]) {
    const r = await ask({ data });
    assertEquals([r.status, r.body.error, r.body.token], [403, "link_off", undefined], String(data));
  }
});

Deno.test("#8817 查旗標出錯或丟例外：503，不發憑證也不當成沒開（用戶端當暫時不通，不是被拒絕）", async () => {
  for (const a of [{ error: { message: "x" } }, { throws: true }]) {
    const r = await ask(a);
    assertEquals([r.status, r.body.error, r.body.token], [503, "unavailable", undefined]);
  }
});

Deno.test("#8817 沒設內部機密時沒有帳號旗標可看：403，連查都不查", async () => {
  const { [LINK_INTERNAL_SECRET_ENV]: _s, ...noInner } = ON;
  const r = await ask({ data: true }, noInner);
  assertEquals([r.status, r.body.error, r.asked.includes(LINK_ACCOUNT_FN)], [403, "link_off", false]);
});

Deno.test("#8817 鑰匙已被換掉的 401 排在帳號旗標前面：舊鑰匙一律 401，不因為旗標沒開而變成 403", async () => {
  const r = await ask({ data: false }, ON, {});
  assertEquals([r.status, r.body.error], [401, "unauthorized"]);
  assert(!r.asked.includes(LINK_ACCOUNT_FN));
});

Deno.test("#8817 後台沒設憑證機密：照舊 404，不查帳號旗標", async () => {
  const r = await ask({ data: true }, {});
  assertEquals([r.status, r.asked], [404, []]);
});
