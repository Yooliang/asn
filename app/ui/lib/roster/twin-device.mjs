export const nickWithDevice = f => (f?.twinDevice ? `${f.nick}（${f.twinDevice}）` : f?.nick)
