use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct AppHealth {
    pub success: bool,
    #[serde(rename = "appName")]
    pub app_name: String,
    pub version: String,
}
