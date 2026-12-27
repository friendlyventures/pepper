// Built only inside the operator Docker build as tests/owner.rs. Test devices
// are registered via the ordinary Store test fixture on a fresh tmpfs copy.
// Nothing in this harness is linked into the node.
include!("../src/main.rs");

mod client {
    include!("node.rs");
    include!("snapshot/owner.rs");
    include!("snapshot/self_test.rs");
}
