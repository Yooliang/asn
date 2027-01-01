// 開新夥伴的模型目錄（對照基準；前端那份在 app/ui/lib/launch/model-catalog.mjs，test/ui/partner.test.mjs 逐項比對）。

/** UI 用：各模型的展示資訊 */
export const MODEL_CATALOG = [
  { id: 'claude', toolId: 'claude', profileId: 'claude', label: 'Claude', mode: 'window', modeLabel: '開在 ASN 終端，可以收發信', channels: { term: { status: 'window', why: '開在 ASN 終端，靠 ASN 外掛收發信' }, acp: { status: 'no', why: 'Claude 不支援' }, pi: { status: 'untested', why: 'pi 可以用 Claude 訂閱登入' } } },
  { id: 'codex', toolId: 'codex', profileId: 'codex', label: 'Codex', mode: 'window', modeLabel: '開在 ASN 終端', channels: { term: { status: 'window', why: '開在 ASN 終端' }, acp: { status: 'no', why: 'Codex 不支援' }, pi: { status: 'untested', why: 'pi 有 openai-codex 提供者' } } },
  { id: 'gemini', toolId: 'agy', profileId: 'gemini', label: 'Gemini', mode: 'background', modeLabel: '沒有畫面，收到信才起來', channels: { term: { status: 'noinbox', why: '可以開在 ASN 終端，但收不到信' }, acp: { status: 'ok', why: '沒有畫面，可以收發信' }, pi: { status: 'untested', why: 'pi 可以用 Google AI Ultra 訂閱或 Gemini 金鑰' } } },
  { id: 'grok', toolId: 'grok', profileId: 'grok', label: 'Grok', mode: 'background', modeLabel: '沒有畫面，收到信才起來', channels: { term: { status: 'noinbox', why: '可以開在 ASN 終端，但收不到信' }, acp: { status: 'ok', why: '沒有畫面，可以收發信' }, pi: { status: 'untested', why: 'pi 有 xai 提供者' } } },
  { id: 'minimax', toolId: 'mcode', profileId: 'mcode', label: 'MiniMax', mode: 'background', modeLabel: '在背景執行，收到信才起來', channelOnly: true, channels: { term: { status: 'noinbox', why: '可以開在 ASN 終端，但收不到信' }, acp: { status: 'ok', why: '在背景執行，可以收發信' }, pi: { status: 'ok', why: '可以改經 pi 開' } } },
  { id: 'muse', toolId: 'muse', profileId: 'muse', label: 'Muse Code', mode: 'background', modeLabel: '在背景執行，收到信才起來', listedOnly: true, channels: { term: { status: 'no', why: '只能在背景開' }, acp: { status: 'ok', why: '在背景執行，可以收發信' }, pi: { status: 'untested', why: 'pi 可以用 Meta 帳號（Muse 訂閱）或 Meta 金鑰' } } },
  { id: 'pi', toolId: 'pi', profileId: 'pi', label: 'pi', mode: 'window', modeLabel: '開在 ASN 終端', foregroundOnly: true, channelOnly: true, channels: { term: { status: 'window', why: '開在 ASN 終端，靠 pi 擴充收發信' }, acp: { status: 'no', why: 'pi 不支援' }, pi: { status: 'ok', why: '可以切換提供者和模型' } } },
]
