use crate::domain::{
    monitor::*,
    ssh::{Result, SshError},
};
use std::collections::{BTreeMap, HashMap};

// Fixed, read-only template. Never interpolate user input into this command.
// A single quoted POSIX script also works when the account's login shell is fish/csh.
// Keep slow df BEFORE uptime/counters: it must not distort the network rate interval.
pub(super) const COMMAND: &str = concat!(
    "/bin/sh -c 'export LC_ALL=C; set -e; ",
    "[ \"$(uname -s)\" = Linux ] || exit 64; ",
    "printf \"__ONESHELL_BOOT__\\n\"; cat /proc/sys/kernel/random/boot_id; ",
    "printf \"__ONESHELL_HOST__\\n\"; cat /proc/sys/kernel/hostname; ",
    "printf \"__ONESHELL_OS__\\n\"; if [ -r /etc/os-release ]; then cat /etc/os-release; else uname -sr; fi; ",
    "printf \"__ONESHELL_DISKS__\\n\"; df -Pk; ",
    "printf \"__ONESHELL_UPTIME__\\n\"; cat /proc/uptime; ",
    "printf \"__ONESHELL_NETWORK__\\n\"; cat /proc/net/dev; ",
    "printf \"__ONESHELL_CPU__\\n\"; cat /proc/stat; ",
    "printf \"__ONESHELL_MEMORY__\\n\"; cat /proc/meminfo; ",
    "printf \"__ONESHELL_LOAD__\\n\"; cat /proc/loadavg'"
);

fn invalid() -> SshError {
    SshError::MonitorError
}
fn integer(value: &str) -> Result<u64> {
    value.parse().map_err(|_| invalid())
}
fn number(value: &str) -> Result<f64> {
    value
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && *n >= 0.0)
        .ok_or_else(invalid)
}
fn bytes(value: &str) -> Result<u64> {
    integer(value)?.checked_mul(1024).ok_or_else(invalid)
}
fn decode_df(value: &str) -> String {
    value
        .replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\134", "\\")
}
pub(super) fn parse(text: &str) -> Result<Sample> {
    let mut sections: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut current = "";
    for line in text.lines() {
        if line.starts_with("__ONESHELL_") && line.ends_with("__") {
            if sections.contains_key(line) {
                return Err(invalid());
            }
            current = line;
            sections.insert(current, Vec::new());
        } else if !line.is_empty() {
            sections.get_mut(current).ok_or_else(invalid)?.push(line);
        }
    }
    let section = |key| {
        sections
            .get(key)
            .filter(|lines| !lines.is_empty())
            .ok_or_else(invalid)
    };
    let boot_id = section("__ONESHELL_BOOT__")?[0].trim().to_string();
    let hostname = section("__ONESHELL_HOST__")?[0].trim().to_string();
    if boot_id.is_empty() || hostname.is_empty() {
        return Err(invalid());
    }
    let os = section("__ONESHELL_OS__")?;
    let operating_system = os
        .iter()
        .find_map(|line| line.strip_prefix("PRETTY_NAME="))
        .map(|name| name.trim_matches(['\'', '"']).to_string())
        .unwrap_or_else(|| os[0].to_string());
    let mut cpu = BTreeMap::new();
    for line in section("__ONESHELL_CPU__")? {
        let mut fields = line.split_whitespace();
        let name = fields.next().ok_or_else(invalid)?;
        if name != "cpu"
            && !name
                .strip_prefix("cpu")
                .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
        {
            continue;
        }
        let fields: Vec<_> = fields.collect();
        if fields.len() < 4 {
            return Err(invalid());
        }
        let mut ticks = [0; 8];
        // guest/guest_nice are already included in user/nice.
        for (i, value) in fields.iter().take(8).enumerate() {
            ticks[i] = integer(value)?;
        }
        if cpu.insert(name.into(), ticks).is_some() {
            return Err(invalid());
        }
    }
    if !cpu.contains_key("cpu") {
        return Err(invalid());
    }
    let mut mem = HashMap::new();
    for line in section("__ONESHELL_MEMORY__")? {
        let mut fields = line.split_whitespace();
        let key = fields.next().ok_or_else(invalid)?.trim_end_matches(':');
        let value = fields.next().ok_or_else(invalid)?;
        if fields.next() == Some("kB") {
            mem.insert(key, bytes(value)?);
        }
    }
    let get = |key| mem.get(key).copied().ok_or_else(invalid);
    let total = get("MemTotal")?;
    if total == 0 {
        return Err(invalid());
    }
    let available = match mem.get("MemAvailable") {
        Some(&value) => value,
        None => get("MemFree")?
            .saturating_add(get("Buffers")?)
            .saturating_add(get("Cached")?)
            .saturating_add(mem.get("SReclaimable").copied().unwrap_or(0))
            .saturating_sub(mem.get("Shmem").copied().unwrap_or(0)),
    }
    .min(total);
    let swap_total = get("SwapTotal")?;
    let swap_free = get("SwapFree")?;
    if swap_free > swap_total {
        return Err(invalid());
    }
    let memory = MemoryMetrics {
        total_bytes: total,
        used_bytes: total - available,
        available_bytes: available,
        usage_percent: (total - available) as f64 / total as f64 * 100.0,
        swap_total_bytes: swap_total,
        swap_used_bytes: swap_total - swap_free,
    };
    let mut network = BTreeMap::new();
    for line in section("__ONESHELL_NETWORK__")? {
        let Some((name, counters)) = line.rsplit_once(':') else {
            continue;
        };
        let fields: Vec<_> = counters.split_whitespace().collect();
        if fields.len() != 16 || name.trim().is_empty() {
            return Err(invalid());
        }
        let counts: Vec<_> = fields.iter().map(|f| integer(f)).collect::<Result<_>>()?;
        if network
            .insert(name.trim().into(), (counts[0], counts[8]))
            .is_some()
        {
            return Err(invalid());
        }
    }
    if network.is_empty() {
        return Err(invalid());
    }
    let mut disks = Vec::new();
    for line in section("__ONESHELL_DISKS__")?.iter().skip(1) {
        // Locate the numeric columns, preserving spaces in filesystem and mount names.
        let mut fields = Vec::new();
        let mut offset = 0;
        for word in line.split_whitespace() {
            let start = offset + line[offset..].find(word).ok_or_else(invalid)?;
            fields.push((start, word));
            offset = start + word.len();
        }
        let column = (1..fields.len().saturating_sub(4))
            .find(|&i| {
                fields[i..i + 3]
                    .iter()
                    .all(|(_, value)| integer(value).is_ok())
                    && fields[i + 3]
                        .1
                        .strip_suffix('%')
                        .is_some_and(|value| number(value).is_ok())
                    && fields[i + 4].1.starts_with('/')
            })
            .ok_or_else(invalid)?;
        let mount_point = decode_df(&line[fields[column + 4].0..]);
        disks.push(DiskMetrics {
            filesystem: decode_df(line[..fields[column].0].trim()),
            mount_point,
            total_bytes: bytes(fields[column].1)?,
            used_bytes: bytes(fields[column + 1].1)?,
            available_bytes: bytes(fields[column + 2].1)?,
            usage_percent: number(fields[column + 3].1.strip_suffix('%').ok_or_else(invalid)?)?,
        });
    }
    if disks.is_empty() {
        return Err(invalid());
    }
    let uptime = number(
        section("__ONESHELL_UPTIME__")?[0]
            .split_whitespace()
            .next()
            .ok_or_else(invalid)?,
    )?;
    let load: Vec<_> = section("__ONESHELL_LOAD__")?[0]
        .split_whitespace()
        .take(3)
        .map(number)
        .collect::<Result<_>>()?;
    let load_average = load.try_into().map_err(|_| invalid())?;
    Ok(Sample {
        boot_id,
        hostname,
        operating_system,
        cpu,
        memory,
        disks,
        network,
        uptime,
        load_average,
    })
}
