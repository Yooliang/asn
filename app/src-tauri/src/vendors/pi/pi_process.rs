use super::{ProcessMark, PLAIN};

pub const MARK: ProcessMark = ProcessMark { engine: "pi", shown: "pi", program: |stem| stem == "pi", packages: &["pi-coding-agent", "/@mariozechner/pi"], ..PLAIN };
