use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "gemini", shown: "gemini", program: |stem| matches!(stem, "gemini" | "agy"), packages: &["/@google/gemini-cli/"], ..PLAIN };
