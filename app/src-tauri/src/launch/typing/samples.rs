pub(super) const RULE: &str = "────────────────────────";

pub(super) const MODEL: &str = "                                                           Gemini Neon · high";

pub(crate) fn boxed(above: &str, inside: &str, footer: &str) -> String {
    format!("{above}\n{RULE}\n{inside}\n{RULE}\n{footer}\n")
}

pub(crate) fn idle() -> String {
    boxed("> 忙碌時插入的第二則：只回「收到二」。\n  收到二", ">", "? for shortcuts                                            Gemini Neon · high")
}

pub(super) const THREE_LINES: &str = "這是探針第一行，只回「收到一」，不要用任何工具。\n第二行：中文與符號 !@#$ /help ?\n第三行結束。";

pub(super) fn pasted_three() -> String {
    boxed("", "> 這是探針第一行，只回「收到一」，不要用任何工具。\n  第二行：中文與符號 !@#$ /help ?\n  第三行結束。", MODEL)
}

pub(super) fn pasted_long() -> String {
    boxed("", "> [Pasted text #1 +201 lines]", MODEL)
}

pub(crate) fn generating() -> String {
    boxed(
        "> 請寫一篇 500 字左右的短文介紹台灣的春天，不要用任何工具。\n⣽ Generating...",
        ">",
        "esc to cancel                                              Gemini Neon · high",
    )
}

pub(super) fn queued() -> String {
    boxed(
        "⣟ Generating...\n▸ 忙碌時插入的第二則：只回「收到二」。 (alt+m to send immediately)",
        ">",
        "  Press up to edit queued messages                         Gemini Neon · high",
    )
}

pub(super) fn running_tool() -> String {
    boxed(
        "● Running (ping -n 25 127.0.0.1) (ctrl+o to expand)\n⣾ Running command... 4s\n└ Tip: To disable tips, toggle Show Tips in /settings.",
        ">",
        "esc to cancel                                              Gemini Neon · high",
    )
}

pub(super) const PERMISSION: &str = "Requesting permission for:
   echo asn-probe
Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with 'echo asn-probe'
  3. Yes, and always allow for commands that start with 'echo asn-probe' (Persist to settings.json)
  4. No, cancel
  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
esc to cancel                              Gemini Neon · high · ⚑ 1 needs you · alt+[ agents
";

pub(super) fn ended() -> String {
    boxed("> /exit\n  這個 /exit 被當作一般訊息送出了…", ">", MODEL)
}

pub(super) fn grok(sample: &str) -> String {
    let read = |dir: &str| std::fs::read_to_string(format!("{}/tests/fixtures/{dir}/grok-{sample}.txt", env!("CARGO_MANIFEST_DIR")));
    read("typing-screens").or_else(|_| read("term-screens")).unwrap()
}

pub(super) fn claude(sample: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/typing-screens/claude-{sample}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}
