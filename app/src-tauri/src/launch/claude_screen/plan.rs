//! 計畫核准畫面（#2439 ④）：Claude 寫好計畫、問要不要開始做。畫面只露出計畫開頭，全文在畫面底下寫的那個檔。
//! 這裡只認畫面、核對檔案內容；讀哪個檔、能不能讀在 `launch/term/plan_file.rs`。
//! 畫面取自實際抓下來的樣本（`claude-plan-approval.txt`），逐字對得上才算，對不上就照舊當認不得的選單。
use super::*;

const QUESTION: &str = "Would you like to proceed?";
const QUESTION_LONG: &str = "Claude has written up a plan and is ready to execute. Would you like to proceed?";
const HEAD: &str = "Here is Claude's plan:";
/// 要打字的那一項：不放進框
const FEEDBACK: &str = "Tell Claude what to change";
const FOOTER: &str = "ctrl+g to edit in ";
const FOOTER_CANCEL: &str = " · esc to cancel";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanScreen {
    pub options: Vec<ClaudeOption>,
    pub cursor: usize,
    /// 畫面底下寫的計畫檔路徑（照畫面原文，可能以 ~ 開頭）
    pub path: String,
    /// 畫面上露出來的那幾行計畫
    pub preview: Vec<String>,
}

pub fn plan_screen(text: &str) -> Option<PlanScreen> {
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let blank = |l: &str| l.is_empty() || is_rule(l);
    let end = lines.iter().rposition(|l| !blank(l))?;
    let footer = lines[end].strip_suffix(FOOTER_CANCEL).unwrap_or(lines[end]);
    let (_, path) = footer.strip_prefix(FOOTER)?.rsplit_once(" · ")?;
    // 往上一段一段取：空行隔開的連續幾行
    let block = |below: usize| -> Option<(usize, usize)> {
        let last = lines[..below].iter().rposition(|l| !l.is_empty())?;
        let first = lines[..=last].iter().rposition(|l| blank(l)).map_or(0, |i| i + 1);
        (first <= last).then_some((first, last + 1))
    };
    let (opt_from, opt_to) = block(end)?;
    let (options, cursor) = options_of(&lines[opt_from..opt_to])?;
    let (q_from, q_to) = block(opt_from)?;
    if ![QUESTION, QUESTION_LONG].contains(&lines[q_from..q_to].join(" ").as_str()) {
        return None;
    }
    // 問句上面是計畫那一格的下緣
    let bottom = lines[..q_from].iter().rposition(|l| !l.is_empty()).filter(|&i| is_rule(lines[i]))?;
    let head = lines[..bottom].iter().rposition(|l| *l == HEAD)?;
    let preview = lines[head + 1..bottom].iter().filter(|l| !blank(l)).map(|l| l.to_string()).collect();
    path.trim().ends_with(".md").then(|| PlanScreen { options, cursor, path: path.trim().to_string(), preview })
}

/// 編號從 1 連續、恰好一個游標；最後一項是「要改什麼」，前面全是同意（Yes, …）。沒編號的行是上一項的折行
fn options_of(rows: &[&str]) -> Option<(Vec<ClaudeOption>, usize)> {
    let mut options: Vec<ClaudeOption> = Vec::new();
    let mut cursors = Vec::new();
    for row in rows {
        let selected = row.starts_with(CURSOR);
        let body = row.trim_start_matches(CURSOR).trim_start();
        match numbered(body) {
            Some((n, label)) if n as usize == options.len() + 1 => {
                if selected {
                    cursors.push(options.len());
                }
                options.push(ClaudeOption { n, label: label.to_string() });
            }
            Some(_) => return None,
            None if selected => return None,
            None => {
                let last = options.last_mut()?;
                last.label.push(' ');
                last.label.push_str(body);
            }
        }
    }
    let (feedback, approve) = options.split_last()?;
    let known = !approve.is_empty() && approve.iter().all(|o| o.label.starts_with("Yes, ")) && feedback.label.starts_with(FEEDBACK);
    (known && cursors.len() == 1 && options.len() <= MAX_OPTIONS).then(|| (options, cursors[0]))
}

/// 給本人看的全文。畫面露出來的字要和檔案開頭對得上（畫面是排版過的，只比文字和數字），對不上回 None。
/// 檔案原樣的雜湊和選項一起綁進去：檔案或選項變了就按不出去
pub fn plan_text(plan: &PlanScreen, content: &str) -> Option<PromptText> {
    let letters = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    let all = letters(content);
    let mut shown = plan.preview.iter().map(|l| letters(l)).filter(|l| !l.is_empty());
    let first = shown.next()?;
    let mut rest = all.strip_prefix(&first)?;
    for line in shown {
        rest = &rest[rest.find(&line)? + line.len()..];
    }
    let body: Vec<String> = content.lines().map(|l| clean_prompt_line(&l.replace('\t', "    "))).collect();
    let text = format!("{HEAD}\n\n{}\n\n{QUESTION}", body.join("\n").trim_matches('\n'));
    let options: Vec<String> = plan.options.iter().map(|o| format!("{}:{}", o.n, o.label)).collect();
    let bind = format!("{}\u{0}{}", options.join("\n"), crate::term_remote::hash_hex(content));
    Some(PromptText { text, complete: true, bind, countdown_allowed: false })
}
