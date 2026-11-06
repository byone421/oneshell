# 阶段五验证记录

范围仅为《开发阶段.md》的阶段 5：Linux 远程服务器监控。本次未实施阶段六稳定性专项或阶段七发布打包。

## 实现

- Rust/TypeScript 均增加监控 Domain 模型和接口、Application 用例与 Infrastructure 适配；Tauri Commands 只收参和转发。
- 每 4 秒复用现有 SSH 连接，以独立 Exec Channel 执行固定 `/bin/sh -c` 模板。不依赖远程登录 Shell 的 POSIX 语法，不安装 Agent。
- Linux 解析覆盖 CPU/每核、内存/Swap、磁盘/挂载点、多网卡、主机名/OS/uptime/load。CPU 差值排除重复 guest 时间，网络差值以紧邻计数器读取的远端 uptime 计时；慢 df 放在这组采样之前。
- 首次采样、CPU 拓扑变化、零差值、boot ID 变化、uptime 回退、单项计数器回退和新网卡均不生成虚假速率。缺失或无效数据明确报错。
- CancellationToken 关联 Session；任务停止、断线、前端卸载与应用退出均有清理。迟到的 Channel OPEN 由独立且有数量上限的任务接收并关闭。
- 右侧非模态面板跟随活动终端；支持开始/停止、错误重试、最后采样标记、CPU/内存趋势和各项明细。最多 5 分钟/76 个点。

## 自动验证

执行命令：

```powershell
npm test
npm run build
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

监控新增 9 项 Rust 测试、3 项前端测试：

最终结果：前端 24 项测试通过，Rust 40 项测试通过、1 项既有真实终端测试按默认配置忽略。`npm run build`、`cargo fmt --check`、`cargo check` 均通过。构建保留 Vite 单包超过 500 KiB 的提示（包含 Recharts/xterm），Rust 保留两项既有 dead_code 警告；未扩大到阶段六性能专项。

| 场景 | 验证方式 |
| --- | --- |
| CPU 使用变化、用户/系统/空闲、每核及 guest 不重复计数 | 两份累计计数的确定值断言 |
| 内存、可用内存兼容回退、Swap、磁盘单位、空格与 Unicode 路径 | Linux 文本夹具解析 |
| 网络速率、多网卡、新网卡、计数器重置、重启与异常采样 | 相邻样本的确定值与空值断言 |
| 固定 POSIX 模板与磁盘命令不干扰网络计时 | 命令结构断言 |
| 4 秒采集、停止后不再 Exec、SSH 断开后停止 | 本机 russh 协议服务器与任务生命周期测试 |
| 监控期间终端收发、取消后 SSH 保持连接 | 独立 Exec 和 PTY Channel 并行测试 |
| 不支持的系统、拒绝 Exec、部分输出、迟到 OPEN、命令超时、应用退出 | 协议夹具错误注入及 Channel 关闭断言 |
| 前端延迟 start/stop、立即卸载、错误重试、旧 Session 数据过滤 | Application 用例测试 |
| 历史数据时间和数量上限、换 Session/重启重置 | 前端历史窗口测试 |

## 浏览器验证

开发夹具 `tests/monitor-ui.html` 使用真实 App、MonitorPanel、xterm 组件及明确标注的模拟 Gateway。已验证首次采样空值、后续趋势、终端同时输入、停止/重新开始、切换会话、迟到旧数据隔离、错误/重试、断线清空、关闭面板，以及 1440×900 和 390×844 布局。截图中的指标均为测试数据：

- [桌面截图](phase-5-desktop.jpg)
- [窄窗口截图](phase-5-mobile.jpg)
- [正常应用未连接状态](phase-5-empty.jpg)，没有模拟指标。

## 验证边界

本机 SSH 协议测试不等同于真实 OpenSSH/Linux 服务器验收。本次没有指定可用的真实 Linux 测试服务器，因此尚未验证远端实时指标与系统工具的现场对照、实际服务器重启、fish/csh 登录账号或慢网络磁盘。macOS/Windows Server 采集按阶段要求保留未实现状态。

首次 Rust 检查遇到迁移目录遗留的 Tauri 构建缓存路径，执行 `cargo clean -p tauri` 后恢复；未修改源配置解决环境问题。Windows 凭据库测试需要正常用户权限，受限沙箱中返回 CredentialUnavailable，完整测试在批准的正常用户环境运行。
