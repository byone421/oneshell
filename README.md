# OneShell

**一个简洁的 SSH 远程服务器管理桌面应用。**

中文 | [English](README.en.md)

OneShell 将服务器管理、SSH 终端、SFTP 文件传输和服务器监控放在同一个工作区，基于 Tauri 2、Rust、React 和 TypeScript 构建。当前版本为 **v0.5.0**，支持中文 / 英文界面、多种工作区主题和终端配色。

![OneShell 中文主页](docs/home.png)

## 功能

- **服务器管理**：添加、编辑、搜索和收藏服务器，自定义分组名称、颜色及顺序，查看连接历史并快速重连。
- **SSH 连接**：支持密码、私钥及加密私钥认证，首次连接确认 SHA256 主机指纹，主机密钥变化时阻止连接。
- **多标签终端**：使用 xterm.js 提供真实远程 Shell，支持独立终端、中文输入输出、终端搜索、清屏、重连、窗口尺寸同步及多终端排列。
- **SFTP 文件管理**：浏览本地与远程目录，上传 / 下载文件及文件夹，新建文件和目录、重命名、删除、修改权限，使用内置文本编辑器或外部编辑器编辑文件。
- **传输队列**：查看进度和速度，取消任务，处理同名文件冲突；后台传输与终端交互可同时进行。
- **灵活的文件工作区**：SFTP 面板可停靠在右侧、下方或独立窗口，支持调整尺寸和目录标签页。
- **服务器监控**：通过已有 SSH 连接采集远程 Linux 服务器的 CPU、内存、磁盘、网络和系统负载，显示趋势图，无需安装远程 Agent；监控面板可单独开窗。
- **systemd 服务管理**：查看和搜索远程 Linux 服务状态，确认后启动、停止或重启服务；使用当前 SSH 用户权限，面板可单独开窗。
- **快捷指令**：按分组保存常用终端命令，可限定适用服务器，并在终端命令栏中插入；支持使用时填写路径参数，也可在快捷指令窗口中新增、编辑和删除。
- **本地存储**：SQLite 保存服务器配置、信任记录及历史；密码和私钥口令保存在操作系统凭据库中。

## 下载与运行

版本文件以 [GitHub Releases](https://github.com/byone421/oneshell/releases) 中实际发布的附件为准。

| 平台 | 运行要求 | 构建方式 |
| --- | --- | --- |
| Windows x64 | Windows 10 / 11，Microsoft Edge WebView2 Runtime | 可直接运行 `OneShell.exe`，也可构建 NSIS 安装包 |
| Windows ARM64 | Windows ARM64，Microsoft Edge WebView2 Runtime | ARM64 NSIS 安装包 |
| macOS Apple Silicon | macOS 12.3 或更高版本 | 原生 arm64 DMG 构建配置 |
| macOS Intel | macOS 12.3 或更高版本 | 原生 x64 DMG 构建配置 |

Windows 的 `OneShell.exe` 可以直接双击运行，无需安装 OneShell，但系统必须具备 WebView2 Runtime。应用数据仍保存到用户目录，不是数据随 EXE 存放的便携模式。NSIS 安装器可在需要时联网安装 WebView2。

macOS 已提供原生构建和 GitHub Actions 配置，实际运行及安装兼容性仍需在 Mac 上验证。当前 CI 使用 ad-hoc 签名，尚未配置 Apple Developer ID 签名及公证。

## 开始使用

1. 打开应用，点击“添加服务器”，填写地址、端口、用户名及认证方式。私钥认证需要填写本地私钥的绝对路径。
2. 连接时，通过可信渠道核对服务器的 SHA256 指纹，确认后继续认证。
3. 进入终端后，使用顶部“文件”“监控”或“服务”打开对应面板；监控和服务面板可单独开窗，通过加号创建更多终端。
4. 在设置中切换界面语言、工作区主题、终端配色和 SFTP 默认打开位置，并管理快捷指令；在终端命令栏中选择快捷指令即可插入命令。

监控功能目前仅支持 **远程 Linux 服务器**，与运行 OneShell 的本机操作系统无关。

## 本地开发

需要 Node.js 22+、Rust stable 和对应平台的 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。Windows 需要 Visual Studio Build Tools 的“使用 C++ 的桌面开发”组件；macOS 需要 Xcode Command Line Tools。

```bash
git clone https://github.com/byone421/oneshell.git
cd oneshell
npm ci
npm run tauri dev
```

仅预览前端界面：

```bash
npm run dev
```

浏览器预览使用明确标记的示例配置，不能连接 SSH、访问系统凭据库或替代桌面应用。

### 构建

在对应操作系统上运行：

```bash
# Windows x64：NSIS 安装包
npm run package:windows

# Windows ARM64：NSIS 安装包
npm run package:windows:arm64

# macOS：Apple Silicon
rustup target add aarch64-apple-darwin
npm run package:mac:arm64

# macOS：Intel
rustup target add x86_64-apple-darwin
npm run package:mac:x64
```

Windows ARM64 构建需要 Visual Studio 的 ARM64 C++ 工具链。GitHub Actions 会在 x64 runner 上使用 `amd64_arm64` MSVC 交叉编译配置。

| 产物 | 默认路径 |
| --- | --- |
| Windows 可执行文件 | `src-tauri/target/x86_64-pc-windows-msvc/release/OneShell.exe` |
| Windows 安装包 | `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/` |
| Windows ARM64 安装包 | `src-tauri/target/aarch64-pc-windows-msvc/release/bundle/nsis/` |
| Apple Silicon DMG | `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/` |
| Intel DMG | `src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/` |

[GitHub Actions 工作流](.github/workflows/package.yml) 在 Windows、Apple Silicon Mac 和 Intel Mac runner 上分别测试和打包，支持手动触发及 `v*` 标签触发。成功构建后可在 Actions 的 Artifacts 中下载产物和 SHA-256 清单；工作流不会自动发布 GitHub Release。

### 检查与测试

```bash
npm test
npm run build
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

原生凭据库测试需要可用的 Windows Credential Manager 或 macOS Keychain；受限沙箱可能拒绝访问。默认 SSH / SFTP 协议测试使用本机测试服务器，不代表真实远程环境验收；真实服务器测试需要显式指定目标，默认忽略。

## 项目结构

```text
src/
  presentation/       # 页面、组件、交互和状态
  application/        # 用例与流程编排
  domain/             # 业务实体、规则和接口
  infrastructure/     # Tauri IPC 适配
src-tauri/src/
  interfaces/         # Tauri Commands
  application/        # Rust 应用用例
  domain/             # 核心模型与接口
  infrastructure/     # SSH、SFTP、SQLite、凭据和系统能力
docs/                 # 中英文主页截图
```

前后端均采用四层架构，依赖方向指向 Domain。主要技术包括 Tauri 2、Rust、React 19、TypeScript strict、Vite、Zustand、xterm.js、Recharts、russh、russh-sftp、SQLx 和 keyring。

## 数据与安全

- 密码与私钥口令仅保存在 Windows Credential Manager / macOS Keychain，SQLite 只保存引用。私钥文件由用户自行保管。
- 首次连接需要明确确认主机指纹，指纹变化时阻止连接，不自动信任未知或变化的主机密钥。
- 删除或覆盖文件需要确认。退出应用会清理连接和任务；系统强制终止可能留下未完成的传输临时文件。
- 升级前退出应用并备份数据库。数据库备份不包含系统凭据库中的秘密，也不包含私钥文件；跨电脑迁移后可能需要重新填写凭据及私钥路径。

| 数据 | Windows | macOS |
| --- | --- | --- |
| SQLite 数据库 | `%APPDATA%/com.oneshell.app/oneshell.db` | `~/Library/Application Support/com.oneshell.app/oneshell.db` |
| 日志目录 | `%LOCALAPPDATA%/com.oneshell.app/logs/` | `~/Library/Logs/com.oneshell.app/` |

恢复数据库前先退出应用，将备份放回原位置，再重新启动。恢复的主机信任记录仍应与服务器真实指纹核对。

## 反馈与贡献

欢迎通过 [Issues](https://github.com/byone421/oneshell/issues) 报告问题或提出建议，也欢迎提交 Pull Request。反馈时请附上应用版本、操作系统和复现步骤，并移除密码、私钥及敏感服务器信息。
