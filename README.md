<p align="center">
  <img src="assets/branding/dsh-banner.png" alt="shzgczyjsxy-tool" width="100%">
</p>

<div align="center">

  # shzgczyjsxy-tool

  **A DSH Web interface plugin customized for Shihezi Engineering Vocational and Technical College**

  [简体中文](README.zh-CN.md) · [Apache-2.0](LICENSE)

  [![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
  [![Node.js 22 or later](https://img.shields.io/badge/Node.js-22%20or%20later-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)

</div>

> **Upstream attribution**
>
> This plugin is a derivative work of [MichengAI/dsh-codex-ui](https://github.com/MichengAI/dsh-codex-ui) (market name "Codex UI", npm package `@michengai/dsh-codex-ui`), distributed under the **Apache License 2.0**. All original copyright, license, and design credit belong to the upstream authors. The original [`LICENSE`](LICENSE) is kept unchanged, and the changes made here are listed under "Derivative work" below. Many thanks to MichengAI for the original project.
>
> `shzgczyjsxy-tool` is a college/community customization and is not affiliated with DeepSeek AI.

> **Development stage**
>
> This repository is currently in development and is used only for source hosting and backups; **nothing is published to npm**.
> `package.json` is marked `private: true`, and both `publish.yml` and `release-suite-installer.yml` are disabled
> (no tag-triggered release, and manual runs exit immediately). Before a real release, make sure the package scope
> belongs to you, then restore the triggers and steps of those workflows.

## What this is

`shzgczyjsxy-tool` — market display name 「小石工」 in Chinese — is a DSH Web (DeepSeek Harness Web) interface plugin customized for **Shihezi Engineering Vocational and Technical College**. It reproduces the complete Codex UI feature set and additionally replaces the sidebar and new-conversation branding with the college emblem, along with a college-flavored welcome headline.

## Derivative work (four customizations)

Compared with upstream Codex UI, the differences are confined to the brand/visual layer and the new-conversation content; the features are otherwise unchanged:

1. **Sidebar brand area**: the upstream `BrandWordmark` is replaced by an `<img>` of the college emblem plus the text 「小石工」. The collapsed compact rail also shows the emblem (icon only, no text).
2. **New-conversation brand mark**: the `conversation.hero.brand.mark` slot renders the college emblem, staying sharp at both 34px (host default) and 46px (the size enforced by the Codex UI new-conversation style).
3. **New-conversation copy**: host strings 「探索未至之境」 → 「今日已打卡上班」 and 「预览版」 → 「小石工」. Those locale keys are owned by the host's `ui-conversation` plugin and cannot be re-registered (that throws), so the replacement is done with an idempotent DOM repaint that is restored when the plugin is disabled or unloaded.
4. **New-conversation navigation**: the four 「explore / build / review / fix」 suggestion cards are replaced by the college navigation site (`nav.nobody.icu`) — 6 categories, 60 entries, laid out grouped by category by default, with category tabs, search, and an inner scroll area so the composer never gets pushed off-screen. Each entry prefers its public URL; entries that also have a campus-only address (教务系统, 头歌 …) get an extra 「内」 button. The data comes from a build-time snapshot bundled with the plugin (icons inlined as data URLs, so the first paint makes no external requests); the 「refresh」 button re-scrapes through the Host and caches to `~/.dsh/`. The 「今日已打卡上班」 headline and the composer stay exactly as the host renders them.

Nothing outside the brand layer and the new-conversation content was intentionally changed.

## Features (from Codex UI)

- **Workspace and conversation tree**: expand or collapse projects, drag to reorder, pin frequently used projects, and see unread markers and running indicators.
- **Global search**: find conversations, Settings pages, and quick actions such as New task from the header search panel.
- **Conversation menu**: rename, pin, mark unread, archive, fork, copy link, delete, and open the project folder from context actions.
- **Turn navigation**: turn markers beside the current conversation jump straight to the matching user prompt.
- **Input history**: press Up/Down in an empty composer to recall text previously submitted in the current workspace (up to 200 entries per workspace).
- **Settings sections**: a dedicated settings page with section navigation, including the connectors directory and onboarding settings.
- **About page and companion plugins**: check the install state of each companion (experts, skills, archive, IM, scheduled tasks, BTW, Simplify, PUA, code review, pet, marketplace) and install or update them individually.
- **Look and theme**: Codex-style sidebar and conversation container visuals with light and dark themes, while keeping the host's native messages, tool calls, composer, permissions, and model selection.

## Host compatibility

This plugin targets DSH `>=0.2.1-rc.2` (including `0.2.1-rc.2`, `0.2.1-rc.3`, and later). Development dependencies are pinned to `0.2.1-rc.2`. Compatibility declarations do not imply that every supported host received a fresh live test in this release.

**Do not enable this plugin and `ds-bot` together.** Both redesign the sidebar and conversation interface, so their slot ownership and layout styles overlap. Disable or uninstall one before using the other.

## Prerequisites

- A working DeepSeek Harness Web installation with `dsh` available in PowerShell.
- Node.js must satisfy `^22.19.0 || >=24.0.0`. Building from source also requires pnpm.
- Examples below use the `web` profile; replace it with the target profile.

## Installation

### Install from a local directory (currently recommended)

While the package is not yet on the public npm registry, install the repository directory itself:

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool
pnpm build
dsh plugin --profile web add .
dsh --profile web --dump-config
```

### Install from npm

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
dsh plugin --profile web add shzgczyjsxy-tool@latest
dsh --profile web --dump-config
```

### Ask an agent to install it

Send the prompt below to any agent that can run terminal commands on your computer:

```text
Install the DSH plugin shzgczyjsxy-tool into my local web profile from the local directory: run dsh plugin --profile web add C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool, then run dsh --profile web --dump-config, confirm the configuration includes shzgczyjsxy-tool, and explain how to reload DSH and start using the plugin.
```

**Restart DSH Web and hard-refresh the browser** (usually `Ctrl+Shift+R`). Once the new sidebar with the college emblem appears, you are ready to use it. Disabling or uninstalling restores the official sidebar.

## Usage

Open DSH Web. The left navigation is rendered by this plugin.

| Goal | Action |
| --- | --- |
| Start a conversation | Select **New task**, or use a workspace **+** / **New conversation** action. |
| Find a conversation or setting | Use the header search field and choose a session, Settings page, or quick action. |
| Collapse the sidebar | Use the header panel button. The expand control stays on the collapsed rail. |
| Pin a workspace | Drag it into **Pinned**, or use **Pin project** in the project menu. |
| Manage a conversation | Open the conversation menu to rename, pin, mark unread, archive, fork, copy, or delete. |
| Reuse input | Press Up/Down in an empty composer to recall text submitted in the current workspace. |
| Jump between turns | Use the turn marks on the left of the current conversation. |
| Inspect connectors | Open **Settings → Connectors**. Addresses, commands, and credentials are never shown. |
| Check companion plugins | Open **Settings → About** to install or update individual companion plugins. |

## FAQ

### Do pinned projects and unread markers persist?

Pinned projects are saved in your DSH configuration and survive restarts. Unread markers are stored only in the current browser and do not sync across browsers.

### Why is my earlier input missing?

Input history is stored in the current browser (localStorage), separately for each workspace, with up to 200 entries per workspace. It records new input while the feature is active and does not import existing conversations. When browser storage is unavailable, history is kept temporarily in memory.

### Does removing a project delete local files?

Removing a workspace registration does not delete its folder or conversation records. Permanent deletion of archived conversations is provided by the companion Archive Manager plugin.

### What if nothing changes after installation?

Check that the installation profile matches the one running DSH Web, then restart DSH Web and hard-refresh the browser. Run `dsh --profile web --dump-config` and confirm that `shzgczyjsxy-tool` is mounted.

### Why does the marketplace show 「小石工」 instead of the package name?

The market display name comes from `meta.title` in `locale/zh.json` and `locale/en.json`. The Chinese name is 「小石工」; the English name matches the package name, `shzgczyjsxy-tool`.

## Development

Key source entry points:

- [src\index.ts](src/index.ts): host entry plus the non-sensitive connectors directory, dependency management, and preferences endpoints.
- [src\client\index.ts](src/client/index.ts): client entry for sidebar, workspace tree, turn navigation, and Settings sections.
- [src\client\CodexSidebar.tsx](src/client/CodexSidebar.tsx): sidebar shell, search panel, and visuals (including the 「小石工」 brand area).
- [src\client\branding\](src/client/branding): emblem data URL and brand copy constants (`BRAND_LOGO_URL`, `BRAND_NAME`, `HERO_HEADLINE`, `HERO_BADGE`).
- [src\client\CodexWorkspaceBrowser.tsx](src/client/CodexWorkspaceBrowser.tsx): workspace and conversation interactions.
- [cordis.patch.yml](cordis.patch.yml): Loader rows; `name` must equal the package name `shzgczyjsxy-tool`.
- [tsdown.config.ts](tsdown.config.ts): build config; `packageId` must equal the package name so `lib/client.js` emits the matching `__ModuleLoader__.load({ id })`.

Common commands:

```powershell
pnpm typecheck   # tsc --noEmit
pnpm build       # typecheck + tsdown, writes lib/
pnpm test        # typecheck + vitest + build + assertion scripts
```

Rebuild with `pnpm build` after changing source; never copy `lib` by hand. New features should reuse existing DSH slots and public services, not private host DOM, and must not write conversation records.

## License and attribution

This project keeps the upstream **Apache License 2.0**; the full text is in [LICENSE](LICENSE).

- Upstream: [MichengAI/dsh-codex-ui](https://github.com/MichengAI/dsh-codex-ui) (Apache-2.0)
- This project: [zdreamcn/dsh-shzgc-tool](https://github.com/zdreamcn/dsh-shzgc-tool) — `shzgczyjsxy-tool` (小石工), customized for Shihezi Engineering Vocational and Technical College

Under Apache-2.0 section 4, redistributions of this plugin must keep the upstream copyright and license notices. The `LICENSE` file itself was not modified.
