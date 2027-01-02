use super::{ModelSource, Reads, Remote};
use crate::agent_tools::models::{Code, Vendor, VendorModels};

pub const SOURCE: ModelSource = ModelSource { vendor: Vendor::Claude, id: "claude", program: "claude", reads: Reads::Never, from_text: |_| unsupported(), report_max: None, slow_to_ask: false, on: || true, remote: Remote::Arg(|| true) };

fn unsupported() -> VendorModels {
    VendorModels::unavailable(Vendor::Claude, Code::Unsupported, "claude has no command that lists models (claude --help only has --model)")
}
