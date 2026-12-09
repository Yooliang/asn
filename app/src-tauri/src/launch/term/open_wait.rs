//! 開窗中的暫時列與「僅顯示」列要打開的終端窗格（#3113）。只讀對照表與程序表，不讀畫面內容、不送任何字。
//!
//! 認窗只有兩條路，都不猜：
//! 1. 剛開的夥伴：照開窗時打的名字比分頁標題上的名字（夥伴視窗列，加上同樣帶名字的 pi 列）；兩個以上就不認。
//! 2. codex 的「僅顯示」列：照程序認窗的唯一出口（`term_ident` 的 `term_of_process`）。codex 自己可能分成幾層程序，
//!    先往上走到最外層的 codex 再問；別的代理在它的工具裡叫起的 codex，出口會回沒有。
use super::*;
use crate::env_table::EnvVars;

/// 找到的窗格
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OpenPane {
    /// 終端編號（交給看畫面用）
    pub id: String,
    /// 分頁標題上的夥伴名
    pub name: String,
    /// 這個窗開成的時間（Unix 毫秒）；ASN 重開後不知道，照程序找的退回 codex 的啟動時間
    pub since_ms: Option<u64>,
}

/// pi 的窗格沒有夥伴種類，開窗時把名字（pi 擴充用的 ASN_PI_NAME）也記到分頁標題上，之後才認得回來
pub(super) fn pi_extra(env: &EnvVars) -> OpenExtra {
    OpenExtra { label: env.get("ASN_PI_NAME").and_then(|n| normalize_title(n).ok()), ..OpenExtra::default() }
}

/// 這一列是不是用這個名字開的夥伴窗：夥伴視窗列，或帶名字的 pi 列。終端面板開的 agy／grok 不算
fn is_launch_row(id: &str, title: &str, profile: &str, kind: &str, typed: &str) -> bool {
    (!kind.is_empty() || profile == "pi") && partner_label(id, title) == Some(typed)
}

/// 這個 codex 程序往上走到最外層的 codex；起點不是 codex 回 None
fn codex_root(os: &dyn switch::Os, pid: u32) -> Option<u32> {
    let table = os.processes();
    let is_codex = |p: &switch::Proc| {
        let args = os.cmdline(p.pid).map(|l| switch::parse_cmdline(&l)).unwrap_or_default();
        crate::bridge::procscan::engine_of_process(&p.name, &args) == Some("codex")
    };
    let mut cur = table.iter().find(|p| p.pid == pid).filter(|p| is_codex(p))?;
    for _ in 0..table.len() {
        match table.iter().find(|p| p.pid == cur.ppid).filter(|p| is_codex(p)) {
            Some(parent) => cur = parent,
            None => break,
        }
    }
    Some(cur.pid)
}

impl<R: Runner, F: Fs> TermService<R, F> {
    /// 記下夥伴窗開成的時間
    pub(super) fn note_opened(&self, id: &str) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        self.inner.lock().unwrap().opened_ms.insert(id.to_string(), now);
    }

    fn opened_at(&self, id: &str) -> Option<u64> {
        self.inner.lock().unwrap().opened_ms.get(id).copied()
    }

    /// 剛開的夥伴（暫時列）的窗格。還沒有＝Ok(None)；同名兩個以上＝Err，不猜
    pub fn launch_pane(&self, typed: &str) -> Result<Option<OpenPane>, String> {
        let found = self.found_row(|s| is_launch_row(&s.id, &s.title, &s.profile, &s.kind, typed))?;
        Ok(found.map(|(id, name)| OpenPane { since_ms: self.opened_at(&id), id, name }))
    }

    /// codex「僅顯示」列（照程序編號）的窗格。不是 ASN 開的、認不準＝Ok(None)
    pub(crate) fn process_pane(&self, os: &dyn switch::Os, pid: u32) -> Result<Option<OpenPane>, String> {
        let Some(root) = codex_root(os, pid) else { return Ok(None) };
        let Some(row) = self.term_of_process(os, root).and_then(|t| self.row_of_term(&t)) else { return Ok(None) };
        let found = self.found_row(|s| s.id == row && s.kind == win_term::KIND_WINDOW)?;
        Ok(found.map(|(id, name)| OpenPane { since_ms: self.opened_at(&id).or_else(|| os.started_ms(root)), id, name }))
    }

    /// 挑出唯一一個活著的窗格（編號, 標題上的名字）。一列都沒挑到是正常的「還沒有」
    fn found_row(&self, wanted: impl Fn(&Session) -> bool) -> Result<Option<(String, String)>, String> {
        let names: Vec<(String, String)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter(|s| wanted(s)).filter_map(|s| partner_label(&s.id, &s.title).map(|l| (s.id.clone(), l.to_string()))).collect()
        };
        if names.is_empty() {
            return Ok(None);
        }
        let id = self.live_row(wanted, "有兩個同名的夥伴視窗，先關掉其中一個")?;
        Ok(names.into_iter().find(|(i, _)| *i == id))
    }
}

#[cfg(test)]
#[path = "open_wait_tests.rs"]
mod tests;
