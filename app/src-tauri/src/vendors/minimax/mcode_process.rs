use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "minimax", shown: "minimax", program: |stem| matches!(stem, "mcode" | "minimax-code"), packages: &["/@minimax-ai/code/"], ..PLAIN };
