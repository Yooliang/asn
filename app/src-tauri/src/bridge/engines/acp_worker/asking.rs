use super::*;
use crate::bridge::engines::acp_client::asked_back::Question;
use crate::i18n::text;

const LABEL_MAX: usize = 80;
const CHOICES: std::ops::RangeInclusive<usize> = 2..=4;

fn listed(labels: &[String]) -> String {
    labels.iter().enumerate().map(|(i, l)| format!("\n{}. {l}", i + 1)).collect()
}

fn looks_like_option(line: &str) -> bool {
    let mut c = line.trim_start().chars();
    let digit = c.next().is_some_and(|c| c.is_ascii_digit());
    digit && c.as_str().trim_start().starts_with(['.', ')', '、', '．', '）', ':', '：'])
}

fn full(q: &Question) -> Vec<String> {
    q.options.iter().map(|(label, about)| if about.is_empty() { label.clone() } else { format!("{label}（{about}）") }).collect()
}

fn as_buttons(q: &Question) -> Option<String> {
    let mut words = q.words.clone();
    let mut labels = full(q);
    if labels.iter().any(|l| l.chars().count() > LABEL_MAX) {
        labels = q.options.iter().map(|(label, _)| label.clone()).collect();
        q.options.iter().filter(|(_, about)| !about.is_empty()).for_each(|(label, about)| words.push_str(&format!("\n{label}：{about}")));
    }
    let fits = CHOICES.contains(&labels.len()) && labels.iter().all(|l| l.chars().count() <= LABEL_MAX);
    let clear = !words.is_empty() && !words.lines().any(looks_like_option) && !words.contains("[ASN_ASK") && !labels.iter().any(|l| l.contains("[ASN_ASK"));
    (fits && clear && !q.many).then(|| format!("[ASN_ASK]\n{words}{}\n[ASN_ASK_END]", listed(&labels)))
}

pub(super) fn text_of(all: &[Question], buttons: bool) -> String {
    let many = |q: &Question| if q.many { text("zh-Hant", "partner.ask_many", &[]) } else { String::new() };
    match all {
        [] => String::new(),
        [q] => as_buttons(q).filter(|_| buttons).unwrap_or_else(|| format!("{}{}{}", q.words, many(q), listed(&full(q)))),
        _ => {
            let each = all.iter().enumerate().map(|(i, q)| format!("{}{}{}", text("zh-Hant", "partner.ask_nth", &[("n", &(i + 1).to_string()), ("question", &q.words)]), many(q), listed(&full(q))));
            each.chain([text("zh-Hant", "partner.ask_reply_all", &[])]).collect::<Vec<_>>().join("\n\n")
        }
    }
}

pub(super) fn without_own_block(text: &str) -> String {
    let kept: Vec<&str> = text.lines().filter(|l| !["[ASN_ASK]", "[ASN_ASK_END]"].contains(&l.trim())).collect();
    kept.join("\n").trim().to_string()
}

impl Job {
    fn owner_alone(&self) -> bool {
        !self.room && self.sender_agent.is_empty() && crate::relay::is_person_alias(&self.sender_node)
    }
}

impl Worker {
    pub(super) fn asked_text(&self, job: &Job) -> String {
        let all = self.st.lock().unwrap().asides.take_questions();
        if !all.is_empty() && job.no_reply {
            self.log(format!("{} questions asked back were not sent: no reply wanted id={}", all.len(), job.id));
        }
        text_of(&all, job.owner_alone())
    }
}

#[cfg(test)]
#[path = "asking_tests.rs"]
mod tests;
