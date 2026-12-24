import { assert, assertEquals } from "jsr:@std/assert@1";
import { ACCOUNT_ACTIONS, type AccountDeps, cleanProjects, handleAccountAction } from "./account.ts";
import { WEB_ALLOWED_ACTIONS } from "./web_session.ts";

const UID = "11111111-1111-1111-1111-111111111111";
const JWT = "j".repeat(40);
function deps(reply: unknown, error: { message: string } | null = null) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const d: AccountDeps = {
    verifyJwt: () => Promise.resolve({ id: UID, email: "a@b.c", name: "擁有者" }),
    rpc: (fn, args) => { calls.push({ fn, args }); return Promise.resolve({ data: reply, error }); },
    sha256Hex: () => Promise.resolve("h"),
    newSecrets: () => ({ key: "k", bellTopic: "t" }),
  };
  return { d, calls };
}
const P = { id: "aaaaaaaaaa", name: "官網", born: 10, at: 11 };
const M = { chat: "w1/p_0123456789abcdef0123", project: "aaaaaaaaaa", at: 12 };
const GOOD = { projects: [P], removed: [{ id: "bbbbbb", at: 5 }, { id: "cccccc", at: 6, into: "aaaaaaaaaa" }], members: [M, { ...M, chat: "room:g1", project: "" }], rev: 3 };
const call = (d: AccountDeps, body: unknown, auth: string | null = `Bearer ${JWT}`) => handleAccountAction(d, "account_projects", auth, null, body);

Deno.test("專案：要登入憑證；沒帶專案是讀，手上那份的時間格式對才往後送；網頁版可以用", async () => {
  assert(ACCOUNT_ACTIONS.has("account_projects") && WEB_ALLOWED_ACTIONS.has("account_projects"));
  const t = deps({ projects: null });
  assertEquals((await call(t.d, {}, null)).status, 401);
  assertEquals(t.calls.length, 0);
  assertEquals(await call(t.d, null), { status: 200, body: { projects: null } });
  assertEquals(t.calls[0], { fn: "asn_account_projects", args: { p_user: UID, p_projects: null, p_have: null } });
  for (const [have, want] of [[7, 7], ["7", null], [0, null], [1.5, null]]) {
    await call(t.d, { have });
    assertEquals(t.calls.at(-1)?.args.p_have, want);
  }
  assertEquals((await call(deps({ projects: null, same: true }).d, { have: 7 })).body, { projects: null, same: true });
  assertEquals((await call(deps({ projects: null, owner: UID, same: true }).d, { have: 7 })).body, { projects: null, owner: UID, same: true });
});

Deno.test("專案：寫入只留認得的欄位；別台先寫了會帶回現有那份", async () => {
  const t = deps({ projects: GOOD });
  const r = await call(t.d, { projects: { ...GOOD, evil: 1, projects: [{ ...P, junk: 1 }], members: GOOD.members.map((m) => ({ ...m, junk: 1 })) } });
  assertEquals(r, { status: 200, body: { projects: GOOD } });
  assertEquals(t.calls[0].args.p_projects, GOOD);
  assertEquals((await call(deps({ projects: GOOD, stale: true }).d, { projects: GOOD })).body, { projects: GOOD, stale: true });
});

Deno.test("專案：壞值一律 400 且不碰資料庫", async () => {
  const t = deps({ projects: GOOD });
  const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
  const bads: unknown[] = [
    "x", [], { ...GOOD, projects: "a" }, { ...GOOD, members: {} }, { ...GOOD, removed: [null] }, { ...GOOD, rev: -1 }, { ...GOOD, rev: 1.5 }, { ...GOOD, rev: "1" },
    ...[{ id: "A" }, { id: "a b c d" }, { name: "" }, { name: "字".repeat(21) }, { name: "a\nb" }, { born: 0 }, { at: 1.5 }].map((x) => ({ ...GOOD, projects: [{ ...P, ...x }] })),
    ...[{ chat: "" }, { chat: "x".repeat(201) }, { chat: "a\u0000" }, { project: "NO" }, { project: null }, { at: "1" }].map((x) => ({ ...GOOD, members: [{ ...M, ...x }] })),
    { ...GOOD, removed: [{ id: "bbbbbb", at: 1, into: "X" }] },
    { ...GOOD, projects: many(31, (i) => ({ ...P, id: `project${i}` })) }, { ...GOOD, removed: many(101, (i) => ({ id: `project${i}`, at: 1 })) }, { ...GOOD, members: many(401, (i) => ({ ...M, chat: `room:${i}` })) },
  ];
  for (const b of bads) assertEquals((await call(t.d, { projects: b })).status, 400, JSON.stringify(b).slice(0, 80));
  assertEquals(t.calls.length, 0);
  assertEquals(cleanProjects({ ...GOOD, projects: [{ ...P, name: "😀".repeat(20) }] })?.projects.length, 1);
});

Deno.test("專案：後台的拒絕各有代號，資料庫出錯回 500", async () => {
  for (const [error, status] of [["rate_limited", 429], ["too_large", 413], ["not_found", 404], ["bad_request", 400]] as const) {
    assertEquals(await call(deps({ error }).d, { projects: GOOD }), { status, body: { error } });
  }
  assertEquals((await call(deps(null, { message: "boom" }).d, {})).status, 500);
});
