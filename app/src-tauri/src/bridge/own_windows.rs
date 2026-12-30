use super::procscan::ProcAgent;
use super::roster::Window;
use serde_json::Value;

type Owns = Box<dyn Fn(u32, Option<&str>) -> bool + Send + Sync>;

static OWNS: std::sync::OnceLock<Owns> = std::sync::OnceLock::new();

#[cfg(test)]
thread_local! {
    static TEST_OWNS: std::cell::RefCell<Option<Owns>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn set_for_test(owns: Option<Owns>) {
    TEST_OWNS.with(|t| *t.borrow_mut() = owns);
}

#[cfg(any(term_host, test))]
pub(crate) fn wanted() -> bool {
    crate::flags::on_exact_1("ASN_OWN_WINDOWS")
}

#[cfg(any(term_host, test))]
pub(crate) fn install(owns: Owns) {
    if OWNS.set(owns).is_err() {
        elog!("own windows: already set, keeping the first one");
    }
}

pub(crate) fn filtering() -> bool {
    #[cfg(test)]
    if TEST_OWNS.with(|t| t.borrow().is_some()) {
        return true;
    }
    OWNS.get().is_some()
}

pub(crate) fn is_own(pid: u32, talk: Option<&str>) -> bool {
    #[cfg(test)]
    if let Some(own) = TEST_OWNS.with(|t| t.borrow().as_ref().map(|owns| owns(pid, talk))) {
        return own;
    }
    OWNS.get().is_none_or(|owns| owns(pid, talk))
}

pub(crate) fn keep_windows(list: &mut Vec<Window>) {
    list.retain(|w| is_own(w.pid, w.session_id.as_deref()));
}

pub(crate) fn keep_agents(list: &mut Vec<ProcAgent>) {
    list.retain(|p| is_own(p.pid, None));
}

pub(crate) fn keep_records(list: &mut Vec<Value>) {
    list.retain(|s| {
        let pid = s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok());
        is_own(pid.unwrap_or(0), s.get("sessionId").and_then(Value::as_str))
    });
}

#[cfg(test)]
mod tests;
