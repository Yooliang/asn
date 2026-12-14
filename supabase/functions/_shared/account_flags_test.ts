import { assertEquals } from "jsr:@std/assert@1";
import { handleAccountFlags } from "./account_flags.ts";
import { type AccountDeps, handleAccountAction } from "./account.ts";

function rpcOf(data: unknown, error: unknown = null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  return { calls, rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data, error }); } };
}

Deno.test("account_flags：只用金鑰所屬節點去問，只回那一個布林", async () => {
  const t = rpcOf({ other_account_auto: true, features: { secret: 1 } });
  assertEquals(await handleAccountFlags(t, "n1"), { status: 200, body: { other_account_auto: true } });
  assertEquals(t.calls, [{ fn: "asn_relay_account_flags", args: { p_node: "n1" } }]);
});

Deno.test("account_flags：不是明確的 true 一律當關；資料庫出錯 500、節點不能用 403", async () => {
  for (const data of [{ other_account_auto: false }, { other_account_auto: "true" }, {}, null]) {
    assertEquals(await handleAccountFlags(rpcOf(data), "n1"), { status: 200, body: { other_account_auto: false } }, JSON.stringify(data));
  }
  assertEquals((await handleAccountFlags(rpcOf(null, { message: "no such function" }), "n1")).status, 500);
  assertEquals((await handleAccountFlags(rpcOf({ error: "forbidden" }), "n1")).status, 403);
});

const UID = "11111111-1111-1111-1111-111111111111";
const AUTH = `Bearer ${"j".repeat(40)}`;
function account(reply: unknown) {
  const t = rpcOf(reply);
  const d: AccountDeps = {
    verifyJwt: () => Promise.resolve({ id: UID, email: "a@b.c", name: "擁有者" }),
    rpc: t.rpc,
    sha256Hex: () => Promise.resolve("h"),
    newSecrets: () => ({ key: "k", bellTopic: "t" }),
  };
  return { d, calls: t.calls };
}

Deno.test("account_settings：other_account_auto 讀得到、改得動；不是布林一律 400 且不碰資料庫", async () => {
  const t = account({ ai_wake_limit: 20, other_account_auto: false });
  const r = await handleAccountAction(t.d, "account_settings", AUTH, null, { other_account_auto: false });
  assertEquals(r, { status: 200, body: { ai_wake_limit: 20, other_account_auto: false } });
  assertEquals(t.calls[0].args, { p_user: UID, p_ai_wake_limit: null, p_other_account_auto: false });
  for (const bad of ["false", 0, 1, {}]) {
    assertEquals((await handleAccountAction(t.d, "account_settings", AUTH, null, { other_account_auto: bad })).status, 400, JSON.stringify(bad));
  }
  assertEquals(t.calls.length, 1);
});

Deno.test("account_settings：沒有要改這一項就不帶新參數；舊資料庫沒回這一項，回應也不捏造", async () => {
  const t = account({ ai_wake_limit: 5 });
  assertEquals(await handleAccountAction(t.d, "account_settings", AUTH, null, { ai_wake_limit: 5 }), { status: 200, body: { ai_wake_limit: 5 } });
  assertEquals(t.calls[0].args, { p_user: UID, p_ai_wake_limit: 5 });
});
