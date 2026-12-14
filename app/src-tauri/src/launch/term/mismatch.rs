use super::super::claude_screen::PromptText;
use super::notices::PhoneOffer;
use std::collections::hash_map::RandomState;
use std::collections::VecDeque;
use std::hash::BuildHasher;
use std::sync::{Mutex, OnceLock};

const KEEP: usize = 16;
const LISTED: usize = 5;
const COUNTDOWN_WORDS: &str = "Claude Code will automatically block";

#[derive(Clone, PartialEq, Eq)]
struct Shape {
    countdown: &'static str,
    lines: Vec<(u64, usize)>,
    options: u64,
    complete: bool,
    risk: u64,
}

static SEEN: Mutex<VecDeque<(String, Shape)>> = Mutex::new(VecDeque::new());
static WHY: Mutex<VecDeque<(String, String)>> = Mutex::new(VecDeque::new());

fn mark(s: &str) -> u64 {
    static KEYS: OnceLock<RandomState> = OnceLock::new();
    KEYS.get_or_init(RandomState::new).hash_one(s)
}

fn shape(p: &PromptText, options: &str, complete: bool, risk: &str) -> Shape {
    let steady = p.steady();
    let joined = p.text.split('\n').map(str::trim).collect::<Vec<_>>().join(" ");
    let countdown = match (joined.contains(COUNTDOWN_WORDS), steady != p.text) {
        (false, _) => "沒有",
        (true, true) => "有、已排除",
        (true, false) => "有、沒排除",
    };
    let lines = steady.split('\n').map(|l| (mark(l), l.chars().count())).collect();
    Shape { countdown, lines, options: mark(options), complete, risk: mark(risk) }
}

fn keep(hash: &str, s: Shape) {
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    seen.retain(|(h, _)| h != hash);
    seen.push_back((hash.to_string(), s));
    while seen.len() > KEEP {
        seen.pop_front();
    }
}

fn explain(hash: &str, now: &Shape) -> String {
    let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    let Some((_, then)) = seen.iter().find(|(h, _)| h == hash) else {
        return format!("沒有出框當時的紀錄；現在倒數句={}，行數={}", now.countdown, now.lines.len());
    };
    let differ: Vec<String> = (0..then.lines.len().max(now.lines.len()))
        .filter(|&i| then.lines.get(i).map(|l| l.0) != now.lines.get(i).map(|l| l.0))
        .map(|i| {
            let len = |s: &Shape| s.lines.get(i).map_or_else(|| "無".to_string(), |l| l.1.to_string());
            format!("第{}行 {}→{}字", i + 1, len(then), len(now))
        })
        .collect();
    format!(
        "倒數句 當時={}、現在={}；行數 {}→{}；不同 {} 行 [{}]；選項{}、完整{}、危險判斷{}",
        then.countdown,
        now.countdown,
        then.lines.len(),
        now.lines.len(),
        differ.len(),
        differ.iter().take(LISTED).cloned().collect::<Vec<_>>().join("，"),
        if then.options == now.options { "同" } else { "不同" },
        if then.complete == now.complete { "同" } else { "不同" },
        if then.risk == now.risk { "同" } else { "不同" },
    )
}

fn of_offer(p: &PromptText, offer: &PhoneOffer) -> Shape {
    let options = format!("{:?}{:?}", offer.options, offer.options_full);
    shape(p, &options, offer.complete, &format!("{:?}", offer.risk))
}

pub(super) fn note(p: &PromptText, offer: &PhoneOffer) {
    keep(&offer.hash, of_offer(p, offer));
}

pub(super) fn report(asked: &str, p: &PromptText, offer: &PhoneOffer) {
    let why = explain(asked, &of_offer(p, offer));
    let mut held = WHY.lock().unwrap_or_else(|e| e.into_inner());
    held.push_back((asked.to_string(), why));
    while held.len() > KEEP {
        held.pop_front();
    }
}

pub(crate) fn logged_detail(hash: &str, detail: &str) -> String {
    let mut held = WHY.lock().unwrap_or_else(|e| e.into_inner());
    match held.iter().position(|(h, _)| h == hash).and_then(|i| held.remove(i)) {
        Some((_, why)) => format!("{detail}；{why}"),
        None => detail.to_string(),
    }
}

#[cfg(test)]
mod cases {
    use super::*;

    fn prompt(text: &str) -> PromptText {
        PromptText { text: text.to_string(), complete: true, only_too_long: false, bind: String::new(), countdown_allowed: true }
    }

    fn boxed(clock: &str, question: &str) -> Shape {
        let text = format!("Bash command\n  rm -rf 秘密資料夾\n Claude Code will automatically block this request in {clock}, to avoid holding up an unattended session\n{question}\n 1. Yes");
        shape(&prompt(&text), "o", true, "r")
    }

    #[test]
    fn 倒數句沒被排除時_指出是哪一行_不帶畫面內容() {
        keep("甲", boxed("1:46", " Run it?"));
        let out = explain("甲", &boxed("1:45", " Run it?"));
        assert!(out.contains("當時=有、沒排除、現在=有、沒排除"), "{out}");
        assert!(out.contains("不同 1 行 [第3行 "), "{out}");
        assert!(!out.contains("秘密") && !out.contains("rm -rf"), "{out}");
    }

    #[test]
    fn 倒數句被排除時_兩次一樣() {
        keep("乙", boxed("1:46", " Do you want to proceed?"));
        let out = explain("乙", &boxed("1:45", " Do you want to proceed?"));
        assert!(out.contains("當時=有、已排除"), "{out}");
        assert!(out.contains("不同 0 行"), "{out}");
    }

    #[test]
    fn 沒有當時紀錄要講明() {
        let out = explain("沒出過", &boxed("1:46", " Run it?"));
        assert!(out.starts_with("沒有出框當時的紀錄"), "{out}");
    }

    #[test]
    fn 守門_手機作答兩條路比對不符都要記() {
        let src = include_str!("screen_actions.rs").replace("\r\n", "\n");
        assert_eq!(src.matches("mismatch::report(").count(), 2);
        assert_eq!(src.matches("mismatch::note(").count(), 2);
        for log in [include_str!("../../view/perm_remote.rs"), include_str!("../../view/ask_local.rs")] {
            assert!(log.contains("mismatch_detail("), "寫進 term-remote.log 的那一行要帶上原因");
        }
    }

    #[test]
    fn 原因只附一次_沒有不符就原樣() {
        let p = prompt("Bash command\n Run it?\n 1. Yes");
        keep("丙", shape(&p, "o", true, "r"));
        let why = explain("丙", &shape(&p, "o2", true, "r"));
        WHY.lock().unwrap().push_back(("丙".to_string(), why));
        assert!(logged_detail("丙", "沒有送出").starts_with("沒有送出；倒數句"));
        assert_eq!(logged_detail("丙", "沒有送出"), "沒有送出");
    }
}
