#[derive(Default)]
pub struct AppState {
    pub app_name: &'static str,
}

pub struct ExitState(pub std::sync::Arc<std::sync::atomic::AtomicU8>);
