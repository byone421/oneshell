# OneShell

**A simple desktop workspace for SSH and remote server management.**

[中文](README.md) | English

OneShell brings server management, SSH terminals, SFTP transfers, and server monitoring into one workspace. Built with Tauri 2, Rust, React, and TypeScript, **v0.5.0** includes Chinese / English interfaces, multiple workspace themes, and terminal color palettes.

![OneShell English home screen](docs/home_en.png)

## Features

- **Server management**: add, edit, search, and favorite servers; customize group names, colors, and order; reconnect from connection history.
- **SSH connections**: password, private key, and encrypted private key authentication; explicit SHA256 host fingerprint confirmation on first connection; changed host keys block connections.
- **Tabbed terminals**: real remote shells powered by xterm.js, with independent terminals, Unicode input and output, search, clearing, reconnection, terminal resizing, and multi-terminal layouts.
- **SFTP file management**: browse local and remote directories, upload and download files and folders, create files and directories, rename, delete, change permissions, and edit text with the built-in or an external editor.
- **Transfer queue**: track progress and speed, cancel tasks, and resolve file conflicts while continuing to work in the terminal.
- **Flexible file workspace**: dock SFTP on the right, at the bottom, or in a separate window, with resizable panes and directory tabs.
- **Server monitoring**: collect CPU, memory, disk, network, and system load metrics from remote Linux servers over an existing SSH connection, with trend charts and no remote agent. The monitoring panel can open in a separate window.
- **systemd service management**: view and search remote Linux service status, then confirm before starting, stopping, or restarting services. Actions use the current SSH user permissions, and the panel can open in a separate window.
- **Quick commands**: save frequently used terminal commands by group, limit them to selected servers, and insert them from the terminal command bar. Commands can prompt for a path when used, and can be added, edited, or deleted in the quick commands window.
- **Local storage**: SQLite stores server configuration, trusted host keys, and history; passwords and key passphrases stay in the operating system credential store.

## Download and run

Check [GitHub Releases](https://github.com/byone421/oneshell/releases) for the files actually available for each release.

| Platform | Requirements | Build format |
| --- | --- | --- |
| Windows x64 | Windows 10 / 11, Microsoft Edge WebView2 Runtime | Standalone `OneShell.exe` or an NSIS installer |
| Windows ARM64 | Windows on ARM, Microsoft Edge WebView2 Runtime | ARM64 NSIS installer |
| macOS Apple Silicon | macOS 12.3 or later | Native arm64 DMG configuration |
| macOS Intel | macOS 12.3 or later | Native x64 DMG configuration |

On Windows, double-click `OneShell.exe` to run without installing OneShell. WebView2 Runtime is required. Application data is still stored in your user profile, so this is not a portable mode that keeps data beside the executable. The NSIS installer can download and install WebView2 when needed.

Native macOS builds and GitHub Actions are configured; installation and runtime compatibility still require verification on a Mac. The current CI uses ad-hoc signing, with no Apple Developer ID signing or notarization configured.

## Getting started

1. Open the app and choose **Add server**. Enter the address, port, username, and authentication details. Private key authentication requires an absolute local key path.
2. Verify the server's SHA256 fingerprint through a trusted channel before confirming the first connection.
3. Open **Files**, **Monitor**, or **Services** from the terminal workspace. Monitoring and service panels can open in separate windows. Use the plus button to create more terminals.
4. Change the interface language, workspace theme, terminal palette, and default SFTP position in **Settings**, where you can also manage quick commands. Select **Quick commands** from the terminal command bar to insert a command.

Monitoring currently supports **remote Linux servers only**, regardless of the operating system running OneShell.

## Local development

Install Node.js 22+, Rust stable, and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. Windows requires the Visual Studio Build Tools **Desktop development with C++** workload; macOS requires Xcode Command Line Tools.

```bash
git clone https://github.com/byone421/oneshell.git
cd oneshell
npm ci
npm run tauri dev
```

To preview the frontend only:

```bash
npm run dev
```

The browser preview shows labeled sample configurations. SSH connections and OS credential storage require the desktop app.

### Build

Run each command on its corresponding operating system:

```bash
# Windows x64: NSIS installer
npm run package:windows

# Windows ARM64: NSIS installer
npm run package:windows:arm64

# macOS: Apple Silicon
rustup target add aarch64-apple-darwin
npm run package:mac:arm64

# macOS: Intel
rustup target add x86_64-apple-darwin
npm run package:mac:x64
```

Windows ARM64 builds require the Visual Studio ARM64 C++ toolchain. GitHub Actions uses the `amd64_arm64` MSVC cross-compilation configuration on an x64 runner.

| Output | Default path |
| --- | --- |
| Windows executable | `src-tauri/target/x86_64-pc-windows-msvc/release/OneShell.exe` |
| Windows installer | `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/` |
| Windows ARM64 installer | `src-tauri/target/aarch64-pc-windows-msvc/release/bundle/nsis/` |
| Apple Silicon DMG | `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/` |
| Intel DMG | `src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/` |

The [GitHub Actions workflow](.github/workflows/package.yml) tests and packages on Windows, Apple Silicon Mac, and Intel Mac runners. It supports manual runs and `v*` tags. Successful runs provide packages and SHA-256 checksums in Actions artifacts; the workflow does not publish GitHub Releases automatically.

### Checks and tests

```bash
npm test
npm run build
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Native credential tests require an accessible Windows Credential Manager or macOS Keychain. Restricted sandboxes may deny access. Default SSH / SFTP protocol tests use local test servers and do not replace real remote environment testing. Real-server tests require an explicitly selected target and are ignored by default.

## Project structure

```text
src/
  presentation/       # Pages, components, interaction, and state
  application/        # Use cases and workflow orchestration
  domain/             # Business entities, rules, and interfaces
  infrastructure/     # Tauri IPC adapters
src-tauri/src/
  interfaces/         # Tauri commands
  application/        # Rust application use cases
  domain/             # Core models and interfaces
  infrastructure/     # SSH, SFTP, SQLite, credentials, and system integration
docs/                 # Chinese and English home screenshots
```

Both frontend and backend use four layers, with dependencies pointing toward the Domain. The stack includes Tauri 2, Rust, React 19, TypeScript strict, Vite, Zustand, xterm.js, Recharts, russh, russh-sftp, SQLx, and keyring.

## Data and security

- Passwords and key passphrases are stored only in Windows Credential Manager / macOS Keychain. SQLite stores references. You retain control of your private key files.
- First connections require explicit host fingerprint approval. Unknown or changed host keys are never silently trusted.
- Deleting or overwriting files requires confirmation. Normal application exit cleans up sessions and tasks; forced termination may leave incomplete transfer files.
- Exit the app and back up its database before upgrading. Database backups do not include credential store secrets or private key files. Moving to another computer may require re-entering credentials and updating key paths.

| Data | Windows | macOS |
| --- | --- | --- |
| SQLite database | `%APPDATA%/com.oneshell.app/oneshell.db` | `~/Library/Application Support/com.oneshell.app/oneshell.db` |
| Logs directory | `%LOCALAPPDATA%/com.oneshell.app/logs/` | `~/Library/Logs/com.oneshell.app/` |

To restore a database, exit the app, replace the database at its original location, and restart. Verify restored host trust records against the server's actual fingerprint.

## Feedback and contributions

Report bugs or suggest improvements through [Issues](https://github.com/byone421/oneshell/issues), or submit a Pull Request. Include the app version, operating system, and reproduction steps. Remove passwords, private keys, and sensitive server information from reports.
