//! `TermPort`（通用語意，#2863）的 wezterm 實作：每個方法只轉呼叫既有的同一件事，不加邏輯。
use super::*;
use crate::launch::term_port::{TermPort, ViewMeta};

impl<R: Runner, F: Fs> TermPort for TermService<R, F> {
    fn term_id_of(&self, title: &str) -> Result<String, String> {
        TermService::partner_term_id(self, title)
    }
    fn list(&self) -> Vec<TermListed> {
        TermService::list(self)
    }
    fn text(&self, id: &str) -> Result<String, String> {
        TermService::view_text(self, id)
    }
    fn meta(&self, id: &str, max_age: Duration) -> Result<ViewMeta, String> {
        TermService::view_meta_cached(self, id, max_age)
    }
    fn send(&self, id: &str, data: &str, paste: bool) -> Result<(), String> {
        TermService::view_input(self, id, data, paste)
    }
    fn stop(&self, id: &str) -> Result<(), String> {
        TermService::stop(self, id)
    }
}
