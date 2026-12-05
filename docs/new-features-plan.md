# 新增功能差异审计与实施方案

状态：**已批准**。实施顺序 N03 → N02 → N04 → N01；N02、N03 与 N04 已实施，N01 待实施。
本文件保留上游差异、边界、数据模型与验收条件，作为实施依据。

审计对象：`upstream/yt-dlp` 固定提交
`6f73a8d1664a58cdef8c25f01ffb5ab9cf730408`（2026.11.23）。审计方法：阅读
`yt_dlp/options.py` 与相关模块，并在应用内核对现有实现。

## 结论摘要

| ID | 上游已有能力 | 缺口 | 新增内容 |
|---|---|---|---|
| N01 | `--continue` 续传 `.part`；`--download-archive` 跳过已完成 ID | 无任务队列，无应用重启后的任务状态与恢复入口 | 持久化任务记录、`interrupted` 状态、一键续传 |
| N02 | `--download-archive` 只记录提取器 ID；`--match-filter` 按媒体元数据过滤 | 没有用户自定义标签，没有按标签筛选历史 | 历史条目标签、标签编辑与筛选 |
| N03 | SHA-256 仅用于 yt-dlp 自更新校验（`yt_dlp/update.py`） | 下载结果没有完整性记录，也没有复核入口 | 下载完成后记录 SHA-256，支持重新校验 |
| N04 | `--print-to-file` 按模板写单次下载的文本行 | 没有下载历史，也没有 CSV 报告 | 从历史生成 CSV 并保存 |

上游没有“应用级下载历史”这一对象；四项功能都建立在应用自己的
`history.json` 与任务状态之上，不是对现有命令行参数的简单封装。

## 现有实现基础

- `src/backend/store.js`：内存任务表 `jobs`、`publicJob()`、`history.json`
  读写（上限 200 条）。
- `src/backend/paths.js`：`dataDir()`、`downloadsDir()`、`historyFile()`。
- `src/server.js`：`/api/info`、`/api/download`、`/api/jobs/:id`、
  `/api/jobs/:id/cancel`、`/api/history`、`/api/open`、`/api/play/:id`。
- `src/frontend/actions.js`：Actions 与界面共用上述 API。

四项功能复用这些结构，不引入数据库、常驻服务或新运行时依赖。

## N01 持久化任务队列与中断恢复

### 上游差异

- `--continue`（默认开启）让 yt-dlp 复用同名 `.part` 文件。
- `--download-archive` 记录已下载的提取器 ID，避免重复下载。
- 两者都只作用于一次命令行调用。进程退出后没有任务状态，也没有“继续
  上次任务”的入口；再次下载需要用户重新提供参数。

### 方案

- 新增 `jobs.json`（与 `history.json` 同目录），保存任务记录：
  `id`、`url`、`title`、`mode`、`formatId`、`status`、`progress`、`file`、
  `size`、`error`、`createdAt`、`finishedAt`。
- 单工作队列：同一时间只运行一个下载，其余为 `queued`；与当前界面
  “下载中禁用按钮”的行为一致。
- 后端启动时读取 `jobs.json`：`running` 状态改为 `interrupted`，保留已
  下载字节数与 `.part` 文件；`queued` 保持排队。
- `POST /api/jobs/:id/resume` 以原参数重新调用 yt-dlp；默认续传复用
  `.part`。成功后写入一条历史记录，并更新任务为 `completed`。
- 任务终态保留 7 天且最多 50 条；未完成任务不参与清理。清理只删除任务
  记录，不删除任何媒体文件。历史记录仍按现有 200 条上限。
- 界面新增 `Tasks` 区域：`listitem` 显示标题、状态、进度；
  `button "Resume <title>"`、`button "Cancel <title>"`。
- Actions 不新增；`download_media` / `download_audio` 的 `jobId` 仍指向
  同一任务记录。

### 边界

- 只恢复本应用发起的任务，不接管外部 yt-dlp 进程。
- 不做并行下载、优先级、定时任务。
- 断点续传依赖服务器支持 Range；不支持时 yt-dlp 自行从头下载，状态仍
  如实显示。
- 不把 `.part` 当作完成文件；只有 yt-dlp 成功退出且输出文件存在才算完成。

### 验收

1. 限速下载开始后，向应用后端发送 SIGTERM；重启应用。
2. 任务显示 `interrupted`，保留进度；`.part` 文件存在。
3. 点击 `Resume <title>`，下载继续并完成；`ffprobe` 校验输出文件有效。
4. 历史只有一条记录，没有重复文件。
5. 重启后 `queued` 任务按顺序执行。
6. 主机自动化：`e2e/jobs.e2e.ts` 覆盖排队、取消与重复恢复；
   `tests/jobs.test.js` 覆盖启动时的状态转换、保留策略与不删除媒体文件。
7. 客户机回归：`desktop-vm.mjs` 在真实会话中 SIGTERM 后端、重启应用并
   恢复任务。

## N02 下载历史标签管理与筛选

### 上游差异

- `--download-archive` 是纯文本 ID 列表，没有标签、分组或查询。
- `--match-filter` 在下载前按媒体元数据过滤，不是用户对已完成下载的
  分类。
- 上游没有跨调用的历史记录，因此没有可打标签的对象。

### 方案

- 历史条目增加 `tags: string[]`；旧条目读取时补空数组。
- `PATCH /api/history/:id/tags` 接收 `{ tags: string[] }`：
  - 去首尾空白、去重、保持用户输入大小写；允许中文与空格；
  - 每个标签 1–32 字符，最多 10 个；允许空数组（删除全部标签）；
  - 分隔符规则：界面输入以半角逗号 `,` 或全角逗号 `，` 分隔；标签本身
    不得包含 `,`、`，` 或 `;`（`;` 保留为 CSV 标签列分隔符）；
  - 非法输入返回 400，不修改文件。
- `GET /api/history?tag=<tag>` 按标签筛选；无参数返回全部。
- 界面：
  - 每条历史显示标签与 `button "Edit tags for <title>"`；
  - 对话框 `dialog "Tags"` 内 `textbox "Tags"`（逗号分隔）与
    `button "Save tags"`；
  - `combobox "Filter by tag"` 选择标签，列表实时筛选；
  - 空结果使用专用文本 `No downloads with this tag.`；无筛选且无历史时沿用
    `No downloads yet.`。
- 标签只存在于本机 `history.json`，不写入媒体文件，不调用 yt-dlp。

### 边界

- 不做标签颜色、层级、批量编辑、跨设备同步。
- 不改变下载行为；筛选只影响历史展示。

### 验收

1. 为两条历史分别添加不同标签，界面立即显示。
2. 选择 `Filter by tag` 后只剩匹配条目；选“全部”恢复。
3. 重启应用后标签仍在。
4. 提交空标签、超长标签或超过 10 个标签时返回 400，原数据不变。
5. 主机自动化：`e2e/tags.e2e.ts` 覆盖增删、筛选、持久化与非法输入。
6. 客户机回归：桌面脚本添加标签并筛选一次。

## N03 下载文件 SHA-256 完整性校验

### 上游差异

- yt-dlp 仅在自更新时计算发布文件的 SHA-256
  （`yt_dlp/update.py` 的 `_sha256_file`），不校验用户下载的媒体。
- 没有“下载完成后输出哈希”的选项；用户可以用 `--exec` 自行调用
  `sha256sum`，但结果不进入应用状态，也没有复核入口。

### 方案

- 下载成功且输出文件确认存在后，后端用 Node `crypto` 流式计算 SHA-256，
  与 `size` 一起写入历史条目。
- `POST /api/history/:id/verify` 重新计算并比较：
  - 一致：`{ ok: true, sha256 }`；
  - 不一致或文件缺失：`{ ok: false, expected, actual }`，HTTP 409。
- 界面每条历史显示短哈希与 `button "Verify <title>"`；结果显示
  `Matched` 或 `Changed`，不覆盖已记录值。
- `open_download` Action 输出增加 `sha256`；不新增 Action。
- 历史条目旧数据没有 `sha256` 时，`Verify` 首次计算并写入，视为基线。

### 边界

- 不获取发布方提供的远端哈希，不实现签名或 DRM 绕过。
- 哈希计算失败（文件不可读）时任务仍为完成，但校验状态为错误，并如实
  显示。
- 只校验本应用下载目录内的文件。

### 验收

1. 下载完成后，历史中的 SHA-256 与 `sha256sum <file>` 输出一致。
2. 点击 `Verify <title>` 返回 `Matched`。
3. 修改文件一个字节后再次校验，返回 `Changed` 并显示两个值。
4. 删除文件后校验返回错误，不崩溃。
5. 主机自动化：`e2e/integrity.e2e.ts` 覆盖一致、篡改、缺失与旧条目基线。
6. 客户机回归：下载后校验一次，截图记录结果。

## N04 下载历史 CSV 报告导出

### 上游差异

- `--print-to-file` 在单次下载时按模板追加文本行，需要用户自己构造
  模板与运行命令；没有历史集合，也没有 CSV 结构、转义或表头约定。

### 方案

- `GET /api/history.csv` 从 `history.json` 生成 RFC 4180 CSV：
  - 表头：`id,title,mode,file,size,sha256,tags,createdAt,finishedAt`；
  - `tags` 用 `;` 连接，避免与字段分隔符冲突；
  - 含逗号、引号或换行的字段加双引号，内部引号加倍；
  - 行尾 CRLF，UTF-8 带 BOM（兼容 Excel）；
  - 以 `=`、`+`、`-`、`@`、制表符或回车开头的字段前置 `'`，防止 CSV
    公式注入；
  - `Content-Disposition: attachment; filename="ytdlp-history.csv"`。
- 界面 `button "Export CSV"` 调用该接口，用文档中的 `showSaveFilePicker`
  标准文件选择器保存；不使用 `a[download]` 假设浏览器行为。e2e 用
  `chooseSaveFile` 应答系统对话框并读取实际写出的文件。
- 导出全部历史，不应用当前标签筛选；筛选导出不在本项范围。

### 边界

- 不做 Excel 公式、列选择、日期格式选项、定时导出。
- 不把媒体文件打包进导出结果。

### 验收

1. 两条历史（含带逗号、引号、中文的标题与标签）导出后，用 Python
   `csv` 模块解析，字段数与值完全一致。
2. 空历史导出只有表头。
3. 文件名为 `ytdlp-history.csv`，内容为 UTF-8。
4. 主机自动化：`e2e/export.e2e.ts` 覆盖转义、空历史与字段值。
5. 客户机回归：导出一次并用客户机工具读取行数与表头。

## 实施顺序与共同约束

建议顺序：N03 → N02 → N04 → N01。前三项改动小、可独立验收；N01 涉及
后端生命周期，最后实施。

共同约束：

- 不新增第三方依赖；哈希用 Node `crypto`，CSV 手写转义。
- 不改变现有 F01–F04 行为与 Actions 契约；新增字段保持向后兼容读取。
- 每项功能独立提交、独立自动化测试，并在 Dopame OS 客户机回归。
- 每项完成后更新 `CHANGELOG.md` 的 Unreleased 与 README 对应章节。
- 不创建 Tag、不发布 Release，直到四项完成并统一验收。

## 已确认事项

1. 四项功能的范围与边界批准，不扩大。
2. N01 终态任务保留 7 天且最多 50 条；未完成任务不清理；不删除媒体文件。
3. N02 允许中文与空格，仅去首尾空白；允许删除全部标签；分隔符规则见上。
4. N04 使用 UTF-8 BOM、CRLF、标准 CSV 转义，并防止公式注入。
5. 实施顺序 N03 → N02 → N04 → N01。
