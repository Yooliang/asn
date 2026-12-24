//! 開窗中的暫時列與「僅顯示」列要打開的終端窗格（#3113）。只讀對照表與程序表，不讀畫面內容、不送任何字。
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

pub(super) fn is_partner_window(profile: &str, kind: &str) -> bool {
    !kind.is_empty() || profile == "pi"
}

impl Session {
    pub(super) fn is_partner(&self) -> bool {
        is_partner_window(&self.profile, &self.kind)
    }
}

impl StoreTerm {
    pub(super) fn is_partner(&self) -> bool {
        is_partner_window(&self.profile, &self.kind)
    }
}

fn is_launch_row(id: &str, title: &str, profile: &str, kind: &str, typed: &str) -> bool {
    is_partner_window(profile, kind) && partner_label(id, title) == Some(typed)
}

fn engine_root(os: &dyn switch::Os, pid: u32) -> Option<(&'static str, u32)> {
    let table = os.processes();
    let engine = |p: &switch::Proc| {
        let args = os.cmdline(p.pid).map(|l| switch::parse_cmdline(&l)).unwrap_or_default();
        crate::bridge::procscan::engine_of_process(&p.name, &args)
    };
    let mut cur = table.iter().find(|p| p.pid == pid)?;
    let own = engine(cur).filter(|e| matches!(*e, "codex" | "pi"))?;
    for _ in 0..table.len() {
        match table.iter().find(|p| p.pid == cur.ppid).filter(|p| engine(p) == Some(own)) {
            Some(parent) => cur = parent,
            None => break,
        }
    }
    Some((own, cur.pid))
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

    pub(crate) fn process_pane(&self, os: &dyn switch::Os, pid: u32) -> Result<Option<OpenPane>, String> {
        let Some((engine, root)) = engine_root(os, pid) else { return Ok(None) };
        let Some(row) = self.term_of_process(os, root).and_then(|t| self.row_of_term(&t)) else { return Ok(None) };
        let found = self.found_row(|s| s.id == row && if engine == "pi" { s.profile == "pi" } else { s.kind == win_term::KIND_WINDOW })?;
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
