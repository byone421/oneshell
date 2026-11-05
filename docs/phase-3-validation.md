# 阶段三验证记录

验证日期：2026-11-05。范围仅为终端交互与多会话；SFTP、监控未实现。

状态：功能代码已实现，自动检查通过，仍有桌面界面验收待完成，暂不报告本阶段完成。

## 已实现

- xterm.js 与 fit、web-links、search、unicode11 插件，浅色外壳配深色终端。
- 复用已认证 SSH Session，创建独立 Channel，申请 xterm-256color PTY 和 Shell。
- 原始字节输入输出、ANSI/UTF-8、PTY resize、多标签独立生命周期。
- 清屏、搜索、重连、新建/关闭终端、断开 SSH、阶段三规定的快捷键。
- 16 KiB 输出分批、8 ms 合并、256 KiB 输出确认窗口；渲染完成后 ACK。
- 输入有界队列和串行发送，读写半边并发；关闭、取消、迟到 OPEN 和应用退出清理。

## 已执行检查

| 检查 | 结果 |
| --- | --- |
| `npm test` | 10 项通过，包含 5 项新增终端输入/Tab/快捷键回归 |
| `npm run build` | 通过；主 JS 约 639 kB，保留 Vite 大于 500 kB 提示 |
| `cargo fmt --check --manifest-path src-tauri/Cargo.toml` | 通过 |
| `cargo check --manifest-path src-tauri/Cargo.toml` | 通过；保留原有两项 dead_code 提示 |
| `cargo test --manifest-path src-tauri/Cargo.toml` | 14 项通过；真实服务器测试默认忽略 |
| `saved_linux_terminal_acceptance -- --ignored --nocapture` | 单独执行通过，使用用户授权的已保存 Linux 测试服务器 |

Rust 协议回归使用本机真实 russh SSH 协议，终端服务是测试 echo 实现，不将其当成 Linux Shell 验收。新增覆盖 PTY/Shell 拒绝关闭通道、OPEN 确认前取消后仍清理迟到通道、2 MiB 数据与 resize 并发、背压恢复，以及 EOF 后保留退出码。

## 真实 Linux 验收

使用已保存服务器配置和已有 HostKey 信任记录，以系统凭据库读取凭据。测试读取本地数据库副本，不在日志或文档中输出秘密，不修改服务器配置。vim 使用无文件模式并退出时丢弃缓冲区。

| 验收项 | 已获得证据 |
| --- | --- |
| 进入真实 Shell | PTY/Shell 申请成功并执行命令 |
| ls、pwd、cd、cat | 读取 /tmp 与 /etc/os-release，通过 |
| top | 收到真实 load average 屏幕输出，Ctrl+C 退出，通过 |
| vim | 进入备用屏幕、输入中文、无保存退出，通过 |
| 中文传输 | 中文和 emoji 原始字节正确返回，通过 |
| 方向键/Tab | 方向键删除编辑结果正确，Tab 补全后 pwd 为 /tmp，通过 |
| Ctrl+C/D | 中断 sleep/top；Ctrl+D 关闭 Shell 且退出码为 0，通过 |
| PTY resize | 从 80×24 调整为 100×35，远端 stty size 返回 35 100，通过 |
| 两个终端独立 | 同一 SSH Session 创建两个 PTY，关闭第一个后第二个仍响应，通过 |
| 大量输出传输 | 1 MiB 原始输出完整接收并确认，修复后复测约 0.60 秒 |
| Session 关闭资源释放 | 断开 SSH 后终端收到 closed，终端及 SSH shutdown 返回，通过 |

以上为真实 SSH 后端测试，不等同于桌面 xterm 与 Tauri IPC 全链路测试。

## 界面验证与待验收项

在浏览器打开 `http://localhost:1420/tests/terminal-ui.html`，已看到真实 xterm 绘制的中文、emoji 和 ANSI 绿色。该页面有明确“模拟 IPC，非真实 SSH”标记，仅用于 UI 测试，生产构建不包含此入口，也不读取凭据。

计算机操作验证被用户通过 Escape 中止，后续未再操作界面。以下尚未完成，不能将后端传输耗时视为界面流畅度证据：

1. 桌面版连接后可见真实 Shell，输入与显示、中文输入法组合输入正常。
2. 桌面 Tab 切换/关闭、搜索/清屏/重连及 F11 全屏的端到端操作。
3. 大量输出期间界面仍响应，测试夹具提供“渲染 1 MiB 输出”及动画帧间隔记录。

可在桌面版用已保存测试服务器，打开两个终端分别执行 pwd，关闭其一确认另一终端继续响应；用工具栏搜索输出、清屏、重连，并调整窗口后运行 stty size。使用 `head -c 1048576 /dev/zero | tr '\000' x` 检查大量输出期间 Tab 和工具栏的响应。

## 限制

- OPEN 请求若 15 秒不确认，会断开整个 SSH Session；russh 在确认前不提供 Channel ID，需要关闭传输释放未确认的协议状态。正常关闭 Tab 只关闭其自身 Channel。
- Windows 主机与一台 Linux 服务器已验证；未进行 macOS/Linux 桌面运行验证，也未验证 htop（已验证 top）。
- 主 JS 包体积提示及两项已有 Rust dead_code 提示均不影响本次构建，但尚未消除。

阶段三验收结论：尚未全部满足。不得进入阶段四。
