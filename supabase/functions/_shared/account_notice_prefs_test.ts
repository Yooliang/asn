import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCOUNT_ACTIONS, type AccountDeps, handleAccountAction } from "./account.ts";

const UID = "11111111-1111-1111-1111-111111111111";
const JWT = "j".repeat(40);
const ITEMS = [{ topic: "misroute", level: "page" }];

function deps(reply: unknown, error: unknown = null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const d: AccountDeps = {
    verifyJwt: () => Promise.resolve({ id: UID, email: "a@b.c", name: "擁有者" }),
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error }); },
    sha256Hex: () => Promise.resolve("h"),
    newSecrets: () => ({ key: "k", bellTopic: "t" }),
  };
  return { d, calls };
}
const call = (d: AccountDeps, body: unknown, auth: string | null = `Bearer ${JWT}`) => handleAccountAction(d, "account_notice_prefs", auth, null, body);

Deno.test("account_notice_prefs：要本人登入憑證；沒帶東西＝讀", async () => {
  assert(ACCOUNT_ACTIONS.has("account_notice_prefs"));
  const t = deps({ items: ITEMS });
  assertEquals((await call(t.d, {}, null)).status, 401);
  assertEquals(t.calls.length, 0);
  for (const body of [null, {}]) assertEquals(await call(t.d, body), { status: 200, body: { items: ITEMS } });
  assertEquals(t.calls[0], { fn: "asn_account_notice_prefs", args: { p_user: UID } });
});

Deno.test("account_notice_prefs：帶種類與層級＝寫，只轉這兩個值", async () => {
  const t = deps({ items: ITEMS });
  assertEquals((await call(t.d, { topic: "misroute", level: "push", adjust: 99, p_user: "別人" })).status, 200);
  assertEquals(t.calls, [{ fn: "asn_account_notice_prefs", args: { p_user: UID, p_topic: "misroute", p_level: "push" } }]);
});

Deno.test("account_notice_prefs：缺一半或值不對一律 400 且不碰資料庫", async () => {
  for (const body of [{ topic: "misroute" }, { level: "off" }, { topic: "misroute", level: -100 }, { topic: "misroute", level: "loud" }, { topic: "Bad Topic", level: "off" }, { topic: 1, level: "off" }]) {
    const t = deps({ items: ITEMS });
    assertEquals((await call(t.d, body)).status, 400, JSON.stringify(body));
    assertEquals(t.calls.length, 0);
  }
});

Deno.test("account_notice_prefs：後台拒絕＝400／404，資料庫出錯＝500", async () => {
  assertEquals((await call(deps({ error: "bad_request" }).d, { topic: "waiting", level: "off" })).status, 400);
  assertEquals((await call(deps({ error: "not_found" }).d, {})).status, 404);
  assertEquals((await call(deps(null, { code: "42883" }).d, {})).status, 500);
});
