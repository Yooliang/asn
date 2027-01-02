use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "codex", shown: "codex", program: |stem| stem == "codex", packages: &["/@openai/codex/"], ..PLAIN };
