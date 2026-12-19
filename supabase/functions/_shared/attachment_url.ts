export const ENTRY_HOST_HEADER = "x-asn-entry-host";
export const RELAY_ENTRY_HOST = "relay.myasn.app";

export function signedUrlForEntry(signedUrl: string, entryHost: string | null, supabaseUrl: string): string {
  if ((entryHost ?? "").trim().toLowerCase() !== RELAY_ENTRY_HOST) return signedUrl;
  let url: URL;
  let supabase: URL;
  try {
    url = new URL(signedUrl);
    supabase = new URL(supabaseUrl);
  } catch {
    return signedUrl;
  }
  if (url.protocol !== "https:" || url.hostname !== supabase.hostname) return signedUrl;
  if (url.username || url.password || url.port) return signedUrl;
  if (!url.pathname.startsWith("/storage/v1/")) return signedUrl;
  url.hostname = RELAY_ENTRY_HOST;
  return url.toString();
}
