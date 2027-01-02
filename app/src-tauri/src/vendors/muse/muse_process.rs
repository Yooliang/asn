use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "muse-code", shown: "muse", program: |stem| stem == "muse" || stem.starts_with("muse-bin-"), script_by_program: false, ..PLAIN };
