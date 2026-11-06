use super::ssh::Result;
use async_trait::async_trait;
use serde::Serialize;
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuMetrics {
    pub name: String,
    pub usage_percent: Option<f64>,
    pub user_percent: Option<f64>,
    pub system_percent: Option<f64>,
    pub idle_percent: Option<f64>,
    pub user_ticks: u64,
    pub system_ticks: u64,
    pub idle_ticks: u64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMetrics {
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub available_bytes: u64,
    pub usage_percent: f64,
    pub swap_total_bytes: u64,
    pub swap_used_bytes: u64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskMetrics {
    pub filesystem: String,
    pub mount_point: String,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub available_bytes: u64,
    pub usage_percent: f64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkMetrics {
    pub name: String,
    pub received_bytes: u64,
    pub sent_bytes: u64,
    pub receive_rate: Option<f64>,
    pub send_rate: Option<f64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerMetrics {
    pub server_id: String,
    pub session_id: String,
    pub collected_at: u64,
    pub hostname: String,
    pub operating_system: String,
    pub cpu: CpuMetrics,
    pub cores: Vec<CpuMetrics>,
    pub memory: MemoryMetrics,
    pub disks: Vec<DiskMetrics>,
    pub network: Vec<NetworkMetrics>,
    pub uptime: f64,
    pub load_average: [f64; 3],
}

// Raw remote counters are independent of the SSH transport and Linux text format.
#[derive(Clone, Debug)]
pub struct Sample {
    pub boot_id: String,
    pub hostname: String,
    pub operating_system: String,
    pub cpu: BTreeMap<String, [u64; 8]>,
    pub memory: MemoryMetrics,
    pub disks: Vec<DiskMetrics>,
    pub network: BTreeMap<String, (u64, u64)>,
    pub uptime: f64,
    pub load_average: [f64; 3],
}
impl Sample {
    pub fn metrics(
        &self,
        previous: Option<&Self>,
        server_id: &str,
        session_id: &str,
        collected_at: u64,
    ) -> ServerMetrics {
        let previous = previous.filter(|p| p.boot_id == self.boot_id && self.uptime > p.uptime);
        let cpu_previous = previous.filter(|p| p.cpu.keys().eq(self.cpu.keys()));
        let cpu = |name: &str, ticks: &[u64; 8]| {
            let delta = cpu_previous.and_then(|p| p.cpu.get(name)).and_then(|old| {
                let mut delta = [0; 8];
                for i in 0..8 {
                    delta[i] = ticks[i].checked_sub(old[i])?;
                }
                let total = delta
                    .iter()
                    .try_fold(0u64, |sum, value| sum.checked_add(*value))?;
                (total > 0).then_some((delta, total as f64))
            });
            CpuMetrics {
                name: name.into(),
                usage_percent: delta.map(|(d, t)| (1.0 - (d[3] as f64 + d[4] as f64) / t) * 100.0),
                user_percent: delta.map(|(d, t)| (d[0] as f64 + d[1] as f64) / t * 100.0),
                system_percent: delta
                    .map(|(d, t)| (d[2] as f64 + d[5] as f64 + d[6] as f64) / t * 100.0),
                idle_percent: delta.map(|(d, t)| (d[3] as f64 + d[4] as f64) / t * 100.0),
                user_ticks: ticks[0].saturating_add(ticks[1]),
                system_ticks: ticks[2].saturating_add(ticks[5]).saturating_add(ticks[6]),
                idle_ticks: ticks[3].saturating_add(ticks[4]),
            }
        };
        ServerMetrics {
            server_id: server_id.into(),
            session_id: session_id.into(),
            collected_at,
            hostname: self.hostname.clone(),
            operating_system: self.operating_system.clone(),
            cpu: cpu("cpu", &self.cpu["cpu"]),
            cores: self
                .cpu
                .iter()
                .filter(|(name, _)| *name != "cpu")
                .map(|(name, ticks)| cpu(name, ticks))
                .collect(),
            memory: self.memory.clone(),
            disks: self.disks.clone(),
            network: self
                .network
                .iter()
                .map(|(name, &(rx, tx))| {
                    let old = previous.and_then(|p| {
                        p.network
                            .get(name)
                            .map(|counts| (counts, self.uptime - p.uptime))
                    });
                    NetworkMetrics {
                        name: name.clone(),
                        received_bytes: rx,
                        sent_bytes: tx,
                        receive_rate: old.and_then(|(&(old_rx, _), dt)| {
                            rx.checked_sub(old_rx).map(|d| d as f64 / dt)
                        }),
                        send_rate: old.and_then(|(&(_, old_tx), dt)| {
                            tx.checked_sub(old_tx).map(|d| d as f64 / dt)
                        }),
                    }
                })
                .collect(),
            uptime: self.uptime,
            load_average: self.load_average,
        }
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorPacket {
    pub monitor_id: String,
    pub session_id: String,
    pub metrics: Option<ServerMetrics>,
    pub stopped: bool,
    pub error: Option<String>,
}
pub trait MonitorOutput: Send + Sync {
    fn send(&self, packet: MonitorPacket) -> Result<()>;
}
#[async_trait]
pub trait Monitors: Send + Sync {
    async fn start(
        &self,
        session_id: &str,
        monitor_id: &str,
        output: Arc<dyn MonitorOutput>,
    ) -> Result<()>;
    async fn stop(&self, monitor_id: &str) -> Result<()>;
    async fn shutdown(&self);
}
