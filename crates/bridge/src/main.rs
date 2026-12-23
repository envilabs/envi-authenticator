//! The bridge on its own, for tests. The app holds the same code and is what browsers really start.

fn main() -> std::io::Result<()> {
    authenticator_bridge::relay()
}
