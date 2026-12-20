import { assertEquals } from "jsr:@std/assert@1";
import { clientIp } from "./client_ip.ts";

const headers = (o: Record<string, string>) => new Headers(o);
const KEY = "k".repeat(32);

Deno.test("沒有轉發金鑰時取閘道填的位址第一段", () => {
  assertEquals(clientIp(headers({ "x-forwarded-for": "203.0.113.5,203.0.113.5, 13.248.0.1" }), undefined), "203.0.113.5");
  assertEquals(clientIp(headers({ "x-forwarded-for": "203.0.113.5" }), KEY), "203.0.113.5");
});

Deno.test("轉發金鑰相符時取轉發帶入的連線來源", () => {
  const h = headers({ "x-forwarded-for": "2a06:98c0:3600::103, 3.2.0.1", "x-asn-proxy-key": KEY, "x-asn-client-ip": "203.0.113.5" });
  assertEquals(clientIp(h, KEY), "203.0.113.5");
});

Deno.test("轉發金鑰不符或後台沒設時取閘道填的位址", () => {
  const base = { "x-forwarded-for": "203.0.113.9", "x-asn-client-ip": "203.0.113.5" };
  assertEquals(clientIp(headers({ ...base, "x-asn-proxy-key": "x".repeat(32) }), KEY), "203.0.113.9");
  assertEquals(clientIp(headers({ ...base, "x-asn-proxy-key": KEY }), undefined), "203.0.113.9");
  assertEquals(clientIp(headers({ ...base, "x-asn-proxy-key": "short" }), KEY), "203.0.113.9");
});

Deno.test("帶入的位址格式不對時退回閘道填的位址", () => {
  const h = headers({ "x-forwarded-for": "203.0.113.9", "x-asn-proxy-key": KEY, "x-asn-client-ip": "not-an-ip" });
  assertEquals(clientIp(h, KEY), "203.0.113.9");
});

Deno.test("沒有位址或格式不對回 unknown", () => {
  assertEquals(clientIp(headers({}), KEY), "unknown");
  assertEquals(clientIp(headers({ "x-forwarded-for": "not-an-ip" }), KEY), "unknown");
});
