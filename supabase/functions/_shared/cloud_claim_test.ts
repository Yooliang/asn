import { assert, assertEquals } from "jsr:@std/assert@1";
import { DEVICE_CODE_ACTIONS, type DeviceCodeDeps, handleDeviceCodeAction, parseBind, parseStartClient } from "./device_code.ts";
import { WEB_ACTION_LEVELS, WEB_DENIED_ACTIONS } from "./web_session.ts";

const AUTH = "Bearer good-token-good-token-good";
const UID = "11111111-1111-1111-1111-111111111111";

function mk(reply: (fn: string) => unknown, log: Array<[string, Record<string, unknown>]> = []) {
  const deps: DeviceCodeDeps = {
    rpc: async (fn, args) => { log.push([fn, args]); return { data: reply(fn), error: null }; },
    verifyJwt: async (t) => (t === "good-token-good-token-good" ? { id: UID, email: null, name: null } : null),
    sha256Hex: async (s: string) => "H(" + s + ")",
    newCodes: () => ({ userCode: "ABCD-2345", deviceCode: "DEVICECODE" }),
    newSecrets: () => ({ key: "SECRETKEY", bellTopic: "bell-x" }),
  };
  return { deps, log };
}

Deno.test("#3521 雲端代理申請配對碼：start 帶種類與自報名字，只回碼、不回任何網址；資料庫不收明文", async () => {
  const { deps, log } = mk(() => ({ expires_at: "x", interval: 5 }));
  const r = await handleDeviceCodeAction(deps, "device_code_start", { ip: "1.2.3.4", authHeader: null, body: { kind: "cloud", name: " 小真 " } });
  assertEquals(r.status, 200);
  assertEquals(r.body.user_code, "ABCD-2345");
  assertEquals(Object.keys(r.body).sort(), ["device_code", "expires_in", "interval", "user_code"], "#4161 只能在已登入的 ASN 核准，回應不給核准網址");
  assertEquals(log[0][1].p_kind, "cloud");
  assertEquals(log[0][1].p_label, "小真");
  assertEquals(r.body.expires_in, 600, "雲端代理的設備碼 10 分鐘內有效");
  const sent = JSON.stringify(log).replace(/H\([^)]*\)/g, "");
  assertEquals(sent.includes("ABCD-2345"), false);
  assertEquals(sent.includes("DEVICECODE"), false);
});

Deno.test("#3521 舊主機照舊：start 不帶種類時不送新參數，回應欄位和雲端代理一樣", async () => {
  for (const body of [null, {}, { name: "x" }]) {
    const { deps, log } = mk(() => ({ expires_at: "x", interval: 5 }));
    const r = await handleDeviceCodeAction(deps, "device_code_start", { ip: "i", authHeader: null, body });
    assertEquals(r.status, 200);
    assertEquals(Object.keys(r.body).sort(), ["device_code", "expires_in", "interval", "user_code"]);
    assertEquals(r.body.expires_in, 600);
    assertEquals("p_kind" in log[0][1] || "p_label" in log[0][1], false);
  }
});

Deno.test("#3521 start 種類或名字不合格：400，不碰資料庫", async () => {
  for (const body of [{ kind: "server" }, { kind: 1 }, { kind: "cloud", name: 5 }, { kind: "cloud", name: "\u0007" }, { kind: "cloud", name: "收發室" }]) {
    const { deps, log } = mk(() => ({}));
    const r = await handleDeviceCodeAction(deps, "device_code_start", { ip: "i", authHeader: null, body });
    assertEquals(r.status, 400, JSON.stringify(body));
    assertEquals(log.length, 0);
  }
  assertEquals(parseStartClient({ kind: "cloud" }), { kind: "cloud", name: null, claimed: null, signPub: null });
});

Deno.test("#3521 peek：要登入憑證；回種類、自報名字、申請多久了；錯碼照資料庫限次", async () => {
  const none = mk(() => ({}));
  for (const h of [null, "Bearer bad-token-bad-token-bad-token"]) {
    const r = await handleDeviceCodeAction(none.deps, "device_code_peek", { ip: "i", authHeader: h, body: { user_code: "ABCD-2345" } });
    assertEquals(r.status, 401);
  }
  const badCode = await handleDeviceCodeAction(none.deps, "device_code_peek", { ip: "i", authHeader: AUTH, body: { user_code: "zz" } });
  assertEquals(badCode.status, 400);
  assertEquals(none.log.length, 0);

  const ok = mk(() => ({ kind: "cloud", name: "小真", age_s: 42 }));
  const r = await handleDeviceCodeAction(ok.deps, "device_code_peek", { ip: "i", authHeader: AUTH, body: { user_code: "abcd 2345" } });
  assertEquals([r.status, r.body], [200, { kind: "cloud", name: "小真", age_s: 42 }]);
  assertEquals(ok.log[0], ["asn_device_code_peek", { p_user: UID, p_user_hash: "H(dc-user:ABCD-2345)" }]);

  for (const [code, status] of [["invalid_code", 404], ["rate_limited", 429]] as const) {
    const e = mk(() => ({ error: code }));
    const x = await handleDeviceCodeAction(e.deps, "device_code_peek", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345" } });
    assertEquals([x.status, x.body], [status, { error: code }]);
  }
});

Deno.test("#3521 approve 沒給名字時交給資料庫用代理自報的名字；給了不合格的名字仍是 400", async () => {
  const { deps, log } = mk(() => ({ id: "n1", name: "小真", kind: "cloud" }));
  const r = await handleDeviceCodeAction(deps, "device_code_approve", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345", name: "  " } });
  assertEquals([r.status, r.body], [200, { ok: true, id: "n1", name: "小真", kind: "cloud" }]);
  assertEquals(Object.values(log[0][1]).some((v) => typeof v === "string" && v.trim() === ""), false, "空白名字不送給資料庫");
  const bad = await handleDeviceCodeAction(deps, "device_code_approve", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345", name: 7 } });
  assertEquals(bad.status, 400);
  assertEquals(log.length, 1);
});

Deno.test("#3521 poll 核准後把認領帳號的名字一起交給代理，讓它跟人確認加入的是對的帳號", async () => {
  const { deps } = mk(() => ({ status: "approved", id: "n1", bell_topic: "b", owner_name: "良糕" }));
  const r = await handleDeviceCodeAction(deps, "device_code_poll", { ip: "i", authHeader: null, body: { device_code: "DEVICECODE" } });
  assertEquals(r.body, { status: "approved", id: "n1", key: "SECRETKEY", bell_topic: "b", owner_name: "良糕" });
});

Deno.test("#4161 8 碼只能在已登入的 ASN 核准：四個動作網頁版都不能做，後台也不替任何網頁來源開許可", async () => {
  for (const a of DEVICE_CODE_ACTIONS) {
    assert(WEB_DENIED_ACTIONS.has(a), a);
    assert(WEB_ACTION_LEVELS.D.includes(a), a);
  }
  const mod = await Deno.readTextFile(new URL("./device_code.ts", import.meta.url));
  assertEquals(/access-control|origin/i.test(mod), false);
  const src = await Deno.readTextFile(new URL("../relay/index.ts", import.meta.url));
  const from = src.indexOf("DEVICE_CODE_ACTIONS.has(action)) {");
  const branch = src.slice(from, src.indexOf("ACCOUNT_ACTIONS.has(action)", from + 40));
  assert(from > 0 && branch.includes("handleDeviceCodeAction("));
  assertEquals(/cors|OPTIONS|access-control|"origin"/i.test(branch), false);
});

Deno.test("#3521 從帳號卡的「雲端」格配對：approve 帶帳號就綁定，信箱轉小寫；不帶不送新參數；格式不對 400 不碰資料庫", async () => {
  const { deps, log } = mk(() => ({ id: "c1", name: "小真", kind: "cloud", bind_vendor: "claude", bind_account: "me@example.test" }));
  const r = await handleDeviceCodeAction(deps, "device_code_approve", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345", account: { vendor: "claude", email: " Me@Example.test " } } });
  assertEquals(r.status, 200);
  assertEquals(log[0][1].p_vendor, "claude");
  assertEquals(log[0][1].p_account, "me@example.test");
  assertEquals(r.body.account, { vendor: "claude", email: "me@example.test" });
  const plain = mk(() => ({ id: "c1", name: "小真", kind: "cloud", bind_vendor: null, bind_account: null }));
  const r2 = await handleDeviceCodeAction(plain.deps, "device_code_approve", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345" } });
  assertEquals(r2.status, 200);
  assertEquals("p_vendor" in plain.log[0][1] || "p_account" in plain.log[0][1], false);
  assertEquals("account" in r2.body, false);
  for (const account of [{ vendor: "deepseek", email: "me@example.test" }, { vendor: "claude", email: "不是信箱" }, "claude", { vendor: "claude" }]) {
    const bad = mk(() => ({}));
    const r3 = await handleDeviceCodeAction(bad.deps, "device_code_approve", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345", account } });
    assertEquals(r3.status, 400);
    assertEquals(bad.log.length, 0);
  }
  assertEquals(parseBind(undefined), null);
  assertEquals(parseBind({ vendor: "grok", email: "a@b.co" }), { vendor: "grok", email: "a@b.co" });
  assertEquals(parseBind({ vendor: "muse", email: "a@b.co" }), { vendor: "muse", email: "a@b.co" });
  assertEquals(parseBind({ vendor: "gemini", email: "a@b.co" }), { vendor: "gemini", email: "a@b.co" });
});

Deno.test("#3521 poll：核准時綁了帳號，金鑰交給代理時一併告訴它要回報哪個帳號；沒綁就不帶", async () => {
  const bound = mk(() => ({ status: "approved", id: "c1", bell_topic: "b", owner_name: "良", bind_vendor: "claude", bind_account: "me@example.test" }));
  const r = await handleDeviceCodeAction(bound.deps, "device_code_poll", { ip: "i", authHeader: null, body: { device_code: "DEVICECODE" } });
  assertEquals(r.body.account, { vendor: "claude", email: "me@example.test" });
  const none = mk(() => ({ status: "approved", id: "c1", bell_topic: "b", owner_name: "良", bind_vendor: null, bind_account: null }));
  const r2 = await handleDeviceCodeAction(none.deps, "device_code_poll", { ip: "i", authHeader: null, body: { device_code: "DEVICECODE" } });
  assertEquals("account" in r2.body, false);
});

Deno.test("#3835 C 申請自報身分：start 帶廠牌信箱存進申請；不合格或主機帶身分 400 不碰資料庫", async () => {
  const { deps, log } = mk(() => ({ expires_at: "x", interval: 5 }));
  const r = await handleDeviceCodeAction(deps, "device_code_start", { ip: "i", authHeader: null, body: { kind: "cloud", name: "芋圓", account: { vendor: "muse", email: " Me@Example.test " } } });
  assertEquals(r.status, 200);
  assertEquals(log[0][1].p_claim_vendor, "muse");
  assertEquals(log[0][1].p_claim_account, "me@example.test");
  for (const body of [
    { kind: "cloud", account: { vendor: "deepseek", email: "me@example.test" } },
    { kind: "cloud", account: { vendor: "muse", email: "不是信箱" } },
    { kind: "cloud", account: { vendor: "muse", email: "a".repeat(110) + "@example.test" } },
    { account: { vendor: "muse", email: "me@example.test" } },
  ]) {
    const bad = mk(() => ({}));
    const rb = await handleDeviceCodeAction(bad.deps, "device_code_start", { ip: "i", authHeader: null, body });
    assertEquals(rb.status, 400, JSON.stringify(body));
    assertEquals(bad.log.length, 0);
  }
});

Deno.test("#3835 C peek 回自報身分與帳號在不在頁面上；沒自報照舊不帶", async () => {
  for (const state of ["new", "existing"]) {
    const { deps } = mk(() => ({ kind: "cloud", name: "芋圓", age_s: 3, claim_vendor: "muse", claim_account: "me@example.test", account_state: state }));
    const r = await handleDeviceCodeAction(deps, "device_code_peek", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345" } });
    assertEquals(r.body.claimed, { vendor: "muse", email: "me@example.test" });
    assertEquals(r.body.account_state, state);
  }
  const none = mk(() => ({ kind: "cloud", name: "芋圓", age_s: 3, claim_vendor: null, claim_account: null, account_state: null }));
  const r2 = await handleDeviceCodeAction(none.deps, "device_code_peek", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345" } });
  assertEquals("claimed" in r2.body || "account_state" in r2.body, false);
});

Deno.test("#3835 C approve 自報與要綁的不一致：409 account_mismatch，不假裝成功", async () => {
  const { deps } = mk(() => ({ error: "account_mismatch" }));
  const r = await handleDeviceCodeAction(deps, "device_code_approve", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345", account: { vendor: "muse", email: "other@example.test" } } });
  assertEquals([r.status, r.body], [409, { error: "account_mismatch" }]);
});

Deno.test("#8526 peek：自己剛核准過的碼多帶加好的那一台；只挑代號、名字、綁的帳號，資料庫多給的不帶出去", async () => {
  const seen = async (joined: unknown) => {
    const { deps } = mk(() => ({ kind: "cloud", name: "芋圓", age_s: 3, joined }));
    return (await handleDeviceCodeAction(deps, "device_code_peek", { ip: "i", authHeader: AUTH, body: { user_code: "ABCD-2345" } })).body.joined;
  };
  assertEquals(await seen({ id: "n-c1", name: "小芋圓", bind_vendor: "muse", bind_account: "me@example.test", key_hash: "LEAK" }), { id: "n-c1", name: "小芋圓", account: { vendor: "muse", email: "me@example.test" } });
  assertEquals(await seen({ id: "n-c1", name: "小芋圓", bind_vendor: null, bind_account: null }), { id: "n-c1", name: "小芋圓" });
  for (const none of [undefined, null, {}, { id: 7, name: "x" }]) assertEquals(await seen(none), undefined);
});
