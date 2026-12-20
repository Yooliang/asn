const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]{2,45})$/;

function sameKey(given: string | null, expected: string): boolean {
  if (given === null || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function asIp(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text && IP_RE.test(text) ? text : null;
}

export function clientIp(headers: Pick<Headers, "get">, proxyKey: string | undefined): string {
  if (proxyKey && sameKey(headers.get("x-asn-proxy-key"), proxyKey)) {
    const carried = asIp(headers.get("x-asn-client-ip"));
    if (carried) return carried;
  }
  return asIp((headers.get("x-forwarded-for") ?? "").split(",")[0]) ?? "unknown";
}
