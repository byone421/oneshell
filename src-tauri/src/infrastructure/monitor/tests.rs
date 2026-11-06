use super::linux::parse;

#[test]
fn fixed_posix_script_keeps_blocking_df_outside_network_sampling_interval() {
    let command = super::linux::COMMAND;
    assert!(command.starts_with("/bin/sh -c '") && command.ends_with('\''));
    assert!(!command[12..command.len() - 1].contains('\''));
    assert!(command.find("df -Pk").unwrap() < command.find("cat /proc/uptime").unwrap());
    assert!(command
        .contains("cat /proc/uptime; printf \"__ONESHELL_NETWORK__\\n\"; cat /proc/net/dev;"));
}

// Captured-format Linux fixture, never used as production monitoring data.
pub(crate) const SAMPLE: &str = r#"__ONESHELL_BOOT__
boot-a
__ONESHELL_HOST__
linux-fixture
__ONESHELL_OS__
NAME=Linux
PRETTY_NAME="Linux Test"
__ONESHELL_CPU__
cpu 100 20 30 400 10 5 5 0 60 10
cpu0 50 10 15 200 5 2 3 0 30 5
cpu1 50 10 15 200 5 3 2 0 30 5
intr 42
__ONESHELL_MEMORY__
MemTotal: 1000 kB
MemFree: 100 kB
MemAvailable: 400 kB
Buffers: 50 kB
Cached: 200 kB
SReclaimable: 60 kB
Shmem: 10 kB
SwapTotal: 500 kB
SwapFree: 300 kB
HugePages_Total: 0
__ONESHELL_NETWORK__
Inter-| Receive | Transmit
 face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed
    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0
  eth0: 1000 1 0 0 0 0 0 0 2000 1 0 0 0 0 0 0
__ONESHELL_DISKS__
Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/sda1 1000 600 350 64% /
/dev/sdb1 2000 500 1500 25% /mnt/中文  files
__ONESHELL_UPTIME__
100.00 99.00
__ONESHELL_LOAD__
0.10 0.20 0.30 1/100 42
"#;

#[test]
fn parses_linux_units_disks_spaces_swap_and_first_sample() {
    let sample = parse(SAMPLE).unwrap();
    let m = sample.metrics(None, "server", "session", 123);
    assert_eq!(m.hostname, "linux-fixture");
    assert_eq!(m.operating_system, "Linux Test");
    assert_eq!(m.memory.total_bytes, 1024000);
    assert_eq!(m.memory.used_bytes, 614400);
    assert_eq!(m.memory.available_bytes, 409600);
    assert_eq!(m.memory.usage_percent, 60.0);
    assert_eq!(m.memory.swap_used_bytes, 204800);
    assert_eq!(m.disks[0].available_bytes, 350 * 1024);
    assert_eq!(m.disks[0].usage_percent, 64.0);
    assert_eq!(m.disks[1].mount_point, "/mnt/中文  files");
    assert_eq!(m.cpu.usage_percent, None);
    assert_eq!(m.cores.len(), 2);
    assert_eq!(m.network.len(), 2);
    assert!(m.network.iter().all(|n| n.receive_rate.is_none()));
    assert_eq!(m.load_average, [0.1, 0.2, 0.3]);
}
#[test]
fn cpu_deltas_exclude_guest_and_network_uses_actual_interval() {
    let old = parse(SAMPLE).unwrap();
    let mut next = old.clone();
    next.uptime += 4.0;
    next.cpu
        .insert("cpu".into(), [120, 20, 40, 450, 20, 10, 10, 0]);
    next.cpu
        .insert("cpu0".into(), [70, 10, 15, 220, 5, 2, 3, 0]);
    next.network.insert("eth0".into(), (1400, 2800));
    let m = next.metrics(Some(&old), "s", "id", 100);
    assert_eq!(m.cpu.usage_percent, Some(40.0));
    assert_eq!(m.cpu.user_percent, Some(20.0));
    assert_eq!(m.cpu.system_percent, Some(20.0));
    assert_eq!(m.cpu.idle_percent, Some(60.0));
    assert_eq!(m.cores[0].usage_percent, Some(50.0));
    assert_eq!(m.network[0].receive_rate, Some(100.0));
    assert_eq!(m.network[0].send_rate, Some(200.0));
}
#[test]
fn reboot_reset_zero_interval_and_interface_topology_changes_reset_baselines() {
    let old = parse(SAMPLE).unwrap();
    let mut next = old.clone();
    next.uptime += 4.0;
    next.cpu.get_mut("cpu").unwrap()[0] = 1;
    next.network.insert("eth0".into(), (1, 1));
    next.network.remove("lo");
    next.network.insert("eth1".into(), (10, 20));
    let m = next.metrics(Some(&old), "s", "id", 100);
    assert!(m.cpu.usage_percent.is_none());
    assert!(m
        .network
        .iter()
        .all(|n| n.receive_rate.is_none() && n.send_rate.is_none()));
    for (boot, uptime) in [("boot-b", 104.0), ("boot-a", 10.0), ("boot-a", 100.0)] {
        next.boot_id = boot.into();
        next.uptime = uptime;
        let m = next.metrics(Some(&old), "s", "id", 100);
        assert!(m.cpu.usage_percent.is_none());
        assert!(m.network.iter().all(|n| n.receive_rate.is_none()));
    }
    next.boot_id = old.boot_id.clone();
    next.uptime = 104.0;
    next.cpu.remove("cpu1");
    assert!(next.metrics(Some(&old), "s", "id", 100).cores[0]
        .usage_percent
        .is_none());
}
#[test]
fn rejects_partial_malformed_overflow_and_nonfinite_samples() {
    for malformed in [
        SAMPLE.replace("cpu 100", "cpu bad"),
        SAMPLE.replace("1000 kB", "18446744073709551615 kB"),
        SAMPLE.replace("0.10 0.20", "NaN 0.20"),
        SAMPLE.replace("100.00 99.00", "-1 99.00"),
        SAMPLE.replace("MemTotal: 1000", "MemTotal: 0"),
        SAMPLE.replace("SwapFree: 300", "SwapFree: 900"),
        SAMPLE.replace("__ONESHELL_CPU__", "__ONESHELL_LOAD__"),
        SAMPLE[..SAMPLE.find("__ONESHELL_DISKS__").unwrap()].into(),
    ] {
        assert!(parse(&malformed).is_err());
    }
}
#[test]
fn older_meminfo_fallback_and_escaped_df_mounts() {
    let sample = parse(
        &SAMPLE
            .replace("MemAvailable: 400 kB\n", "")
            .replace("/mnt/中文  files", "/mnt/中文\\040files"),
    )
    .unwrap();
    assert_eq!(sample.memory.available_bytes, 400 * 1024);
    assert_eq!(sample.disks[1].mount_point, "/mnt/中文 files");
    let sample = parse(&SAMPLE.replace("/dev/sdb1", "host:/export/team  data")).unwrap();
    assert_eq!(sample.disks[1].filesystem, "host:/export/team  data");
    assert_eq!(sample.disks[1].mount_point, "/mnt/中文  files");
}
