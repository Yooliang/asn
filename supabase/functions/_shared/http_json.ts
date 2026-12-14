// 後台回 JSON 的回應（狀態碼＋內容），只有這一份。
export const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
