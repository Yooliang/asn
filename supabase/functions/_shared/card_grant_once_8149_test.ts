import { assertEquals } from "jsr:@std/assert@1";
import { handleGroupAction, type GroupDeps } from "./groups.ts";

const ID = "0d2f7a10-1111-4222-8333-444455556666";
const mk = (reply: unknown) => {
  const args: Record<string, unknown>[] = [];
  const posts: unknown[] = [];
  const deps: GroupDeps = {
    rpc: (_, a) => { args.push(a); return Promise.resolve({ data: reply, error: null }); },
    ring: () => Promise.resolve(), signedUser: () => Promise.resolve("11111111-1111-1111-1111-111111111111"),
    sha256Hex: () => Promise.resolve("0".repeat(64)), newCode: () => "x", afterPost: (room) => { posts.push(room); },
  };
  const grant = (extra: Record<string, unknown>) => handleGroupAction(deps, { id: "H" }, "group_card_grant", {
    room: "g1", member: "~u:22222222-2222-2222-2222-222222222222", ai: "p_" + "a1".repeat(10), kind: "ask", count: 5, ...extra,
  });
  return { grant, args, posts };
};

Deno.test("#8149 補卡帶編號：轉小寫往下送；沒帶就不送；格式不對擋在資料庫前", async () => {
  const t = mk({ remaining: 5 });
  await t.grant({ client_id: ID.toUpperCase() });
  await t.grant({});
  await t.grant({ client_id: null });
  assertEquals(t.args.map((a) => a.p_client_id), [ID, undefined, undefined]);
  assertEquals("p_client_id" in t.args[1], false);
  for (const client_id of ["abc", 7, ""]) assertEquals((await t.grant({ client_id })).status, 400, String(client_id));
  assertEquals(t.args.length, 3);
});

Deno.test("#8149 補卡重送：照成功回第一次的結果，不再推 LINE", async () => {
  const first = mk({ remaining: 5 });
  await first.grant({ client_id: ID });
  assertEquals(first.posts, ["g1"]);
  const again = mk({ remaining: 5, repeat: true, kind: "ask", count: 5 });
  assertEquals(await again.grant({ client_id: ID }), { status: 200, body: { remaining: 5, repeat: true, kind: "ask", count: 5 } });
  assertEquals(again.posts, []);
});
