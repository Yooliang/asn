import { assertEquals } from "jsr:@std/assert@1";
import { parsePartnerOp, partnerOpErrorText } from "./partner_ops.ts";

const vectors = async (name: string) => JSON.parse(await Deno.readTextFile(new URL(`../../../shared/test-vectors/${name}.json`, import.meta.url)));
const send = (model: unknown) => parsePartnerOp({ node: "H", name: "小丙", op: "model", model });

Deno.test("#6635 切換模型：OpenRouter 的兩層斜線型號與共用向量都原樣往下送，不合法的當場擋", async () => {
  const ids = await vectors("model-id"), spec = await vectors("pi-model-spec");
  for (const model of [...ids.valid, ...spec.accept.map((a: { wire: string }) => a.wire)]) {
    assertEquals((send(model) as { model?: string }).model, model);
  }
  for (const model of [...ids.invalid, null, 5]) assertEquals(send(model), { error: "bad_model" }, JSON.stringify(model));
  assertEquals(partnerOpErrorText("bad_model"), "模型名稱只能用英數與 . _ : / @ + [ ] -，開頭要是英數，1～100 字");
});
