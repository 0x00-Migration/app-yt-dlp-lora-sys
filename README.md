# yt-dlp for Dopame OS

本项目将 [yt-dlp](https://github.com/yt-dlp/yt-dlp) 迁移为 Dopame OS 应用，
应用 ID 为 `ytdlp`。用户在应用内输入媒体地址，查看标题与可选格式，下载视频
或 MP3，并在下载历史中播放已下载的文件。

> 状态：四项核心功能、总管操作/调用与四项新增功能均已实现，正式版本
> [v1.0.0](https://github.com/0x00-Migration/app-yt-dlp-lora-sys/releases/tag/v1.0.0)
> 已发布。最终验收对象为 `de5e899` 的 CI 产物，在 Dopame OS 客户机中通过
> 系统应用入口启动，连续三轮通过 78/78 项检查。v1.0.0 的 Release 产物重新
> 下载后与此前验收包逐文件一致（13 个文件哈希相同），并在客户机中复验三轮
> 78/78。见 [docs/final-acceptance.md](docs/final-acceptance.md)。

## 原项目

| 项 | 值 |
|---|---|
| 项目 | yt-dlp |
| 地址 | https://github.com/yt-dlp/yt-dlp |
| 固定版本 | 2026.11.23 |
| 固定提交 | `6f73a8d1664a58cdef8c25f01ffb5ab9cf730408` |
| 许可证 | Unlicense（见 `LICENSE`） |
| 固定方式 | Git 子模块 `upstream/yt-dlp` |

本项目保留上游下载引擎，不为平台差异重写网站解析器、下载引擎或音视频
处理逻辑。目前没有上游补丁，因此没有 `patches/` 目录。

## 改了什么

| 改动 | 原因 |
|---|---|
| 新增网页界面（`index.html`、`src/frontend/`） | yt-dlp 原本是命令行程序，Dopame OS 需要可操作的窗口应用。 |
| 新增 JavaScript 后端（`src/backend/`、`src/server.js`） | 页面不能直接执行系统命令，由后端启动随包 yt-dlp 和 FFmpeg。 |
| 新增 `src/backend/engine/` 适配层 | 统一定位随包程序、构造参数、解析进度与退出结果。 |
| 新增应用内播放器 | 客户机把文件交给占位“浏览器”应用时无法播放，改为应用内播放。 |
| 新增 MP4 预览转换 | 客户机 Web 引擎不能解码 MP4，由随包 FFmpeg 转为 WebM 后播放。 |
| 新增 Actions | 总管需要通过官方 Actions 机制调用四项核心功能。 |

详细迁移审计见 [docs/migration-audit.md](docs/migration-audit.md)。

## 技术架构

```text
index.html + src/frontend/     界面、语义化操作、Actions 处理函数
        │ 同源 fetch /api/*
        ▼
src/server.js + src/backend/   请求处理、任务状态、下载历史、文件与播放
        │ 受控子进程
        ▼
src/backend/engine/            定位随包程序、构造参数、解析输出与进度
        │
        ▼
public/bin/{yt-dlp,ffmpeg,ffprobe}
```

- 前端不执行系统命令，也不管理后端进程。
- 后端没有 TCP 端口；运行时把 `listen` 变为 unix socket，页面用同源
  `fetch('/api/…')` 访问。
- 下载状态来自 yt-dlp 的真实退出结果；进度来自真实下载输出。
- 安装目录与用户数据目录分离，下载文件存放在应用私有数据目录。
- 所有 yt-dlp 调用只经过 `src/backend/engine/`。
- Actions 与界面复用同一后端 API，见 `src/frontend/actions.js`。

## 随包运行依赖

| 程序 | 版本 | 来源 | 许可证 |
|---|---|---|---|
| yt-dlp | 2026.11.23 | yt-dlp 官方 release（`yt-dlp_linux`） | Unlicense |
| FFmpeg | n8.1.3-1018-g945159fc5b | BtbN FFmpeg-Builds，`lgpl-8.1` | LGPL v3 |
| FFprobe | 同上 | 同上 | LGPL v3 |

版本、SHA-256 与来源记录在 `public/bin/SOURCES.md`，由
`scripts/fetch-binaries.sh` 生成并校验。许可证文本随包放在
`web/licenses/`。第三方组件说明见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

平台已提供的 Bun/Node.js 与 `acde` 运行时不重复打包。

## 服务

本应用没有随包的常驻服务，也没有需要现场安装的服务、数据库或消息队列。

- 后端：Dopame OS 运行时启动的 Bun 进程。`listen` 由运行时改写为 AF_UNIX
  套接字，路径由运行时在会话的 `XDG_RUNTIME_DIR` 下分配，没有 TCP 端口；
  页面用同源 `fetch('/api/…')` 访问。
- 外部程序：后端通过受控子进程调用随包 `yt-dlp`、`ffmpeg`、`ffprobe`，
  不连接应用自有的服务端。

## 构建与运行

要求：Linux x86_64 目标平台；开发机需要 Bun 与官方 `acdev` 1.2.3。

```sh
bun install --frozen-lockfile
sh scripts/fetch-binaries.sh
acdev doctor
acdev check
acdev build
acdev test --timeout 180000
acdev dev
```

`acdev build` 生成 `.acde/` 应用包。`scripts/fetch-binaries.sh` 可重复
执行：SHA-256 已匹配的文件会保留。

## 核心功能与验收步骤

| ID | 功能 | 状态 |
|---|---|---|
| F01 | 贴一个网址，列出标题和可选格式 | PASS |
| F02 | 选格式下载，进度实时显示 | PASS |
| F03 | 只下载音频存成 MP3 | PASS |
| F04 | 下载历史里能打开已下载的文件 | PASS |

手动验收（`acdev dev` 窗口，全部用语义名称操作）：

1. 在 `Media URL` 输入框填入测试媒体地址，点击 `Inspect`。
   页面出现标题和 `Format` 下拉框。
2. 在 `Format` 选择非默认格式，点击 `Download video`。
   `progressbar` 与 `Download …%` 状态实时变化，完成后显示 `Saved <路径>`。
3. 点击 `Download MP3`，完成后历史中出现 MP3 条目。
4. 在 `Downloads` 区域点击 `Open <标题>`，应用内播放器打开并播放。

自动化覆盖：

- 主机：`acdev test`，`e2e/minimal.e2e.ts`、`e2e/formats.e2e.ts`、
  `e2e/player.e2e.ts`、`e2e/semantics.e2e.ts`、`e2e/actions.e2e.ts`。
- 客户机：`e2e/vm/desktop-vm.mjs` 在 Dopame OS 真实桌面会话中执行。
- 验收记录：[docs/core-acceptance.md](docs/core-acceptance.md)。

## 总管操作与总管调用

### 总管操作（语义化界面）

按钮、输入框、选择框、进度与对话框都有角色和名称，可用 `acdev inspect`
查看、`acdev act <ref>` 操作，不依赖固定坐标：

| 控件 | 角色与名称 |
|---|---|
| 地址输入 | `textbox "Media URL"` |
| 解析 | `button "Inspect"` |
| 格式选择 | `combobox "Format"` |
| 下载视频 | `button "Download video"` |
| 下载 MP3 | `button "Download MP3"` |
| 进度 | `progressbar`，状态文本 `role="status"` |
| 取消 | `button "Cancel"` |
| 历史打开 | `button "Open <标题>"` |
| 播放器 | `dialog "Preview"`，`button "Play preview"` / `"Pause preview"`，`slider "Seek preview"` |

### 总管调用（Actions）

`acde.config.jsonc` 声明四个 Action，覆盖 F01–F04：

| Action | 输入 | 输出 | 覆盖 |
|---|---|---|---|
| `inspect_media` | `url` | 标题、格式列表 | F01 |
| `download_media` | `url`、可选 `formatId`/`mergeAudio`/`title` | `jobId`、文件、大小 | F02 |
| `download_audio` | `url`、可选 `title` | `jobId`、MP3 文件、大小 | F03 |
| `open_download` | `id` | 播放地址、文件路径 | F04 |

处理函数在 `src/frontend/actions.js`，与界面共用后端 API。非法参数返回
`bad_args`，执行失败返回 `failed`，取消返回 `cancelled`。

验证状态：

- 4 个 Action 在客户机内经官方会话路由（`acdev action --session vm`）实际调用
  通过；请求由 `system-agent` 按开发者模式规则自动批准并写入审计，未使用
  调试接口、模拟分发或审批绕过。人工交互审批未验证。
- 三轮验收共 33 次 `app.operate` 分发，全部 `verdict=granted by=rule rule=33`；
  参数校验、实时进度、取消与重启持久化均有实测结果。v1.0.0 发布包复验同样
  33 次全部 granted（见 [docs/final-acceptance.md](docs/final-acceptance.md) 第 8 节）。
- 记录：[docs/final-acceptance.md](docs/final-acceptance.md)。

## 新功能

四项新增功能已完成差异审计并获批准，按 N03 → N02 → N04 → N01 实施。

| ID | 功能 | 状态 |
|---|---|---|
| N01 | 持久化下载任务与应用重启后的任务恢复 | 已实现 |
| N02 | 下载历史自定义标签管理 | 已实现 |
| N03 | 下载文件 SHA-256 完整性校验 | 已实现 |
| N04 | 下载历史报告 CSV 导出 | 已实现 |

### N01：持久化下载任务与重启后恢复

下载任务原子写入应用数据目录的 `jobs.json`。同一时间只运行一个下载，其余任务
按创建顺序排队。应用退出时，运行中的任务记为 `interrupted` 并保留 yt-dlp 最后
报告的进度；重新启动后任务显示在 `Tasks` 区域，`Resume` 以同一任务记录继续，
yt-dlp 从 `.part` 文件续传。

- 只有 `interrupted` 任务可以恢复；`queued`、`running` 与已结束任务返回 409，
  避免重复启动。
- 恢复沿用原任务 id，历史记录按 id 合并；输出文件名不变，不产生重复文件。
- 终态任务（`done`、`error`、`cancelled`）保留最多 7 天且最多 50 条；未完成
  任务不参与清理；清理只删除任务记录，不删除媒体文件。
- `jobs.json` 不存在或损坏时按空任务列表启动。

验收步骤：

1. 开始下载较长的媒体，确认 `Tasks` 显示 `Downloading` 和实时进度。
2. 下载过程中启动第二个任务，确认显示 `Queued`，第一个结束后第二个自动开始。
3. 关闭并重新打开应用，确认未完成任务显示 `Interrupted` 和之前的进度。
4. 点击 `Resume`，确认从 `.part` 继续；完成后历史只有一条记录，下载目录只有
   一个输出文件。
5. 对排队中、运行中或已结束的任务调用恢复接口，确认返回 409。
6. 写入超过 50 条终态记录或超过 7 天的终态记录，确认旧记录被清理而媒体文件
   仍然存在。

自动化：`e2e/jobs.e2e.ts`（2 项，覆盖排队、取消与重复恢复拒绝）与
`tests/jobs.test.js`（13 项，覆盖中断转换、清理边界、重复恢复与损坏文件）。
客户机内中断、重启与恢复的桌面回归已在三轮验收中通过（N01 2/2），见
[docs/final-acceptance.md](docs/final-acceptance.md)。

### N02：下载历史自定义标签管理

每条下载历史可添加最多 10 个自定义标签，每个标签 1–32 字符，允许中文与
空格。历史区域顶部的 `Filter by tag` 选择框按标签筛选；`Edit tags` 打开
标签对话框，输入以半角逗号 `,` 或全角逗号 `，` 分隔，提交空内容即删除
全部标签。

标签规则：

- 只去除首尾空白，保留中间空格与大小写；重复标签合并。
- 标签不能包含 `,`、`，` 或 `;`，因为前两者是输入分隔符，`;` 是后续 CSV
  导出的标签分隔符。
- 非法输入返回 400 且不修改历史；旧历史条目没有标签时按空列表读取。

验收步骤：

1. 为两条历史分别添加不同标签，确认条目立即显示标签。
2. 在 `Filter by tag` 选择标签，确认列表只剩匹配条目；选择 `All tags` 恢复。
3. 重启应用，确认标签仍在。
4. 提交空标签、超过 32 字符或超过 10 个标签，确认操作被拒绝且原标签不变。
5. 清空标签输入并保存，确认该条目的标签被删除。

自动化：`e2e/tags.e2e.ts`（1 项，覆盖增删、筛选、持久化与非法输入）与
`tests/tags.test.js`（10 项）。

### N03：下载文件 SHA-256 完整性校验

下载成功后，后端以流式计算文件的 SHA-256，写入下载历史。历史条目的
`Verify` 按钮重新计算并与记录比较，四种结果分别显示：

| 结果 | 含义 |
|---|---|
| `Matched` | 文件与记录一致 |
| `Changed` | 内容已修改，同时显示记录值与当前值；记录值不被覆盖 |
| `File missing` | 文件已删除 |
| `Cannot read file` | 文件存在但读取失败（权限、类型等） |

旧历史条目没有哈希时，首次校验建立基准并写回记录。Actions 的
`download_media`、`download_audio` 与 `open_download` 输出同时包含 `sha256`。

验收步骤：

1. 下载任意媒体，确认历史条目显示 `SHA-256` 短值。
2. 点击 `Verify`，确认显示 `Matched`。
3. 修改下载文件后再次点击 `Verify`，确认显示 `Changed` 且记录值不变。
4. 删除下载文件后点击 `Verify`，确认显示 `File missing`。

自动化：`e2e/integrity.e2e.ts`（5 项）与 `tests/integrity.test.js`（9 项）。

### N04：下载历史报告 CSV 导出

`Export CSV` 按钮导出全部下载历史（不应用标签筛选），通过系统保存对话框写入
`ytdlp-history.csv`。文件为 UTF-8 带 BOM、CRLF 行尾、RFC 4180 转义，可直接用
Excel 打开。

| 列 | 内容 |
|---|---|
| `id,title,mode,file,size,sha256,tags,createdAt,finishedAt` | 历史条目字段 |
| `tags` | 以 `;` 连接 |

以 `=`、`+`、`-`、`@`、制表符或回车开头的文本字段前置 `'`，防止 CSV 公式
注入；`size` 保持数字。

验收步骤：

1. 下载两条媒体，标题与标签包含逗号、引号与中文。
2. 点击 `Export CSV`，保存文件并用 CSV 解析器读取，确认表头、字段数与值一致。
3. 清空历史后导出，确认文件只有表头。
4. 确认文件以 UTF-8 BOM 开头、行尾为 CRLF。

自动化：`e2e/export.e2e.ts`（2 项）与 `tests/csv.test.js`（6 项）。

上游 yt-dlp 已有 `--download-archive`、断点续传（`.part`）、`--write-info-json`
等能力；新增功能必须与其区分，不能只封装现有参数。差异审计与实施方案见
[docs/new-features-plan.md](docs/new-features-plan.md)。

## 目录结构

| 路径 | 职责 |
|---|---|
| `upstream/` | 固定版本的 yt-dlp 源码（子模块） |
| `src/frontend/` | 界面、语义化操作、Actions 处理函数 |
| `src/server.js` | 后端入口与 `/api/*` 请求处理 |
| `src/backend/` | 业务逻辑、任务状态、历史存储、文件与播放 |
| `src/backend/engine/` | 随包程序定位、参数、子进程、输出解析 |
| `public/bin/` | 随包 yt-dlp、FFmpeg、FFprobe 与来源记录 |
| `e2e/` | 主机与客户机端到端测试 |
| `scripts/` | 运行依赖准备与构建辅助 |
| `docs/` | 迁移说明、架构决策与验收记录 |

## 已知限制

- acdevd 0.5.0 的调试接口不提供 `action` 操作；客户机 Actions 通过桌面会话的
  官方分发路径（`acdev action --session vm`）调用，不经过该调试接口。
- acdev 1.2.3 dev 运行时偶发不发送响应流结束信号；页面与 Actions 按
  `Content-Length` 结束读取。原因与复现见
  [docs/minimal-validation.md](docs/minimal-validation.md)。
- 官方 `acdev test --vm` 仍受上游 issue 阻塞；客户机验收使用独立的 VNC
  登录适配层。

## 正式发布

正式版本 [v1.0.0](https://github.com/0x00-Migration/app-yt-dlp-lora-sys/releases/tag/v1.0.0)
由 Tag `v1.0.0`（目标提交 `b22aec1`）经 Release 工作流构建并发布。

| 项 | 值 |
|---|---|
| 下载 | https://github.com/0x00-Migration/app-yt-dlp-lora-sys/releases/tag/v1.0.0 |
| 产物 | `ytdlp-v1.0.0-linux-x86_64.zip`，159,863,830 字节 |
| SHA-256 | `1b0848b40f8e322ffe640951f17a1f2826edb496ca0405673b23a17c95edf81a` |
| 校验文件 | `ytdlp-v1.0.0-linux-x86_64.zip.sha256` |

安装方法（目标平台 Dopame OS Linux x86_64）：

```sh
gh release download v1.0.0 -R 0x00-Migration/app-yt-dlp-lora-sys \
  -p 'ytdlp-v1.0.0-linux-x86_64.zip*'
sha256sum -c ytdlp-v1.0.0-linux-x86_64.zip.sha256
unzip -q ytdlp-v1.0.0-linux-x86_64.zip -d package
# 方式一：把 package 目录放到包目录（默认 ~/.local/share/acde/packages/ytdlp）
mkdir -p ~/.local/share/acde/packages && cp -a package ~/.local/share/acde/packages/ytdlp
# 方式二：用 acdev 链接已构建的包目录
acdev install ./package
```

安装后从桌面应用入口打开 `ytdlp`。本记录第 8 节的验收使用方式一：
`acdes open --app ytdlp` 通过系统应用入口启动。

可复现的自动化验收（客户机真实桌面，三轮）：

```sh
ACDEV_RUNTIME=<acdev runtime> VM_E2E_EVIDENCE=<evidence dir> \
  bun e2e/vm/desktop-vm.mjs --package package --runs 3 --record
```

发布产物已在隔离 Dopame OS 客户机中安装、通过系统应用入口启动，并连续三轮
通过 78/78。完整命令与证据见
[docs/final-acceptance.md](docs/final-acceptance.md) 第 8 节，截图与录像见
`docs/evidence/release-v1.0.0/`。

## 版本与变更

用户可感知的变更记录在 [CHANGELOG.md](CHANGELOG.md)。v1.0.0 是首个正式版本，
已创建 Tag 并发布 Release；发布产物已在 Dopame OS 客户机中重新验收。

## AI 工具披露

实现、测试、文档与验收自动化使用 **Claude Code**（Anthropic）完成，
并通过项目内 `acdev` 技能调用官方工具链。所有验收结果来自实际命令与
真实运行；未执行的项目明确标记为 UNVERIFIED 或 BLOCKED。
