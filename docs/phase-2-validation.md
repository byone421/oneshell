# 阶段二验证记录

当前结论：**阶段二已满足本阶段验收标准。没有进入阶段三。**

## 已编写的实现

- Rust Domain 的服务器、连接选项、HostKey、会话状态、错误类型及 Repository/CredentialStore/SshSessions 接口。
- Application 的连接、断开、状态查询、会话列表、主机确认、服务器配置与凭据管理。
- russh TCP/SSH 握手、密码与私钥认证、15 秒连接期限、取消、保活与断线检测。
- 未知主机拒绝当前握手；用户确认后持久化信任记录并重新验证密钥。已有记录不允许覆盖变化后的密钥。
- 独立会话、关联会话 ID 的事件、单会话取消与断开、退出时取消握手和回收会话。
- SQLx SQLite 保存配置与信任记录；keyring 保存秘密，不提供明文回退。
- 凭据更新使用新引用，配置写成功后清理旧引用；提前持久化清理日志以恢复失败回滚。
- 浅色 UI 中的连接按钮、并行会话状态、指纹确认、安全警告、失败提示和断开按钮。

## 已执行的检查

| 检查 | 结果 |
| --- | --- |
| `npm run build` | 通过，TypeScript strict 与 Vite 构建成功 |
| `npm test` | 5 项通过 |
| `cargo fmt --check --manifest-path src-tauri/Cargo.toml` | 通过 |
| `cargo check --manifest-path src-tauri/Cargo.toml` | 通过，保留原有 2 条未使用代码警告 |
| `cargo test --manifest-path src-tauri/Cargo.toml` | 12 项通过；系统凭据库测试在获准的沙箱外执行 |

前端测试覆盖：秘密不会混入服务器配置、用例传递准确会话 ID 与信任决定、旧状态不会覆盖断开后的状态、浏览器预览拒绝 SSH 且不生成假连接、React StrictMode 重复订阅清理不会错误禁用连接按钮。

Rust 测试已通过：未知/变化 HostKey、主机端口隔离、多个会话独立关闭、握手超时释放 TCP、关闭应用时取消握手、凭据创建/读取/更新/删除、保存失败保留旧凭据、失败回滚的清理日志重试、缺失凭据提前失败、SQLite 信任记录不允许覆盖、本机 SSH 协议密码与加密私钥认证、Windows 凭据库实际 CRUD。

## 逐项验收

| 场景 | 当前证据 |
| --- | --- |
| 正确/错误密码连接 | 本机 russh 服务进行真实协议认证：正确密码 Connected，错误密码 AuthenticationFailed |
| 正确/错误私钥连接 | 加密 Ed25519 私钥认证成功；错误私钥拒绝；错误私钥口令 InvalidPrivateKey |
| 未知 HostKey 必须确认 | 未信任时停止握手、状态 VerifyingHost、服务端认证次数为零；明确保存信任后重连成功 |
| HostKey 变化阻止连接 | 原主机端口不变、更换服务端密钥：HostKeyMismatch，认证次数不增加 |
| 多会话独立连接与关闭 | 同一服务器两条真实协议连接独立，关闭一条后另一条仍为 Connected；不同 server_id 独立状态单元测试通过 |
| 超时释放资源 | 对发送 SSH banner 后停止握手的 TCP 服务超时退出，服务端读到 EOF |
| 应用关闭清理 Session | 生产 SessionManager shutdown 测试全部会话取消；进行中的握手退出、TCP 关闭；退出回调接入该方法，重复退出请求等待清理结束 |
| 操作系统凭据库 | Windows Credential Manager 实际创建、读取、更新、删除测试通过 |

测试环境为 Windows，本机回环 SSH 服务使用 russh 实现。协议测试没有替换生产 SSH 客户端，真实执行 TCP、握手、主机校验、密码/私钥认证；但服务端是测试夹具，不能当作外部 Linux/OpenSSH 互操作实测。Application 的凭据故障用例使用内存 Mock，生产 Windows 凭据适配器另有真实系统测试。

初期下载受 TLS 与自动审批服务 503 阻塞；随后经审批成功下载依赖。最初候选 russh 0.54.6 因传递依赖被撤回无法解析，核对后选择固定稳定版 0.65.1（最低 Rust 1.89，本机为 1.99）。Cargo.lock 已同步。没有升级已有前端依赖。

## 已知限制

- 尚未执行外部 Linux/OpenSSH、macOS/Linux 系统凭据服务与桌面 GUI 端到端测试；本阶段依照规范允许使用测试服务和单元测试验收，未将这些场景报告为实测通过。
- 现有 `AppError` 和 `AppState.app_name` 各有一条未使用代码警告，不影响检查通过。
- 本阶段只建立 SSH 连接，不提供 Shell、PTY、SFTP 或监控。

## 复现命令

```powershell
cargo fetch --manifest-path src-tauri/Cargo.toml
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
npm test
npm run build
npm run tauri dev
```

Windows 系统凭据测试需要用户凭据服务权限。受限沙箱中的同一测试会返回 CredentialUnavailable；已在获准的沙箱外重跑全部 Rust 测试并通过。未开始阶段三。
