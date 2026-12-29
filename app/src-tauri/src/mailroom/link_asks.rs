use crate::bell::{BellKind, Ring};
use crate::link_run::Rings;
use crate::poll_pace::Poll;
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Ask {
    View,
    Switch,
    Secret,
    Term,
    Launch,
    Partner,
}

impl Ask {
    pub(crate) const ALL: [Ask; 6] = [Ask::View, Ask::Switch, Ask::Secret, Ask::Term, Ask::Launch, Ask::Partner];

    pub(crate) fn kind(self) -> &'static str {
        match self {
            Ask::View => "view_req",
            Ask::Switch => "acct_switch",
            Ask::Secret => "secret_req",
            Ask::Term => "term_req",
            Ask::Launch => "launch",
            Ask::Partner => "partner_op",
        }
    }

    pub(crate) fn after(self, none: bool) -> Poll {
        if none { Poll::Asked(self) } else { Poll::Command }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Asks(u8);

impl Asks {
    pub(crate) fn those(want: impl Fn(&str) -> bool) -> Asks {
        Asks(Ask::ALL.into_iter().filter(|a| want(a.kind())).fold(0, |set, a| set | 1 << a as u8))
    }

    pub(crate) fn listed(list: &Value) -> Asks {
        Asks::those(|kind| lists(list, kind))
    }

    pub(crate) fn has(self, ask: Ask) -> bool {
        self.0 & 1 << ask as u8 != 0
    }

    pub(crate) fn common(self, other: Asks) -> Asks {
        Asks(self.0 & other.0)
    }
}

fn lists(list: &Value, kind: &str) -> bool {
    list.as_array().is_some_and(|all| all.iter().any(|v| v == kind))
}

pub(crate) fn none_in(answer: &Value, list: &str) -> bool {
    answer[list].as_array().is_some_and(Vec::is_empty)
}

pub(crate) fn no_extra(answer: &Value, list: &str) -> bool {
    answer[list].is_null() || none_in(answer, list)
}

fn answered(body: &Value) -> Asks {
    Asks::those(|kind| body["pending"][kind].is_boolean() && !lists(&body["unsure"], kind))
}

impl Rings {
    pub(crate) fn waiting_from(&self, action: &str, got: &Result<Value, String>) {
        match got {
            Ok(body) if action == "resume" && body["known"].is_array() => self.waiting_heard(body),
            Ok(_) if action != "resume" => {}
            Ok(_) => self.waiting_unheard(),
            Err(_) => self.waiting_unheard(),
        }
    }

    pub(crate) fn waiting_heard(&self, body: &Value) {
        let heard = if self.has_ears() { answered(body) } else { Asks::default() };
        self.polls.waiting_known(heard);
        for ask in Ask::ALL {
            if body["pending"][ask.kind()] == true {
                self.ring(Ring::Bell(BellKind::Scoped(ask.kind().to_string())));
            }
        }
    }

    pub(crate) fn waiting_unheard(&self) {
        self.polls.waiting_known(Asks::default());
    }
}
