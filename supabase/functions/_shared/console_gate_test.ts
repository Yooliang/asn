import { assert, assertEquals } from "jsr:@std/assert@1";
import { CONSOLE_ACTION, CONSOLE_BODY_MAX, CONSOLE_REFUSED, consoleOrigins, handleConsole } from "./console_gate.ts";
import { WEB_ACTION_LEVELS, WEB_ALLOWED_ACTIONS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const HOME = "https://console.example.com", WEB = "https://web.example.com", LIFF = "https://liff.example.com";
const USER = "11111111-1111-4111-8111-111111111111";
const TOKEN = "good-token-0123456789abcdef";

function rig(o: { data?: unknown; error?: unknown; origins?: string[] } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const seen: string[] = [];
  const deps = {
    origins: o.origins ?? [HOME],
    verifyJwt: (t: string) => {
      seen.push(t);
      return Promise.resolve(t === TOKEN ? { id: USER, email: null, name: null } : null);
    },
    putImage: () => Promise.resolve(false),
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: o.error ? null : o.data ?? { ok: true, result: 1 }, error: o.error ?? null });
    },
  };
  const send = async (h: Record<string, string | null> = {}, init: { method?: string; body?: string } = {}) => {
    const headers = new Headers();
    for (const [k, v] of Object.entries({ origin: HOME, "x-asn-user": "Bearer " + TOKEN, ...h })) if (v) headers.set(k, v);
    const method = init.method ?? "POST";
    const res = await handleConsole(deps, new Request("https://x.test/relay?action=console", { method, headers, body: method === "POST" ? init.body ?? '{"do":"me","args":{"a":1}}' : undefined }));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, cors: res.headers.get("access-control-allow-origin"), cache: res.headers.get("cache-control") };
  };
  return { calls, seen, send };
}

Deno.test("#7393 從別的網址、沒帶網址：回「沒有權限」，不驗憑證也不碰資料庫；網頁版和 LINE 的網址也不行", async () => {
  for (const origin of [null, WEB, LIFF, HOME + ".evil.test", "https://evil.test", "null"]) {
    const r = rig();
    const out = await r.send({ origin });
    assertEquals([out.status, out.body, out.cors, r.calls.length, r.seen.length], [403, CONSOLE_REFUSED, null, 0, 0], String(origin));
  }
  const off = rig({ origins: [] });
  assertEquals((await off.send()).status, 403);
  assertEquals(off.calls.length, 0);
});

Deno.test("#7393 沒登入、憑證不對、資料庫說沒角色：三種回的一模一樣", async () => {
  const outs = [];
  for (const h of [{ "x-asn-user": null }, { "x-asn-user": "Bearer bad-token-0123456789abcdef" }, { "x-asn-user": TOKEN }]) {
    const r = rig();
    outs.push(await r.send(h));
    assertEquals(r.calls.length, 0);
  }
  outs.push(await rig({ data: { error: "no_permission" } }).send());
  for (const o of outs) assertEquals(o, { status: 403, body: { error: "no_permission", message: "沒有權限" }, cors: HOME, cache: "no-store" });
});

Deno.test("#7393 登入的人：只用驗過的帳號去問同一個資料庫入口，內文自己寫的帳號不算數", async () => {
  const r = rig({ data: { ok: true, result: { roles: ["owner"] } } });
  const out = await r.send({}, { body: JSON.stringify({ do: "me", args: { a: 1 }, p_user: "someone", user: "someone" }) });
  assertEquals(out, { status: 200, body: { ok: true, result: { roles: ["owner"] } }, cors: HOME, cache: "no-store" });
  assertEquals(r.calls, [{ fn: "asn_relay_console", args: { p_user: USER, p_action: "me", p_args: { a: 1 } } }]);
});

Deno.test("#7393 內文壞掉、太大、沒寫動作：還是交給資料庫查角色，動作是空的", async () => {
  for (const body of ["", "{", "[]", "3", '{"do":5}', JSON.stringify({ do: "me", args: "x".repeat(CONSOLE_BODY_MAX) })]) {
    const r = rig({ data: { error: "no_permission" } });
    assertEquals((await r.send({}, { body })).status, 403);
    assertEquals(r.calls[0].args, { p_user: USER, p_action: "", p_args: {} }, body.slice(0, 20));
  }
});

Deno.test("#7393 動作自己回的錯照代碼回 400；資料庫出錯回固定 500，不漏內容；不是 POST 回 405", async () => {
  assertEquals((await rig({ data: { error: "not_found" } }).send()).body, { error: "not_found" });
  assertEquals((await rig({ data: { error: "not_found" } }).send()).status, 400);
  const keep = console.error;
  const logged: string[] = [];
  console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  try {
    for (const o of [{ error: { code: "P0001", message: "SECRET" } }, { data: { error: "SECRET 內容" } }]) {
      const out = await rig(o).send();
      assertEquals([out.status, out.body], [500, { error: "internal" }]);
    }
  } finally { console.error = keep; }
  assert(!logged.join("\n").includes("SECRET"));
  const get = rig();
  assertEquals((await get.send({}, { method: "GET" })).status, 405);
  assertEquals(get.calls.length, 0);
});

Deno.test("#7393 預檢只放行後台網址；設定分開，跟網頁版或 LINE 重複的網址不算", async () => {
  const pre = async (origin: string) => await rig().send({ origin }, { method: "OPTIONS" });
  assertEquals([(await pre(HOME)).status, (await pre(HOME)).cors], [204, HOME]);
  assertEquals([(await pre(WEB)).status, (await pre(WEB)).cors], [403, null]);
  const env = (m: Record<string, string>) => (k: string) => m[k];
  assertEquals(consoleOrigins(env({})), []);
  assertEquals(consoleOrigins(env({ ASN_WEB_ORIGINS: WEB })), []);
  const all = { ASN_CONSOLE_ORIGINS: `${HOME}, ${WEB}, ${LIFF}, http://plain.test`, ASN_WEB_ORIGINS: WEB, ASN_LIFF_ORIGINS: LIFF, ASN_LINE_LOGIN_CHANNEL_ID: "2000000000" };
  assertEquals(consoleOrigins(env(all)), [HOME]);
});

Deno.test("#7393 後台動作網頁版不能用；在網頁的預檢和閘道之前就分出去，後台網址不混進網頁那一組", () => {
  assert(WEB_DENIED_ACTIONS.has(CONSOLE_ACTION) && !WEB_ALLOWED_ACTIONS.has(CONSOLE_ACTION) && WEB_ACTION_LEVELS.D.includes(CONSOLE_ACTION));
  const src = Deno.readTextFileSync(new URL("../relay/index.ts", import.meta.url));
  const at = (s: string) => { const i = src.indexOf(s); assert(i >= 0, s); return i; };
  assert(at("action === CONSOLE_ACTION") < at("webPreflight(GATE_ORIGINS, req)"));
  assert(at("action === CONSOLE_ACTION") < at("gateWebRequest("));
  assertEquals(src.match(/const GATE_ORIGINS = .*/)![0], "const GATE_ORIGINS = [...WEB_ORIGINS, ...LIFF_ORIGINS];");
  assertEquals(src.split("CONSOLE_ORIGINS").length - 1, 2);
});
