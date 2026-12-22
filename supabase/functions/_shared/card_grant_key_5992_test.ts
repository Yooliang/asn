import { assertEquals } from "jsr:@std/assert@1";
import { handleGroupAction, type GroupDeps } from "./groups.ts";

const U = "11111111-1111-1111-1111-111111111111";
const X = "x:22222222-2222-2222-2222-222222222222";
const AI = "p_" + "a1".repeat(10);
const mk = () => {
  const calls: Record<string, unknown>[] = [];
  const deps: GroupDeps = {
    rpc: (_fn, args) => { calls.push(args); return Promise.resolve({ data: { remaining: 4, bell_topics: [] }, error: null }); },
    ring: () => Promise.resolve(),
    signedUser: () => Promise.resolve(U), sha256Hex: () => Promise.resolve("0".repeat(64)), newCode: () => "x",
  };
  return { deps, calls };
};
const grant = (deps: GroupDeps, member: unknown) =>
  handleGroupAction(deps, { id: "H" }, "group_card_grant", { room: "g1", member, ai: AI, kind: "exec", count: 2 });

Deno.test("#5992 補卡收成員清單上的鍵 x:<代號>，原樣交給資料庫還原", async () => {
  const t = mk();
  const r = await grant(t.deps, X);
  assertEquals([r.status, r.body.remaining, t.calls[0].p_member], [200, 4, X]);
});

Deno.test("#5992 補卡的成員鍵只收 ~u: 或 x: 加代號，其他寫法不打資料庫", async () => {
  for (const m of ["x:abc", "y:22222222-2222-2222-2222-222222222222", "x:22222222-2222-2222-2222-222222222222z", "xx:22222222-2222-2222-2222-222222222222", "x:", ""]) {
    const t = mk();
    const r = await grant(t.deps, m);
    assertEquals([r.status, r.body.error, t.calls.length], [400, "bad_request", 0], m);
  }
});
