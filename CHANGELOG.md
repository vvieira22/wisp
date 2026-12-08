# Changelog

All notable changes to the Wisp project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.0] - 2026-12-08

### Added
- **Multi-Workspace Context**:
  - Select multiple project folders (primary workspace + up to 4 extra roots, max 5 total) to share one unified agent context across repositories.
  - Workspace bar displays each folder as a chip with quick add (`+`), remove (`×`), and promote-to-primary controls, persisting extra roots per configuration.
  - Passes extra workspace roots natively to all supported engines: Cursor (`local.dirs`), Antigravity (`--add-dir`), and OpenCode (`references` via `OPENCODE_CONFIG_CONTENT`).
- **Markdown Tables**:
  - Render GitHub-flavored Markdown tables in chat replies with column alignment, inline formatting, escaped pipes, and horizontal scroll containers.

### Changed
- **Updated Dependencies & Tested Stack**:
  - Upgraded `@cursor/sdk` (`1.2.0` → `1.5.4`), `electron` (`44.3.0` → `45.6.1`), `@rive-app/canvas` (`2.42.1` → `2.57.1`), and `electron-builder` (`26.15.3` → `26.18.0`).
  - Updated tested CLI baselines in `compat.json` for Antigravity CLI (`agy` `1.2.7` → `1.5.23`) and OpenCode CLI (`opencode` `1.18.31` → `1.19.6`).
  - Removed obsolete `@connectrpc/connect-node` / `undici` override.

### Fixed
- **OpenCode Interactive Permissions & Event Stream**:
  - Switched OpenCode runs to `opencode serve` with `/event` SSE streaming and `/permission/:id/reply`, ensuring in-chat permission prompts fire instead of being auto-rejected and tool updates render reliably.
- **macOS Workspace Symlink Resolution**:
  - Resolved symlinks in `normCwd` so `sameCwd` and `extraDirs` treat symlink aliases (like `/var` → `/private/var` on macOS) and real paths as the same directory.

## [1.2.0] - 2026-10-29

### Added
- **Wisp Mobile (LAN / PWA)**:
  - Control the desktop Wisp from a phone on the same network, with no app to install: scan the QR code to pair.
  - Runs as a full-screen PWA with touch-friendly controls, a remote folder picker, and file attachments from the phone.
  - Turns keep running on the PC if the phone disconnects, and the desktop pet can be hidden in tray-only mode while driving it from the phone.

## [1.1.1] - 2026-10-17

### Fixed
- **Selected model stays put**:
  - Picking a model, especially on Antigravity, no longer flips to another one when the connection probe finishes or when that id is missing from the built-in catalog.
  - The choice stays until you pick a different model.
- **Release tags come from main**:
  - Version tags are created on the `main` commit. They no longer land on `develop` just because that branch is the GitHub default.

### Added
- **Running model beside Stop**:
  - While a response is in progress, the model that turn is using is shown next to the stop control.

## [1.1.0] - 2026-09-27

### Added
- **Workspace-Scoped Conversations**:
  - Chat history is now organized cleanly per workspace folder (`cwd`). Switching projects seamlessly brings up the relevant conversation threads and preserves your position without cross-project clutter.
  - History is safely capped at 40 conversations per workspace, preventing active projects from ever trimming or interfering with history from other repositories.
  - Individual conversations can now be deleted directly from the chat dropdown, featuring an intuitive inline confirmation prompt (`Yes`/`No`) to avoid accidental deletions.
- **Multi-Tasking & Live Process Counter**:
  - The desktop pet mascot now features a live badge counter displaying how many background tasks are running simultaneously across your chats.
  - The mascot stays actively thinking until the very last background run finishes, transitioning to the alert/notification state once all parallel tasks are complete.
  - The chat window header displays an active process badge next to the session selector, and in-progress chats feature gentle animated indicators inside the picker menu.
- **Natural Message Queuing**:
  - If you send a message while the agent is already working, it now flows directly into an execution queue rather than popping interrupting dialogs or blocking input.
  - The stop-response control has been moved directly into the active assistant turn bubble for quick and frictionless cancellation.
- **Automated Verification Suites**:
  - Added runnable self-checks for FIFO message queuing (`queue.check.js`) and multi-workspace chat lifecycle management (`chats.check.js`).

## [1.0.0] - 2026-09-19

### Added
- **Desktop Companion Mascot**:
  - Transparent, draggable desktop pet floating cleanly above applications.
  - Expressive state animations (Idle, Thinking, Tools/Reading, Talking, Alert, Error) rendered with Rive runtime and SVG canvas.
  - Snap-to-pet docked chat window with multi-monitor positioning and quick toggle (`Escape` or click outside to dismiss).
- **Multi-Engine AI Coding Support**:
  - **Cursor Engine**: Native integration via `@cursor/sdk` with real-time file inspection, editing, and tool calling within the active workspace.
  - **Antigravity Engine**: Hybrid execution supporting both the local Google Antigravity CLI (`agy`) and direct Gemini API key via Google AI Studio, with adjustable reasoning effort.
  - **OpenCode Engine**: Multi-provider CLI subprocess supporting DeepSeek (V3/R1), GLM / Zhipu AI, and Kimi / Moonshot AI with interactive in-chat permission checks for file edits and terminal commands.
- **Security & Key Management**:
  - Encrypted credential storage at rest leveraging OS-native vaults (Windows DPAPI, macOS Keychain, Linux Secret Service).
  - Robust authenticated `AES-256-GCM` fallback when system keyring is not available.
  - In-memory-only key decryption during API invocations.
- **Local History & Workspaces**:
  - 100% local persistence in `%APPDATA%\wisp` (or OS equivalent) with per-engine chat histories.
  - Workspace confinement ensuring agent operations never exceed the designated project folder.
- **Skills System**:
  - Automatic indexing of `SKILL.md` prompt templates from project and system directories (`.cursor`, `.agents`, `.claude`), accessible via `/` in chat.
- **Diagnostics & Compatibility**:
  - Runtime compatibility tracking against known working provider and CLI versions (`compat.json`).
  - Self-check suite (`npm run check`) validating integrity across modules.
- **Automated CI/CD & Native Installers**:
  - GitHub Actions workflow triggering on merge to `main` branch.
  - Windows standalone installer (`.exe` via NSIS) and portable executable, macOS `.dmg`, and Linux `.AppImage`.
  - Automatic release notes generation with provider diff analysis and GitHub Releases publication.
