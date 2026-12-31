import { assert, assertEquals } from "jsr:@std/assert@1";
import { LINK_INTERNAL_SECRET_ENV, LINK_INTERNAL_URL_ENV } from "./link_internal.ts";
import { handleLinkToken, LINK_KEY_GRACE_SECONDS, LINK_KEY_UNTIL_FN, LINK_SECRET_ENV, LINK_WEB_ENV, type LinkMe } from "./link_token.ts";

const NOW = 1_800_000_000;
const ME: LinkMe = { id: "wrk9b2", tenant_id: "t-1", key_hash: "a".repeat(64) };
const ENV: Record<string, string> = { [LINK_SECRET_ENV]: "k".repeat(40), [LINK_WEB_ENV]: "1", [LINK_INTERNAL_SECRET_ENV]: "i".repeat(40), [LINK_INTERNAL_URL_ENV]: "https://relay.example.test/link/internal" };

async function ask(found: () => Promise<{ data: unknown; error: unknown }>, me: LinkMe = ME, web = false, env = ENV) {
  const asked: unknown[] = [];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn !== LINK_KEY_UNTIL_FN) return Promise.resolve({ data: true, error: null });
    asked.push(args);
    return found();
  };
  const res = await handleLinkToken({ env: (k) => env[k], now: () => NOW * 1000, limiter: { take: () => true }, rpc }, me, web);
  const body = await res.json();
  const claims = body.token ? JSON.parse(atob(body.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) : null;
  return { status: res.status, error: body.error, asked, claims };
}
const data = (v: unknown) => () => Promise.resolve({ data: v, error: null });

Deno.test("#6187 現用的鑰匙領憑證：跟以前一樣，不多欄位；問的是這台、這把", async () => {
  const r = await ask(data({ current: true }));
  assertEquals([r.status, r.asked], [200, [{ p_node: ME.id, p_key_hash: ME.key_hash }]]);
  assert(!("asn_until" in r.claims));
});

Deno.test("#6187 換鑰後，舊的連線在寬限結束時一起收掉：憑證帶寬限結束的時間", async () => {
  const r = await ask(data({ until: NOW + 420 }));
  assertEquals([r.status, r.claims.asn_until, r.claims.exp - r.claims.iat], [200, NOW + 420, 90]);
});

Deno.test("#6187 寬限已經結束、或這把不屬於這台：401，沒有憑證", async () => {
  for (const v of [{}, null, { until: NOW }, { until: NOW - 1 }, { until: String(NOW + 420) }, { until: NOW + 0.5 }, { current: "true" }]) {
    const r = await ask(data(v));
    assertEquals([r.status, r.error, r.claims], [401, "unauthorized", null], JSON.stringify(v));
  }
});

Deno.test("#6187 查不到（資料庫還沒更新、出錯、丟例外）：照發，連線最長一段寬限", async () => {
  for (const found of [() => Promise.resolve({ data: null, error: { code: "PGRST202" } }), () => Promise.reject(new Error("壞了"))]) {
    const r = await ask(found);
    assertEquals([r.status, r.claims.asn_until], [200, NOW + LINK_KEY_GRACE_SECONDS]);
  }
});

Deno.test("#6187 網頁不問鑰匙，登入期限照舊；憑證動作沒開時一支都不查", async () => {
  const web = await ask(data({}), { id: "w1", tenant_id: "t-1", key_hash: "", ends_at: NOW + 5000 }, true);
  assertEquals([web.status, web.asked, web.claims.asn_until], [200, [], NOW + 5000]);
  const off = await ask(data({}), ME, false, {});
  assertEquals([off.status, off.asked], [404, []]);
});
