# 阶段四验证记录

日期：2026-11-05。范围仅为 SFTP 文件管理，监控仍为占位。

## 实现范围

- Rust/TypeScript Domain 定义本地/远程文件、目录、传输、批次/顶层项/文件进度及网关/事件接口，Application 校验路径并编排扫描、冲突与调度，Infrastructure 实现本地文件系统、russh-sftp、SQLite、系统下载路径选择和 IPC，Presentation 实现可停靠双栏与分组队列。
- 使用锁定的 `russh-sftp 2.1.1`，与已有 russh 通过异步 Channel stream 对接，没有升级原有 SSH 库，也没有为 SFTP 新建 SSH 连接。
- 目录浏览、属性、隐藏文件、特殊文件类型、符号链接识别、新建目录、删除、重命名、上传下载、覆盖确认、取消、多任务与传输历史。
- 每个传输独立 Channel，3 个并发、最多 100 个排队/活动任务，64 KiB 分块，约 200 ms 进度推送，传输事件携带 transferId/sessionId/serverId。
- 浏览器关闭与传输生命周期独立，应用退出等待任务清理。未确认 Channel OPEN 由有界、可取消任务接管，迟到确认和已排入 oneshot 但未取走的 Channel 均由 guard 关闭。

## 执行结果

| 检查 | 结果 |
| --- | --- |
| `npm test` | 17 项通过，包含 7 项 SFTP 前端用例测试 |
| `npm run build` | 通过；保留 Vite 单 chunk 大于 500 kB 的提示 |
| `cargo fmt --check --manifest-path src-tauri/Cargo.toml` | 通过 |
| `cargo check --manifest-path src-tauri/Cargo.toml` | 通过；仅原有 AppError/app_name 未使用警告 |
| `cargo test --manifest-path src-tauri/Cargo.toml` | 30 项通过，1 项真实 Linux 终端测试按默认忽略 |
| `cargo test --manifest-path src-tauri/Cargo.toml upload` | 补齐事件标识后重跑 5 项上传回归通过 |
| Playwright + 本机 Chrome | 停靠/终端联动与混合上传两组回归通过，包含 1440×900、1440×1000、900×844 和 390×844，无页面运行错误 |

Windows 凭据库回归在受限沙箱内返回 CredentialUnavailable；使用用户会话权限重跑完整 Rust 套件后通过。未修改凭据库行为以绕开权限要求。

## 协议与文件验证

`src-tauri/src/infrastructure/sftp/tests.rs` 使用本机随机 TCP 端口的真实 russh SSH 协议和 russh-sftp 服务端，以及临时目录中的真实本地文件；服务端文件操作和 PTY echo 是测试夹具，不能代表 Linux Shell 或 OpenSSH 兼容性。

验证内容：

- 目录列表、目录优先、隐藏文件、属性、创建目录、导航、重命名、删除。
- 空文件、13 字节和 8 MiB 文件上传下载往返，校验字节完全一致，单请求不超过 64 KiB。
- 中文、空格、隐藏文件名及文件类型精确区分，拒绝父目录穿越和非法名称。
- 未确认覆盖不改变目标；成功覆盖、取消上传、取消下载和服务端写入失败时原文件保持预期内容。
- 上传覆盖提交前发送权限恢复请求；新上传暂存权限为 0600。
- 六个独立任务仅开放三个活动传输，取消排队任务不会创建 Channel，取消活动任务删除临时文件。
- SSH 传输中断后下载任务结束、原本地文件保持完整、临时文件被清理。
- SFTP 浏览与 PTY echo 同时使用一个 SSH Session，关闭文件浏览后 PTY 仍可收发，SSH 保持连接。
- Channel 已发送至 oneshot 后消费者取消，未领取 Channel 被关闭，后续 SFTP 仍可使用同一 SSH。
- SQLite 保存终态历史，重启将未结束任务标为失败，前端乱序快照不回退已结束状态。

## 浏览器验证

交互夹具：`/tests/sftp-ui.html`，当前入口渲染真实 App、SftpPanel 和 TerminalView，仅替换测试网关，不进入生产构建。

阶段四初次验证已检查右键菜单在视口内、确认弹窗居中、重命名、新建目录、双击导航、上级导航、删除确认、下载覆盖确认与取消传输。菜单和弹窗使用 Portal，避免容器改变 fixed 定位参照。实际应用浏览器预览另行检查 SFTP 未连接状态，无伪造连接或文件数据。以下为初次验证截图，最新停靠布局见下一节。

- [桌面布局截图](phase-4-desktop.png)
- [窄窗口截图](phase-4-mobile.png)
- [实际应用未连接预览](phase-4-preview.png)

## 当前终端联动与停靠补充验证

此前的终端联动调整未修改 Rust IPC 或数据库结构。移除独立会话选择器，文件面板的连接唯一来自当前终端；使用应用运行期间的 Session 目录记录及本地保存的停靠位置。切换连接销毁旧浏览器和远程操作弹窗，切换位置保留组件与浏览 Channel，队列独立运行。最新混合上传新增本地浏览和后台批次 IPC，上传覆盖确认独立于浏览器生命周期，见下一节。

可重复执行的浏览器回归为 `tests/sftp-workspace.browser.mjs`。先运行 `npm run dev`，在可解析 Playwright 且已安装 Chrome 的环境中执行：

```powershell
node tests/sftp-workspace.browser.mjs
```

可用 `ONESHELL_TEST_URL` 指定预览地址（默认 `http://127.0.0.1:1420`），用 `ONESHELL_SCREENSHOTS` 指定已存在的截图目录。Playwright 为验证环境依赖，未增加到应用依赖中。

已通过以下回归：

- 两台服务器、同服务器不同 SSH Session 各自恢复目录；同 Session 多终端不重开 SFTP；`Ctrl+Tab` 同样更新关联。
- 关闭面板后切换标签不重开；无活动终端、当前连接断开时不回退到其他连接；关闭活动标签后跟随新的活动终端。
- 切换时清除旧连接的确认弹窗；延迟返回的旧目录不覆盖当前列表；记忆目录失效时回到默认目录并保留提示。
- 右侧默认 480px，窄窗口最多占工作区 50%；下方占内容区 40%；位置在重新加载后恢复。小窗口检查时收起现有侧栏。
- 切换位置不增加 SFTP open 次数，保留当前路径；实际 xterm 尺寸监听发出新的 PTY 行列数，移到下方后列数增加、行数减少。
- 面板不覆盖标签栏，窄窗口无页面横向溢出；菜单位于视口内，确认弹窗居中；切换终端、关闭面板及切换位置均保留全局传输任务。

该次历史验证为前端 14 项、Rust 23 项通过，1 项真实 Linux 测试默认忽略；当前版本的执行结果见顶部表格。

浏览器测试使用模拟网关；传输断言验证前端不会取消队列任务，实际协议与文件传输由上述 Rust 回归覆盖。本轮未执行真实远端 SSH/SFTP 人工验收。

- [右侧布局](sftp-dock-right.png)
- [下方布局](sftp-dock-bottom.png)
- [390px 窄窗口布局](sftp-dock-narrow.png)

## 双栏混合上传与后台分组进度（当前版本）

移除分开的上传文件／文件夹入口，改为本地列表混选后统一上传。本地默认主目录，支持绝对路径、上级目录与 Windows 盘符；浏览状态独立于 SSH。远程仍跟随活动终端，队列位于双栏下方，各列表独立滚动。

新增 `local_list`、`upload_create/list/items/decide/cancel` IPC。Rust 根据路径判定类型，Application 管理扫描、目录准备、冲突等待和调度，完整清单保存在应用运行期间。文件事件快照携带 batch/root/item 标识及 revision，前端拒绝旧版本快照。批次固定原 SSH 与目标，组件关闭不影响任务；文件进度不依赖最近 200 条传输内存列表。未变更数据库结构，重启只沿用原有文件级历史和未完成任务失败处理。

Windows 桌面窗口设置 `dragDropEnabled: false`，按当前 Tauri 配置 schema 要求关闭其原生拖放接管，使 WebView2 可以处理双栏 HTML5 拖放。本次仅支持双栏内部拖放，未增加操作系统文件拖入。

Rust 回归（`src-tauri/src/infrastructure/sftp/upload_tests.rs` 与 Application 内单元测试）：

- 一次批次含 206 文件的嵌套文件夹、独立中文文件与缺失源项：检查真实目标字节、隐藏文件、空目录、独立失败、完整字节汇总和 100/100/6 三页明细。
- 关闭独立浏览 Channel 后同名文件仍待确认；验证跳过保留原文件、覆盖写入新内容、取消不改写已完成空目录。未确认文件不提交。
- 占满 100 个排队/活动槽位后，待处理批次仍存在且可取消；断线结束容量等待。原有并发测试确认仅 3 个活动传输，队列释放后可继续提交。
- 汇总按字节加权、零字节按完成数计算、空目录完成、扫描进度不确定、跳过/失败明确区分。取消批次跳过已完成顶层项，冲突预检不会恢复已取消子项。
- 原有临时文件提交、取消活动传输、文件失败和不覆盖未确认目标回归继续通过；事件回调检查 root/item 标识成对且对应有效 root。

浏览器回归（真实组件，模拟网关）：

- Ctrl/Command 多选与 Shift 连选逻辑；实际 Chrome 点击本地行后 Ctrl+A 全选，选择目录不导航，双击进入、上级返回，本地状态在终端切换后保留。
- 混合文件/文件夹统一按钮提交；同一选中集合拖到远程文件夹时目标为该子目录，拖到远程空白区域时为当前目录。
- 分组整体进度、205 个子文件的 100/100/5 分页、旧 revision 乱序快照不回退；关闭面板并切换到 B 后仍可处理 A 的冲突，决定保留原批次标识。
- 右侧/下方停靠、位置恢复、鼠标分隔线、方向键/Home、浏览 Channel 复用、PTY 尺寸联动和窄窗口无页面横向溢出继续通过。右侧最大占 80%，下方为 20%–75%。

在预览服务与可解析 Playwright/已安装 Chrome 的环境中执行：

```powershell
node tests/sftp-workspace.browser.mjs
node tests/mixed-upload.browser.mjs
```

两个脚本均支持上述 `ONESHELL_TEST_URL` 与 `ONESHELL_SCREENSHOTS`。本轮在验证运行时调用相同导出函数执行；没有为应用新增 Playwright 依赖。

- [双栏与文件夹分组进度截图](sftp-mixed-upload.png)

独立只读审查发现两项取消状态问题，修复并加入回归后复核未发现新的重要问题。批次不保证目录树原子提交：单个顶层项目准备失败会停止该项，其他顶层项继续，已创建目录保留。目录结构及普通文件内容为本次范围，目录权限、所有者和时间戳不承诺保留。递归下载未实现。

## 文件面板细节调整（2026-11-05）

- 本地新增复选框和“全选”；本地、远程条目均改为单击切换勾选，点击其他项保留已有选择，目录双击导航继续保留。
- 上传按钮及拖放提交前询问同名文件是否覆盖。“是”固定授权本批次覆盖普通文件；“否”保持原有队列确认；“取消”不提交。授权通过 Domain 请求传至 Rust 应用层，覆盖策略随后台批次保存。
- 下载改为将选中的多个普通文件保存到本地侧当前目录，提交前选择覆盖策略。“否”遇到同名文件时保留在全局队列，可逐项确认覆盖或跳过；其他文件继续提交。每项保留原 SSH Session 和本地完整目标路径，关闭面板或切换连接后仍能处理。
- 下载完成触发本地列表刷新，保留有效勾选；刷新不会覆盖正在进行的导航或应用过期目录响应。权限显示使用 `drwxr-xr-x` 格式，支持链接类型和 setuid/setgid/sticky 位。
- 文件列表与队列之间新增拖动分隔线，队列高度为面板的 15%–70%；上下键调整，Home 恢复 35%，切换终端及停靠位置保留当前高度。

验证结果：

- `npm test`：21 项通过，新增下载安全路径、符号权限、下载冲突状态和本地刷新竞态覆盖。
- `npm run build`、`cargo check --manifest-path src-tauri/Cargo.toml`、`cargo fmt --check --manifest-path src-tauri/Cargo.toml`：通过。保留既有构建体积及 Rust 未使用代码警告。
- `cargo test --manifest-path src-tauri/Cargo.toml sftp`：15 项通过；`cargo test --manifest-path src-tauri/Cargo.toml application::use_cases::upload`：2 项通过。包含批次整体授权覆盖，以及不支持 OpenSSH 原子覆盖扩展时仍可上传新文件、拒绝实际覆盖并保留原文件的回归。
- 三组 Chrome 交互回归通过：`tests/sftp-details.browser.mjs`、`tests/mixed-upload.browser.mjs`、`tests/sftp-workspace.browser.mjs`。覆盖反复勾选、全选、上传/下载的“是/否/取消”、多个下载、原连接与路径固定、队列确认、拖动与键盘调整，以及原有停靠与窄窗口行为。

独立审查指出并修复了“全批次授权导致无原子覆盖扩展服务器的新文件上传失败”和“下载刷新覆盖本地导航”两项问题，均已补充回归。本次继续使用本机 SSH/SFTP 协议夹具与模拟网关，未执行真实远程服务器或桌面端完整验收。递归目录下载仍未实现。

## 覆盖边界

- 本次没有对真实 OpenSSH/SFTP 服务器执行验收，也没有进行 Tauri 桌面本地浏览/下载路径选择的人工端到端验证。浏览器使用模拟网关，Rust 协议测试使用真实临时文件系统与本机 SSH 测试服务，不能替代真实桌面与远端验收。
- 8 MiB 用例验证多块传输及固定缓冲；未实测多 GiB 文件、物理磁盘写满或跨平台安装包。
- 本地 IO 和 SFTP 错误均返回明确失败；磁盘不足由标准 IO/SFTP 错误路径处理，未通过耗尽真实磁盘来测试。
- 上传原子覆盖需要 OpenSSH posix-rename 扩展；无覆盖下载提交需要本地文件系统支持硬链接。普通 chmod 权限位保留，ACL、所有者等扩展元数据不承诺保留。
- 完全失去远端连接时无法保证立即删除远程临时文件，会在错误及历史中展示临时路径；目标文件在提交前保持原内容。强制终止进程可能遗留暂存文件，未实现断点续传或自动恢复传输。

代码独立审查发现的 Channel 交接取消、覆盖权限、过期 UI 响应、重启队列状态及动画定位问题已修正，并为关键 Channel 交接竞态补充回归测试。
