<p align="center">
  <img src="assets/branding/dsh-banner.png" alt="小石工 · shzgczyjsxy-tool" width="100%">
</p>

<div align="center">

  # 小石工 · shzgczyjsxy-tool

  **石河子工程职业技术学院定制的 DSH Web 界面插件**

  [English](README.md) · [Apache-2.0](LICENSE)

  [![License: Apache-2.0](https://img.shields.io/badge/许可证-Apache--2.0-blue.svg)](LICENSE)
  [![Node.js 22 or later](https://img.shields.io/badge/Node.js-22%20or%20later-339933.svg?logo=node.js&logoColor=white)](https://nodejs.org/)

</div>

> **开源来源与署名**
>
> 本插件基于 [MichengAI/dsh-codex-ui](https://github.com/MichengAI/dsh-codex-ui)（插件市场名称「Codex UI」，npm 包名 `@michengai/dsh-codex-ui`）二次开发，遵循 **Apache License 2.0** 发布。原项目的版权、许可证与设计成果归原作者所有；本项目保留 `LICENSE` 原文（Apache-2.0）不做修改，并在下方「二次开发说明」中列明改动范围。感谢原作者 MichengAI 的出色工作。
>
> `shzgczyjsxy-tool` 是社区/院校定制版本，与 DeepSeek AI 官方无隶属关系。

> **开发阶段说明**
>
> 本仓库当前处于**开发阶段**，仅用于代码托管与版本备份，**不向 npm 发布任何包**。
> `package.json` 已标记 `private: true`，`.github/workflows/publish.yml` 与
> `release-suite-installer.yml` 均已停用（不再由打 tag 自动触发，手动触发也会强制拦截退出）。
> 需要正式发布时，先确认包名 scope 归属于自己，再恢复这两个工作流的触发与步骤。

## 这是什么

`shzgczyjsxy-tool`（插件市场中文名「小石工」）是**石河子工程职业技术学院**定制的 DSH Web（DeepSeek Harness Web）界面插件。它在完整复刻 Codex UI 全部功能的基础上，把侧边栏与会话首页的品牌标识替换为学院校徽，并把首页欢迎语改为学院风格文案。

## 二次开发说明（四处定制）

相对上游 Codex UI，本项目的差异集中在品牌视觉层与首页内容，功能实现基本保持原样：

1. **侧边栏品牌区**：顶部品牌位由原 `BrandWordmark` 替换为学院校徽 `<img>` + 文字「小石工」；侧栏折叠后的窄轨（compact rail）同样显示校徽图标（无文字）。
2. **会话首页品牌 mark**：占用 `conversation.hero.brand.mark` 槽位渲染学院校徽，在 34px（原生默认）与 46px（Codex UI 新建会话样式强制尺寸）两种尺寸下均清晰。
3. **会话首页文案**：宿主文案「探索未至之境」→「今日已打卡上班」，「预览版」→「小石工」。这两条 locale key 由宿主的 `ui-conversation` 插件拥有，不能重复注册（会抛错），因此采用 DOM 幂等重绘实现，插件卸载或停用后自动恢复原文。
4. **会话首页导航**：原 4 张「探索 / 构建 / 审查 / 修复」任务建议卡整块换成学院导航站（`nav.nobody.icu`）的入口——6 个分类共 60 条，默认按分类分组平铺，顶部可按分类筛选、可搜索，内容区自己滚动（不会把输入框顶到屏幕外）。每条默认走公网地址，教务系统、头歌等带校内网入口的条目旁边多一个「内」按钮。数据来自构建期抓取的内置快照（图标以 data URL 内联，首屏不发任何外部请求），也可以点「刷新」由 Host 现场重抓一次并存到 `~/.dsh/`。「今日已打卡上班」标题与输入框保持宿主原样。

除上述品牌层与首页内容的改动外，其余功能与上游保持一致。

## 功能（复刻 Codex UI）

- **工作区会话树**：展开/折叠项目文件夹，拖拽排序，置顶常用项目，展示未读标记与运行状态指示。
- **全局搜索**：通过顶栏搜索面板快速定位会话、设置页面与「新建任务」等快捷操作。
- **会话菜单**：重命名、置顶、标记未读、归档、派生（fork）、复制链接、删除，以及打开项目目录等右键操作。
- **轮次导航**：在当前会话左侧显示轮次刻度，点击可直接跳到对应的用户提问。
- **输入历史**：输入框为空时按上/下方向键，召回当前工作区中此前提交的文本（每个工作区最多 200 条）。
- **设置分区**：独立的设置页与分区导航，包含连接器目录、引导设置等页面。
- **关于页与配套插件管理**：在「设置 → 关于」查看各配套插件（专家、技能、归档、IM、定时任务、BTW、Simplify、PUA、代码审查、宠物、应用市场）的安装状态，并单独安装或更新。
- **视觉与主题**：Codex 风格侧栏与会话容器视觉，支持浅色与深色主题；保留宿主原生的消息、工具调用、输入框、权限与模型选择。

## 宿主兼容性

本插件面向 DSH `>=0.2.1-rc.2`（含 `0.2.1-rc.2`、`0.2.1-rc.3` 及之后版本）。开发依赖钉在 `0.2.1-rc.2`。兼容范围声明不代表每个宿主版本都完成了实机测试。

**不要同时启用本插件与 `ds-bot`。** 两者都重绘侧栏与会话界面，插槽归属和布局样式高度重叠。使用其中一个前请先停用或卸载另一个。

## 前置条件

- 已可正常运行 DeepSeek Harness Web，且可在 PowerShell 中使用 `dsh`。
- 运行环境需满足 Node.js `^22.19.0 || >=24.0.0`；从源码构建还需 pnpm。
- 下文示例使用 `web` profile，请替换为实际目标 profile。

## 依赖安装说明（重要）

本仓库的 `pnpm-workspace.yaml` 只包含 `packages/*`，在插件目录内直接 `pnpm add` 会报
`ERR_PNPM_UNEXPECTED_STORE`。若 `node_modules` 里缺少依赖（尤其是 `flatpickr`），用以下方式手动补齐：

```powershell
# 以 flatpickr 为例（registry 用 npmmirror，可换成官方源）
$py = 'C:\Users\55185\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe'
& $py -c @"
import urllib.request, tarfile, io, os
url = 'https://registry.npmmirror.com/flatpickr/-/flatpickr-4.6.13.tgz'
data = urllib.request.urlopen(url, timeout=60).read()
tf = tarfile.open(fileobj=io.BytesIO(data))
os.makedirs('node_modules/flatpickr', exist_ok=True)
tf.extractall('node_modules/flatpickr')
"@
# 解压后若在 node_modules\flatpickr\package 下，移出来：
# Move-Item node_modules\flatpickr\package node_modules\_fp_tmp -Force
# Remove-Item node_modules\flatpickr -Recurse -Force
# Move-Item node_modules\_fp_tmp node_modules\flatpickr -Force
```

依赖版本以 `package.json` 的 `dependencies` 为准；安装后跑一次 `pnpm build` 确认能内联进产物。

## 安装

### 从本地目录安装（当前推荐）

本插件尚未发布到公共 npm 源时，直接把仓库目录作为插件源安装：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool
pnpm build
dsh plugin --profile web add .
dsh --profile web --dump-config
```

### 从 npm 安装

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
dsh plugin --profile web add shzgczyjsxy-tool@latest
dsh --profile web --dump-config
```

### 让 Agent 帮忙安装

把下面这段话发给能够在你的电脑上执行终端命令的 Agent：

```text
请把 DSH 插件 shzgczyjsxy-tool 以本地目录方式安装到本机 web profile：执行 dsh plugin --profile web add C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool，然后执行 dsh --profile web --dump-config 确认配置中包含 shzgczyjsxy-tool，并告诉我如何重载 DSH 与开始使用。
```

安装后**重启 DSH Web 并硬刷新浏览器**（通常为 `Ctrl+Shift+R`），看到带校徽的新侧栏即安装成功。禁用或卸载后官方侧栏会自动恢复。

## 使用

打开 DSH Web 后，左侧导航即由本插件渲染。

| 目标 | 操作 |
| --- | --- |
| 新建会话 | 点击「新建任务」，或使用工作区中的「+」/「新建会话」。 |
| 查找会话或设置 | 使用顶栏搜索，选择会话、设置页或快捷操作。 |
| 折叠侧栏 | 使用顶栏面板按钮；折叠后展开入口保留在窄轨顶部。 |
| 置顶项目 | 拖入「置顶」区域，或在项目菜单中选择「置顶项目」。 |
| 管理会话 | 打开会话菜单：重命名、置顶、未读、归档、派生、复制或删除。 |
| 复用输入 | 输入框为空时按上/下方向键召回当前工作区的历史输入。 |
| 跳转轮次 | 使用当前会话左侧的轮次刻度跳到对应提问。 |
| 查看连接器 | 打开「设置 → 连接器」；不会展示地址、命令或凭证。 |
| 管理配套插件 | 打开「设置 → 关于」，单独安装或更新配套插件。 |

## 常见问题

### 置顶和未读状态会保留吗？

置顶项目保存在 DSH 配置中，重启后保留。未读标记只保存在当前浏览器，不跨浏览器同步。

### 为什么看不到以前的输入历史？

输入历史按工作区分别保存在当前浏览器（localStorage），每个工作区最多 200 条，只记录功能启用后的新输入，不补录已有会话；浏览器存储不可用时仅在内存中临时保留。

### 移除项目会删除本地文件吗？

不会。移除工作区注册不影响文件夹与会话记录；归档会话的永久删除由配套的 Archive Manager 插件提供。

### 安装后界面没有变化怎么办？

先确认安装的 profile 与正在运行的 DSH Web 是同一个，再重启 DSH Web 并硬刷新浏览器。`dsh --profile web --dump-config` 中应能看到挂载的 `shzgczyjsxy-tool`。

### 为什么插件市场里的名字是「小石工」而不是包名？

插件市场显示名来自 `locale/zh.json` 与 `locale/en.json` 的 `meta.title`。本插件中文名为「小石工」，英文名与包名一致为 `shzgczyjsxy-tool`。

## 开发与贡献

源码结构与关键入口：

- [src\index.ts](src/index.ts)：Host 入口，以及不含敏感信息的连接器目录、依赖管理与偏好设置接口。
- [src\client\index.ts](src/client/index.ts)：客户端入口，注册侧栏、工作区树、轮次导航与设置分区。
- [src\client\CodexSidebar.tsx](src/client/CodexSidebar.tsx)：侧栏壳、搜索面板与视觉样式（含「小石工」品牌位）。
- [src\client\branding\](src/client/branding)：校徽数据 URL 与品牌文案常量（`BRAND_LOGO_URL`、`BRAND_NAME`、`HERO_HEADLINE`、`HERO_BADGE`）。
- [src\client\CodexWorkspaceBrowser.tsx](src/client/CodexWorkspaceBrowser.tsx)：工作区与会话交互。
- [cordis.patch.yml](cordis.patch.yml)：Loader 挂载行，`name` 必须等于包名 `shzgczyjsxy-tool`。
- [tsdown.config.ts](tsdown.config.ts)：构建配置，`packageId` 必须等于包名，用于生成 `lib/client.js` 的 `__ModuleLoader__.load({ id })`。

常用命令：

```powershell
pnpm typecheck   # tsc --noEmit
pnpm build       # typecheck + tsdown，产出 lib/
pnpm test        # typecheck + vitest + 构建 + 断言脚本
```

修改源码后请重新 `pnpm build` 再安装；不要手工复制 `lib`。新增功能应复用已有 DSH 插槽与公开服务，不要依赖宿主私有 DOM，也不要直接写入会话记录。

## 许可证与署名

本项目沿用上游的 **Apache License 2.0**，完整文本见 [LICENSE](LICENSE)。

- 上游项目：[MichengAI/dsh-codex-ui](https://github.com/MichengAI/dsh-codex-ui)（Apache-2.0）
- 本项目：[zdreamcn/dsh-shzgc-tool](https://github.com/zdreamcn/dsh-shzgc-tool) — `shzgczyjsxy-tool`（小石工），石河子工程职业技术学院定制版

依据 Apache-2.0 第 4 条，分发本插件时应保留原项目的版权与许可证声明；本项目未修改 `LICENSE` 文件内容。
