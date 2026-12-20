fn main() -> std::io::Result<()> {
    smart_rules_core::service::serve(|_| None)
}
