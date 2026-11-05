# OneShell 开发约束

## 定位

OneShell 是跨平台 SSH 远程服务器管理桌面应用。第一版优先保证结构清晰、可运行和可验证。

## 架构

前端与 Rust 后端都遵循 Presentation、Application、Domain、Infrastructure 四层架构。依赖方向指向内层：Domain 不依赖 React、Tauri 或具体基础设施；Application 编排用例；Presentation 只处理 UI 与交互；Infrastructure 提供 IPC、数据库、SSH、SFTP 和系统能力。

Rust `interfaces/commands` 只负责 IPC 参数接收和调用应用层，禁止堆积业务逻辑。页面不能直接调用 `invoke`，必须通过 `src/infrastructure/api`。

## 代码规范

- TypeScript 开启 strict，避免 `any`。
- 组件保持单一职责，优先复用现有类型和服务。
- 所有占位功能必须明确标记，不生成虚假的连接或监控数据。
- 修改后运行 `npm run build` 和 `cargo check --manifest-path src-tauri/Cargo.toml`。
- 新增 SSH、SFTP、SQLite 或凭据功能时，先补充 Domain 接口，再由 Infrastructure 实现。
