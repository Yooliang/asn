import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { withSecondsLeft } from "./seconds_left.ts";
import { handlePermReqAction } from "./perm_request.ts";
import { handleTermReqAction } from "./term_request.ts";

const NOW = Date.parse("2026-12-24T16:00:00Z");

Deno.test("#7446 每一筆補上還剩幾秒；過期的是 0；時刻看不懂的原樣回", () => {
  assertEquals(withSecondsLeft([{ id: "a", expires_at: "2026-12-24T16:01:40.9Z" }, { id: "b", expires_at: "2026-12-24T15:59:00Z" }, { id: "c" }, 1], NOW), [
    { id: "a", expires_at: "2026-12-24T16:01:40.9Z", seconds_left: 100 },
    { id: "b", expires_at: "2026-12-24T15:59:00Z", seconds_left: 0 },
    { id: "c" },
    1,
  ]);
  assertEquals(withSecondsLeft(null, NOW), []);
});

Deno.test("#7446 夥伴詢問與終端送字的清單都帶還剩幾秒", async () => {
  const expires_at = new Date(Date.now() + 90_500).toISOString();
  const deps = { rpc: () => Promise.resolve({ data: { requests: [{ expires_at }] }, error: null }), ring: () => Promise.resolve() };
  const perm = await handlePermReqAction(deps, { id: "W" }, "perm_req_list", {}, "u");
  const term = await handleTermReqAction(deps, { id: "W" }, "term_req_list", {}, "u");
  for (const r of [perm, term]) assertEquals(Math.abs(r.body.requests[0].seconds_left - 90) <= 1, true);
});
