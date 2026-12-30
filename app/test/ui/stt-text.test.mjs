import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fullWidthPunctuation, isHallucination, normalize } from '../../ui/lib/voice/stt-text.mjs'

const DROPPED = [
  '（字幕製作:貝爾）', '字幕製作：貝爾', '(字幕製作:貝爾）', '字幕by索蘭婭', '中文字幕志愿者 李宗盛',
  '謝謝觀看', '谢谢观看！', '謝謝大家的收看。', '請不吝點贊 訂閱 轉發 打賞支持明鏡與點點欄目', '请订阅我的频道',
  '由 Amara.org 社群提供的字幕', '字幕由 Amara 社群提供', '中文字幕提供：小明', 'Thanks for watching!', '我們下期再見',
]
const KEPT = [
  '我在做字幕製作的工作', '字幕怎麼不見了', '字幕太小了', '字幕', '中文字幕可以開嗎', '幫我訂閱這個頻道好嗎',
  '謝謝你', '拜拜', '翻譯一下這句', '今天天氣很好', '謝謝觀看，那我們明天去海邊吧',
]

test('整句都是靜音幻覺：判成幻覺，整理後變空字串', () => {
  for (const raw of DROPPED) {
    assert.equal(isHallucination(raw), true, raw)
    assert.equal(normalize(raw), '', raw)
  }
})

test('真正的話就算提到這些字也保留（不誤殺）', () => {
  for (const raw of KEPT) {
    assert.equal(isHallucination(raw), false, raw)
    assert.notEqual(normalize(raw), '', raw)
  }
  assert.equal(isHallucination(''), false)
  assert.equal(isHallucination('   '), false)
  assert.equal(normalize(''), '')
  assert.equal(normalize(null), '')
})

test('雜訊標記、只剩標點都算空；括號整段去掉', () => {
  for (const raw of ['[音樂]', '(掌聲)', '（笑）', '♪♪', '【字幕】', '...', '，。', ' ']) assert.equal(normalize(raw), '', raw)
  assert.equal(normalize('你好 [音樂] 嗎'), '你好嗎')
})

test('#7596 辨識出什麼就是什麼：簡體、繁體、同音字都不改', () => {
  for (const s of ['请帮我订一张机票', '这个价格准备好了吗', '他在公司里', '明天要去太麻里', '卡路里', '古人云', '自制力', '在群組裡說']) assert.equal(normalize(s), s)
})

test('#7596 不轉換之後，簡體的雜訊、片尾字幕、念回來的提示詞照樣丟掉，簡體的真話照樣留', () => {
  const names = ['正見', '希緒']
  for (const s of ['谢谢大家的收看。', '感谢观看', '谢谢收听', '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目', '由 Amara.org 社区提供的字幕', '中文字幕提供：小明', '字幕制作：贝尔', '翻译组 李宗盛', '时间轴制作：小明', '后期制作', '压制组 小明', '壓制組 小明', '我们下期再见', '本期节目就到这里', '欢迎订阅我们的频道', '优优独播剧场', '以下是繁体中文的句子，请使用正确的标点符号。', '请使用正确的标点符号。']) assert.equal(normalize(s), '', s)
  for (const s of ['相关人名：正见、希绪。', '请使用正确的标点符号。相关人名：正见、希绪。']) assert.equal(normalize(s, names), '', s)
  for (const s of ['翻译组今天要开会', '字幕组的人来了没有', '后期制作费用多少', '帮我订阅这个频道好吗', '谢谢你', '相关人名单给我', '相关人名你给我看']) assert.equal(normalize(s, names), s, s)
})

test('#7596 念回來的人名整個是簡體也丟掉；長度不同、只有一個字像、前面是正常話的都留', () => {
  for (const [name, heard] of [['陳偉', '相关人名：陈伟。'], ['鄭雲龍', '相关人名: 郑云龙。'], ['葉蘭', '请使用正确的标点符号。相关人名：叶兰。']]) assert.equal(normalize(heard, [name]), '', heard)
  for (const s of ['相關人名：正見、希緒、還有小明', '相關人名正好給你', '我把相關人名：正見、希緒']) assert.equal(normalize(s, ['正見', '希緒']), s)
})

test('中文字之間的空白拿掉、中英交界保留；半形標點接在中文後換全形', () => {
  assert.equal(normalize('你 好 嗎'), '你好嗎')
  assert.equal(normalize('打開 Chrome 瀏覽器'), '打開 Chrome 瀏覽器')
  assert.equal(fullWidthPunctuation('你好,世界.'), '你好，世界。')
  assert.equal(fullWidthPunctuation('hello, world.'), 'hello, world.')
  assert.equal(normalize('今天天氣好嗎?'), '今天天氣好嗎？')
})

test('提示詞被念回來：整句、片段、重複都丟掉；短片段與真的話保留', async () => {
  const { isPromptEcho } = await import('../../ui/lib/voice/stt-text.mjs')
  for (const raw of ['請使用正確的標點符號。', '以下是繁体中文的句子，请使用正確的標點符號。', '以下是繁體中文的句子，', '請使用正確的標點符號。 請使用正確的標點符號。', ' 請使用正確的標點符號 ']) {
    assert.equal(isPromptEcho(raw), true, raw)
    assert.equal(isHallucination(raw), true, raw)
    assert.equal(normalize(raw), '', raw)
  }
  for (const raw of ['標點符號', '請使用正確的方法開門', '', '。', '你好']) assert.equal(isPromptEcho(raw), false, raw)
  for (const raw of ['。', '，', '?', '', '  ', '…']) assert.equal(normalize(raw), '', raw)
})

test('提示詞要和 Rust 的 stt.rs 一致', async () => {
  const { STT_PROMPTS } = await import('../../ui/lib/voice/stt-text.mjs')
  const fs = await import('node:fs')
  const rs = fs.readFileSync(new URL('../../src-tauri/src/media/stt.rs', import.meta.url), 'utf8')
  for (const p of STT_PROMPTS) assert.ok(rs.includes('"' + p + '"'), p)
})

test('名字提示：通話對象排第一、去重、上限、過長與空的略過', async () => {
  const { buildNameHints, NAME_HINT_MAX_NAMES, NAME_HINT_MAX_TOTAL } = await import('../../ui/lib/voice/stt-text.mjs')
  const roster = [{ nick: '正見' }, { nick: '希緒' }, { nick: ' 正見 ' }, { nick: 'ASN' }, { nick: 'asn' }, { nick: '' }, { nick: '（好友）' }, {}, null]
  assert.deepEqual(buildNameHints({ nick: '希緒' }, roster), ['希緒', '正見', 'ASN', '好友'])
  assert.deepEqual(buildNameHints(null, []), [])
  assert.deepEqual(buildNameHints(undefined, undefined), [])
  const many = Array.from({ length: 40 }, (_, i) => ({ nick: `夥伴${i}` }))
  assert.equal(buildNameHints(null, many).length, NAME_HINT_MAX_NAMES)
  assert.deepEqual(buildNameHints(null, [{ nick: '一二三四五六七八九十一二三四五六七' }]), [], '單一名字太長略過')
  const long = Array.from({ length: 20 }, (_, i) => ({ nick: `很長的夥伴名字${String(i).padStart(2, '0')}` }))
  const out = buildNameHints(null, long)
  assert.ok(out.join('').length <= NAME_HINT_MAX_TOTAL && out.length === 13, String(out.length))
})

test('動態提示詞回音：名字子句被念回來算回音；單獨念名字是正常說話', async () => {
  const { isPromptEcho, isHallucination, normalize, STT_PROMPTS } = await import('../../ui/lib/voice/stt-text.mjs')
  const names = ['正見', '希緒', 'Claude 夥伴小幫手']
  for (const raw of ['相關人名：正見、希緒。', '相關人名正見希緒', '請使用正確的標點符號。相關人名：正見、希緒。', STT_PROMPTS[0]]) {
    assert.equal(isPromptEcho(raw, names), true, raw)
    assert.equal(normalize(raw, names), '', raw)
  }
  for (const raw of ['正見', '希緒。', 'Claude 夥伴小幫手', '正見，希緒', '正見你好嗎']) {
    assert.equal(isPromptEcho(raw, names), false, raw)
    assert.equal(isHallucination(raw, names), false, raw)
    assert.notEqual(normalize(raw, names), '', raw)
  }
  assert.equal(isPromptEcho('相關人名：正見、希緒。'), false, '沒帶名字就沒有名字子句')
})

test('名字子句前綴與上限要和 Rust 的 stt.rs 一致', async () => {
  const { NAME_HINT_PREFIX, NAME_HINT_MAX_NAMES, NAME_HINT_MAX_EACH, NAME_HINT_MAX_TOTAL } = await import('../../ui/lib/voice/stt-text.mjs')
  const fs = await import('node:fs')
  const rs = fs.readFileSync(new URL('../../src-tauri/src/media/stt.rs', import.meta.url), 'utf8')
  assert.ok(rs.includes(`NAME_HINT_PREFIX: &str = "${NAME_HINT_PREFIX}"`))
  assert.ok(rs.includes(`NAME_HINT_MAX_NAMES: usize = ${NAME_HINT_MAX_NAMES};`))
  assert.ok(rs.includes(`NAME_HINT_MAX_EACH: usize = ${NAME_HINT_MAX_EACH};`))
  assert.ok(rs.includes(`NAME_HINT_MAX_TOTAL: usize = ${NAME_HINT_MAX_TOTAL};`))
})

test('#7596 句子開頭剛好是「翻譯組」「字幕組」「後期製作」的真話，不當成雜訊丟掉', () => {
  for (const s of ['翻譯組今天要開會', '字幕組的人來了沒有', '後期製作費用多少', '後期製作人是誰', '校對組下午開會', '翻譯人員收到了嗎', '字幕組還沒完成', '翻譯組請把報價給我']) assert.equal(normalize(s), s)
  for (const s of ['字幕組貝爾', '字幕制作者', '后期制作', '時間軸製作：小明', '翻譯組 李宗盛']) assert.equal(normalize(s), '')
})
