#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Job {
    Here,
    Install,
    Relogin,
    Login(String),
}

impl Job {
    pub(super) fn event(&self, phase: &str) -> serde_json::Value {
        let (job, name) = match self {
            Job::Here => ("here", ""),
            Job::Install => ("install", ""),
            Job::Relogin => ("relogin", ""),
            Job::Login(n) => ("login", n.as_str()),
        };
        serde_json::json!({ "phase": phase, "job": job, "name": name })
    }
}
