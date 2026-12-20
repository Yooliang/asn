const V4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const GROUP_RE = /^[0-9a-fA-F]{1,4}$/;

function v6Groups(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const side = (part: string, v4Last: boolean): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    const items = part.split(":");
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (v4Last && i === items.length - 1 && V4_RE.test(item)) {
        const octets = item.split(".").map(Number);
        if (octets.some((o) => o > 255)) return null;
        out.push(octets[0] * 256 + octets[1], octets[2] * 256 + octets[3]);
      } else if (GROUP_RE.test(item)) {
        out.push(parseInt(item, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = side(halves[0], halves.length === 1);
  const tail = halves.length === 2 ? side(halves[1], true) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  return missing >= 1 ? [...head, ...new Array(missing).fill(0), ...tail] : null;
}

function asIp(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  if (V4_RE.test(text)) return text;
  if (!text.includes(":") || text.length > 45) return null;
  const groups = v6Groups(text);
  if (!groups) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

function sameKey(given: string | null, expected: string): boolean {
  if (given === null || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function clientIp(headers: Pick<Headers, "get">, proxyKey: string | undefined): string {
  if (proxyKey && sameKey(headers.get("x-asn-proxy-key"), proxyKey)) {
    const carried = asIp(headers.get("x-asn-client-ip"));
    if (carried) return carried;
  }
  return asIp((headers.get("x-forwarded-for") ?? "").split(",")[0]) ?? "unknown";
}
