import { assertEquals } from "jsr:@std/assert@1";
import { parsePartnerStatus, STATUS_MAX_CHARS, withStatuses } from "./partner_status.ts";

const PID = "p_00000000000000000001";

Deno.test("#8301 回報狀態：控制字元收成空白、頭尾修掉；超長與缺代號不收", () => {
  assertEquals(parsePartnerStatus({ partner_id: PID, text: " 審\n\t程式 " }), { ok: true, value: { partner_id: PID, text: "審 程式" } });
  assertEquals(parsePartnerStatus({ partner_id: PID, text: "" }), { ok: true, value: { partner_id: PID, text: "" } });
  assertEquals(parsePartnerStatus({ partner_id: PID, text: "字".repeat(STATUS_MAX_CHARS + 1) }), { ok: false, error: "status_too_long" });
  for (const bad of [null, {}, { text: "x" }, { partner_id: "p_x", text: "x" }, { partner_id: PID }]) assertEquals(parsePartnerStatus(bad), { ok: false, error: "bad_request" });
});

Deno.test("#8301 併進名單：三份清單裡同一位夥伴都帶上，別的不動", () => {
  const by = { [PID]: { status_text: "忙", status_at: "2026-12-26T00:00:00Z" } };
  const row = { partner_id: PID, name: "a" }, other = { name: "b" };
  const [m] = withStatuses([{ id: "H", agents: [row, other], offline_agents: [row], archived_agents: [] }], by) as Record<string, unknown>[];
  assertEquals(m.agents, [{ ...row, ...by[PID] }, other]);
  assertEquals(m.offline_agents, [{ ...row, ...by[PID] }]);
  assertEquals(withStatuses(null, by), null);
});
