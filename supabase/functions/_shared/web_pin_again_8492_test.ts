import { assertEquals } from "jsr:@std/assert@1";
import { handleWebPinAction } from "./web_pin.ts";

const KEY = "0b8c8c1e-5f0a-4c55-9d0e-7a3f1f2d6c10";
const WHO = { userId: "99999999-9999-9999-9999-999999999999", sessionId: "11111111-1111-1111-1111-111111111111" };

async function set(body: Record<string, unknown>, answers: { data: unknown; error: unknown }[] = []) {
  const seen: unknown[] = [], lines: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => lines.push(JSON.stringify(a));
  try {
    const r = await handleWebPinAction((_fn, args) => {
      seen.push([args.p_op, args.p_key]);
      return Promise.resolve(answers.shift() ?? { data: { ok: true }, error: null });
    }, "web_pin_set", WHO, body);
    return { status: r.status, seen, lines: lines.join("\n") };
  } finally {
    console.error = real;
  }
}

Deno.test("#8492 改 PIN：編號照傳（轉小寫）；沒帶或格式不對就不傳；第一次建立、忘記 PIN 也一樣", async () => {
  for (const [given, want] of [[KEY.toUpperCase(), KEY], [undefined, undefined], [null, undefined], ["1", undefined], [5, undefined]]) {
    assertEquals((await set({ pin: "482913", old: "739105", client_id: given })).seen, [["set", want]]);
    assertEquals((await set({ pin: "482913", client_id: given })).seen, [["set", want]]);
    assertEquals((await set({ pin: "482913", forgot: true, client_id: given })).seen, [["forgot", want]]);
  }
});

Deno.test("#8492 資料庫還沒更新：拿掉編號再叫一次；別的錯不重叫，記錄只留代碼", async () => {
  const body = { pin: "482913", old: "739105", client_id: KEY };
  const old = await set(body, [{ data: null, error: { code: "PGRST202" } }]);
  assertEquals([old.status, old.seen, old.lines], [200, [["set", KEY], ["set", undefined]], ""]);
  const forgot = await set({ pin: "482913", forgot: true, client_id: KEY }, [{ data: null, error: { code: "PGRST202" } }]);
  assertEquals([forgot.status, forgot.seen], [200, [["forgot", KEY], ["forgot", undefined]]]);
  const bad = await set(body, [{ data: null, error: { code: "XX000", message: KEY, details: "482913" } }]);
  assertEquals([bad.status, bad.seen, bad.lines], [500, [["set", KEY]], '["asn_relay_web_pin","XX000"]']);
});
