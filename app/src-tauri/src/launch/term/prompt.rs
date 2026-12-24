//! 畫面上的選單與輸入框怎麼判讀：grok 輸入框、選單解析、按鍵序列、提示雜湊（純函式，不碰終端）。
use super::*;
use crate::text_clip::clip_chars;

pub(super) enum InputBox {
    /// 最近這段畫面裡沒有輸入框那一行。
    None,
    /// 有輸入框，而且除了行首記號、空白、佔位「…」以外沒有字。
    Empty,
    /// 輸入框裡有使用者打的字。保守不當成閒置。
    Typing,
}

/// 每行先去掉兩端空白（真機行首有兩格）。以「│ ❯」開頭才算輸入框。
/// 去掉開頭後再 trim；結尾剛好是右邊線「│」就拿掉，再 trim。剩下空的或只有「…」才是空框。
pub(super) fn grok_input_box(text: &str) -> InputBox {
    let mut saw_empty = false;
    for line in text.lines() {
        let line = line.trim();
        let Some(rest) = line.strip_prefix(GROK_INPUT_MARK) else { continue };
        let rest = rest.trim();
        let inner = rest.strip_suffix('│').unwrap_or(rest).trim();
        if inner.is_empty() || inner == "…" || super::grok_prompt::only_suggested(text) {
            saw_empty = true;
        } else {
            return InputBox::Typing;
        }
    }
    if saw_empty { InputBox::Empty } else { InputBox::None }
}

pub(super) fn grok_processing(text: &str) -> bool {
    text.contains(GROK_BUSY_STOP) || text.contains(GROK_BUSY_CANCEL)
}

pub(super) fn unknown_status(profile: &str, reason: &str) -> TermStatus {
    TermStatus {
        state: "unknown".into(),
        profile: profile.to_string(),
        cursor_x: None,
        cursor_y: None,
        reason: reason.to_string(),
        prompt: None,
    }
}

pub(super) fn waiting_status(profile: &str, cursor_x: i64, cursor_y: i64, p: ScreenPrompt) -> TermStatus {
    TermStatus {
        state: "waiting_user".into(),
        profile: profile.to_string(),
        cursor_x: Some(cursor_x),
        cursor_y: Some(cursor_y),
        reason: p.kind.to_string(),
        prompt: Some(p.into_public()),
    }
}

/// 畫面上看到的提問。cursor 是選單目前停在第幾項（從 1 起算）；信任提問用不到，是 0。
pub(super) struct ScreenPrompt {
    pub(super) kind: &'static str,
    pub(super) text: String,
    pub(super) options: Vec<TermOption>,
    pub(super) cursor: u32,
}

impl ScreenPrompt {
    pub(super) fn into_public(self) -> TermPrompt {
        TermPrompt { kind: self.kind.to_string(), text: self.text, options: self.options }
    }
}

/// 固定對照表裡的一顆鍵。控制碼只在 encode_key 產生，不接受外面傳進來的字串。
#[derive(Clone, Copy)]
pub(super) enum AnswerKey {
    Up,
    Down,
    Enter,
    Esc,
    Char(char),
}

pub(super) fn trust_keys(n: u32) -> Result<Vec<AnswerKey>, String> {
    let c = match n {
        1 => 'y',
        2 => 'n',
        _ => return Err("沒有這個選項，沒有送出".into()),
    };
    Ok(vec![AnswerKey::Char(c)])
}

/// 從畫面上的游標走到第 n 項。往下超過 MAX_MENU_DOWN 就拒絕。總長度另由 encode_keys 把關。
pub(super) fn menu_keys(cursor: u32, n: u32) -> Result<Vec<AnswerKey>, String> {
    if cursor == 0 || n == 0 {
        return Err("沒有這個選項，沒有送出".into());
    }
    let downs = if n > cursor { n - cursor } else { 0 };
    let ups = if cursor > n { cursor - n } else { 0 };
    if downs > MAX_MENU_DOWN {
        return Err("往下的步數超過上限，沒有送出".into());
    }
    // 往上原本沒有獨立的上限：cursor 很大時會先配置同樣多的鍵，之後才被 encode_keys 以「按鍵序列太長」擋下。
    // 總長超過上限的序列一定會被 encode_keys 拒絕，所以這裡提早用同一句話拒絕：使用者看到的結果不變，只是不再先配置巨大的陣列
    if u64::from(ups) + u64::from(downs) + 1 > MAX_ANSWER_KEYS as u64 {
        return Err("按鍵序列太長，沒有送出".into());
    }
    let mut keys = Vec::new();
    for _ in 0..ups {
        keys.push(AnswerKey::Up);
    }
    for _ in 0..downs {
        keys.push(AnswerKey::Down);
    }
    keys.push(AnswerKey::Enter);
    Ok(keys)
}

/// 本機提示框的雜湊：顯示的文字，加上只綁不顯示的內容（外來訊息框的整個框內文；其他框沒有，雜湊和以前一樣）
pub(super) fn prompt_hash(p: &super::claude_screen::PromptText) -> String {
    if p.bind.is_empty() {
        crate::term_remote::hash_hex(&p.steady())
    } else {
        crate::term_remote::hash_hex(&format!("{}\u{0}{}", p.steady(), p.bind))
    }
}

/// 用方向鍵送的幾種畫面（額度選單、信任資料夾、略過權限、換帳號、計畫核准）送鍵時畫面已經不一樣（#1512、#2439）
pub(super) const USAGE_CHANGED: &str = "選單的內容變了，沒有按 Enter，什麼都沒有選。請再看一次提示，或到那台電腦的畫面上處理";

/// 額度選單：游標沒有停在要的那一項，不按 Enter
pub(super) const USAGE_HALF: &str = "游標沒有停在你選的那一項，所以沒有按 Enter，什麼都沒有選。請到那台電腦的畫面上處理";

/// 額度選單：按了 Enter，同一個選單還在
pub(super) const USAGE_STILL: &str = "已經按下，但選單還在畫面上，請到那台電腦的畫面上確認";

/// 額度選單：按了 Enter 之後讀不到畫面，不知道結果
pub(super) const USAGE_UNSURE: &str = "已經按下，請到電腦上確認結果";

/// 額度選單每走一格後，每次重讀前等多久、最多讀幾次
pub(super) const USAGE_STEP_WAIT: std::time::Duration = std::time::Duration::from_millis(150);

pub(super) const USAGE_STEP_TRIES: usize = 8;

/// 額度選單最多走幾格（選單最多 9 項）
pub(super) const USAGE_MAX_MOVES: usize = 9;

/// 換帳號畫面（#2725 ②）第一層「繼續，之後不再問」是第 4 項（由上到下 0 起算）
pub(super) const OTHER_ACCOUNT_REMEMBER_AT: usize = 3;

/// 換帳號畫面每走一格後、每次重讀前等多久：沒有人在旁邊看，寧可慢一點，不要把「還沒畫好」當成按不完
pub(super) const OTHER_ACCOUNT_STEP_WAIT: std::time::Duration = std::time::Duration::from_millis(400);

/// 按完第一層後，最多重讀幾次等第二層（約 10 秒）
pub(super) const OTHER_ACCOUNT_SECOND_TRIES: usize = 25;

/// 換帳號畫面和預期的不一樣：沒有按完
pub(super) const OTHER_ACCOUNT_HALF: &str = "換帳號畫面和預期的不一樣，沒有按完";

/// 核對時提示已經不在畫面上
pub(super) const PROMPT_GONE: &str = "這個提示已經不在畫面上";

/// 核對時畫面上已經有結束標記：Claude 結束了
pub(super) const PARTNER_ENDED: &str = "這個夥伴已經結束";

/// 計畫核准畫面還在，但計畫檔讀不到或和畫面對不上（#2439）。不能當成「提示不在了」
pub(super) const PLAN_UNREADABLE: &str = "讀不到完整的計畫，沒有送出。請到它的視窗看清楚後自己選";

/// 外來訊息確認框送鍵時畫面已經不一樣
pub(super) const HELD_CHANGED: &str = "畫面已經變了，請到那台電腦的畫面上處理";

/// 放行送了向下之後，畫面沒有照預期變成游標在「放行」：不按 Enter
pub(super) const HELD_HALF: &str = "游標已經往下移了一格，但畫面沒有照預期停在「放行」，所以沒有按 Enter，訊息沒有放行。請到那台電腦的畫面上處理";

/// 按了 Enter，同一個框還在畫面上
pub(super) const HELD_STILL: &str = "已經按下，但這個框還在畫面上，請到那台電腦的畫面上確認";

/// 放行的兩步之間，每次重讀前等多久、最多讀幾次
pub(super) const HELD_STEP_WAIT: std::time::Duration = std::time::Duration::from_millis(120);

pub(super) const HELD_STEP_TRIES: usize = 8;

/// 唯一會產生終端機控制碼的地方。字元鍵只准單一英數字元，其他控制碼字串一律拒絕。
pub(super) fn encode_key(key: AnswerKey) -> Result<String, String> {
    Ok(match key {
        AnswerKey::Up => "\u{1b}[A".to_string(),
        AnswerKey::Down => "\u{1b}[B".to_string(),
        AnswerKey::Enter => "\r".to_string(),
        AnswerKey::Esc => "\u{1b}".to_string(),
        AnswerKey::Char(c) => {
            if !c.is_ascii_alphanumeric() {
                return Err("按鍵只能是單一英數字元，不能送控制碼".into());
            }
            c.to_string()
        }
    })
}

pub(super) fn encode_keys(keys: &[AnswerKey]) -> Result<String, String> {
    if keys.is_empty() || keys.len() > MAX_ANSWER_KEYS {
        return Err("按鍵序列太長，沒有送出".into());
    }
    let mut out = String::new();
    for k in keys {
        out.push_str(&encode_key(*k)?);
    }
    Ok(out)
}

pub(super) fn describe_keys(keys: &[AnswerKey]) -> String {
    match keys {
        [AnswerKey::Char(c)] => c.to_string(),
        [AnswerKey::Enter] => "Enter".to_string(),
        _ => {
            let ups = keys.iter().filter(|k| matches!(k, AnswerKey::Up)).count();
            let downs = keys.iter().filter(|k| matches!(k, AnswerKey::Down)).count();
            let mut parts = Vec::new();
            if ups > 0 {
                parts.push(format!("Up×{ups}"));
            }
            if downs > 0 {
                parts.push(format!("Down×{downs}"));
            }
            if keys.iter().any(|k| matches!(k, AnswerKey::Enter)) {
                parts.push("Enter".into());
            }
            if keys.iter().any(|k| matches!(k, AnswerKey::Esc)) {
                parts.push("Esc".into());
            }
            parts.join(" + ")
        }
    }
}

pub(super) fn clean_text(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect::<String>().trim().to_string()
}

pub(super) fn cap_tail(s: &str, max: usize) -> String {
    let v: Vec<char> = s.chars().collect();
    if v.len() <= max {
        return v.into_iter().collect();
    }
    v[v.len() - max..].iter().collect()
}

pub(super) fn is_selected_marker(c: char) -> bool {
    matches!(c, '>' | '●' | '▶' | '❯')
}

pub(super) fn classify_prompt_for(profile: &str, text: &str) -> Option<ScreenPrompt> {
    if profile == "grok" {
        return super::grok_prompt::grok_prompt(text).or_else(|| classify_prompt(text));
    }
    if profile != "pi" {
        return classify_prompt(text);
    }
    let t = text
        .lines()
        .map(|l| {
            let ind = l.chars().take_while(|c| *c == ' ').count();
            let rest: String = l.chars().skip(ind).collect();
            match rest.strip_prefix('→') {
                Some(r) => format!("{}>{r}", " ".repeat(ind)),
                None => l.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    classify_prompt(&t)
}

pub(super) fn is_unselected_marker(c: char) -> bool {
    matches!(c, '○' | '◦' | '·')
}

/// 行首（只認普通空格）的游標或項目符號。回傳縮排字數、符號、標籤起始欄、標籤。
pub(super) fn split_marker(line: &str) -> Option<(usize, char, usize, String)> {
    let indent = line.chars().take_while(|c| *c == ' ').count();
    let after: String = line.chars().skip(indent).collect();
    let mut it = after.chars();
    let marker = it.next()?;
    if !is_selected_marker(marker) && !is_unselected_marker(marker) {
        return None;
    }
    let rest: String = it.collect();
    let gap = rest.chars().take_while(|c| *c == ' ').count();
    if gap == 0 {
        return None;
    }
    let label = clean_text(&rest.chars().skip(gap).collect::<String>());
    if label.is_empty() {
        return None;
    }
    Some((indent, marker, indent + 1 + gap, label))
}

pub(super) fn plain_sibling(line: &str, label_col: usize) -> Option<String> {
    if split_marker(line).is_some() {
        return None;
    }
    let indent = line.chars().take_while(|c| *c == ' ').count();
    if indent != label_col {
        return None;
    }
    let label = clean_text(&line.chars().skip(indent).collect::<String>());
    if label.is_empty() {
        None
    } else {
        Some(label)
    }
}

pub(super) fn sibling_label(line: &str, indent: usize, label_col: usize, gt_style: bool) -> Option<String> {
    if let Some((ind, marker, _, label)) = split_marker(line) {
        if ind != indent || is_selected_marker(marker) {
            return None;
        }
        if !gt_style && is_unselected_marker(marker) {
            return Some(label);
        }
        return None;
    }
    if gt_style {
        plain_sibling(line, label_col)
    } else {
        None
    }
}

/// 提問下方最多容許幾行非空白（頁尾、分隔線、版本標題）。一般閒置畫面的輸入框與狀態列比這多，畫面內容長得像提問也不算
pub(super) const PROMPT_TAIL_LINES: usize = 3;

pub(super) fn nonblank_after(lines: &[&str], idx: usize) -> usize {
    lines[idx + 1..].iter().filter(|l| !l.trim().is_empty()).count()
}

/// idx 這一行所在的連續非空白區塊（起, 迄）
pub(super) fn block_around(lines: &[&str], idx: usize) -> (usize, usize) {
    let mut start = idx;
    while start > 0 && !lines[start - 1].trim().is_empty() {
        start -= 1;
    }
    let mut end = idx;
    while end + 1 < lines.len() && !lines[end + 1].trim().is_empty() {
        end += 1;
    }
    (start, end)
}

/// 畫面內容（模型回覆、工具輸出）可能長得像提問，所以只看畫面最底下：下方還有輸入框，或下方內容太多，就不是提問
pub(super) fn at_bottom(lines: &[&str], idx: usize) -> bool {
    !lines[idx + 1..].iter().any(|l| l.contains(GROK_INPUT_MARK)) && nonblank_after(lines, idx) <= PROMPT_TAIL_LINES
}

/// 信任提問優先，而且要在畫面底部、由提問句開頭。選單要恰好一個游標、連續至少兩項、縮排一致才算；對不上就不猜。
/// 底部區塊有兩個以上游標，或項目符號清單拼不齊，是 unknown_prompt（options 空的）。
pub(super) fn classify_prompt(text: &str) -> Option<ScreenPrompt> {
    let lines: Vec<&str> = text.lines().collect();
    // grok 的信任提問下方還留著輸入框與版本標題，所以這裡只看行數，不看輸入框
    if let Some(i) = lines.iter().rposition(|l| l.trim_start().starts_with(GROK_TRUST_MARK)) {
        if nonblank_after(&lines, i) <= PROMPT_TAIL_LINES {
            return Some(ScreenPrompt {
                kind: "trust_dialog",
                text: clip_chars(&clean_text(lines[i]), PROMPT_TEXT_CHARS),
                options: vec![
                    TermOption { n: 1, label: "Yes, proceed".into() },
                    TermOption { n: 2, label: "No, quit".into() },
                ],
                cursor: 0,
            });
        }
    }
    let last_cursor = lines.iter().rposition(|l| matches!(split_marker(l), Some((_, m, _, _)) if is_selected_marker(m)));
    if let Some(i) = last_cursor {
        if lines[i + 1..].iter().any(|l| l.contains(GROK_INPUT_MARK)) {
            return None;
        }
        let (start, end) = block_around(&lines, i);
        let cursors = lines[start..=end].iter().filter(|l| matches!(split_marker(l), Some((_, m, _, _)) if is_selected_marker(m))).count();
        if cursors == 1 {
            // 同一個區塊底下的行（含折行的選項）不算；區塊下方太多就是畫面內容
            if nonblank_after(&lines, end) > PROMPT_TAIL_LINES {
                return None;
            }
            if let Some(menu) = parse_menu_block(&lines, i) {
                return Some(menu);
            }
        }
    }
    let last_bullet = lines.iter().rposition(|l| split_marker(l).is_some());
    if let Some(i) = last_bullet.filter(|i| at_bottom(&lines, *i)) {
        let (start, end) = block_around(&lines, i);
        let block = &lines[start..=end];
        let cursors = block.iter().filter(|l| matches!(split_marker(l), Some((_, m, _, _)) if is_selected_marker(m))).count();
        let bullets = block.iter().filter(|l| split_marker(l).is_some_and(|(_, m, _, _)| m != '>')).count();
        if cursors >= 2 || (bullets >= 2 && cursors != 1) {
            let from = lines.len().saturating_sub(PROMPT_TEXT_LINES);
            let body = lines[from..].iter().map(|l| clean_text(l)).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
            return Some(ScreenPrompt {
                kind: "unknown_prompt",
                text: cap_tail(&body, PROMPT_TEXT_CHARS),
                options: Vec::new(),
                cursor: 0,
            });
        }
    }
    None
}

pub(super) fn parse_menu_block(lines: &[&str], cursor_idx: usize) -> Option<ScreenPrompt> {
    let (indent, marker, label_col, _) = split_marker(lines[cursor_idx])?;
    if !is_selected_marker(marker) {
        return None;
    }
    let gt_style = marker == '>';
    let mut start = cursor_idx;
    let mut end = cursor_idx;
    while start > 0 {
        let prev = lines[start - 1];
        if prev.trim().is_empty() || sibling_label(prev, indent, label_col, gt_style).is_none() {
            break;
        }
        start -= 1;
    }
    while end + 1 < lines.len() {
        let next = lines[end + 1];
        if next.trim().is_empty() || sibling_label(next, indent, label_col, gt_style).is_none() {
            break;
        }
        end += 1;
    }
    if end - start + 1 < 2 {
        return None;
    }
    let mut options = Vec::new();
    let mut cursor = 0u32;
    for (i, line) in lines.iter().enumerate().take(end + 1).skip(start) {
        let label = if i == cursor_idx {
            split_marker(line)?.3
        } else {
            sibling_label(line, indent, label_col, gt_style)?
        };
        let n = options.len() as u32 + 1;
        if i == cursor_idx {
            cursor = n;
        }
        options.push(TermOption { n, label });
    }
    if cursor == 0 || options.len() < 2 {
        return None;
    }
    let mut q = Vec::new();
    let mut i = start;
    while i > 0 {
        i -= 1;
        if lines[i].trim().is_empty() {
            break;
        }
        let line = clean_text(lines[i]);
        if !line.is_empty() {
            q.push(line);
        }
    }
    q.reverse();
    Some(ScreenPrompt {
        kind: "menu",
        text: clip_chars(&q.join("\n"), PROMPT_TEXT_CHARS),
        options,
        cursor,
    })
}

/// 使用者給的標題：去掉首尾空白後 1 到 MAX_TITLE_CHARS 個字，不能有控制字元，空白只准普通空格。
pub(super) fn normalize_title(raw: &str) -> Result<String, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err("標題不能是空白".into());
    }
    if t.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("標題最多 {MAX_TITLE_CHARS} 個字"));
    }
    if t.chars().any(|c| c.is_control() || (c.is_whitespace() && c != ' ')) {
        return Err("標題含有不允許的字元".into());
    }
    Ok(t.to_string())
}
