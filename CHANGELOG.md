# Changelog

本项目所有用户可感知的变更记录在此文件。格式依据 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [1.0.0] - 2026-12-06

首个正式版本，完成 Star Hunter 千星项目迁移挑战赛的交付要求：四项核心功能、
总管操作与调用、四项新增功能，以及在 Dopame OS 客户机中的三轮验收。

### Added

- 应用内媒体播放器：下载历史中的 MP4、WebM、MP3 可在应用内直接播放，支持播放/暂停、进度拖动与时间显示。
- MP4 预览转换：客户机 Web 引擎不能解码的 MP4 由随包 FFmpeg 转换为 WebM 后播放，转换结果按源文件路径、大小与修改时间缓存。
- 真实 Dopame OS 桌面 E2E：`e2e/vm/desktop-vm.mjs` 通过 VNC 登录真实会话，用语义操作完成四项核心功能并保存截图与 `summary.json`。
- 可重复的测试媒体：`e2e/vm/media.mjs` 用随包 FFmpeg 生成并服务 WebM、MP4、MP3 与限速 HLS，供主机与客户机测试复用。
- CI：`integration.yml` 在 Linux Runner 执行 `acdev test`；`desktop-e2e.yml` 在 Dopame VM self-hosted runner 执行真实桌面 E2E。
- 总管 Actions：`inspect_media`、`download_media`、`download_audio`、`open_download` 四个操作，与界面共用同一后端 API，校验输入，报告进度并支持取消。
- Actions 自动化测试：`e2e/actions.e2e.ts` 覆盖真实解析、参数拒绝、MP3 下载与打开、进度与取消。
- 总管语义操作自动化：`e2e/semantics.e2e.ts` 仅用角色、名称和状态覆盖 F01–F04。
- 交付文档：根目录 `LICENSE`、`THIRD_PARTY_NOTICES.md` 与 `README.md` 基础结构。
- N03 完整性校验：下载完成后记录文件 SHA-256；历史条目可重新校验，区分一致、内容修改、文件缺失、读取失败与首次建立基准值；Actions 输出包含 `sha256`。
- N03 自动化：`e2e/integrity.e2e.ts` 与 `tests/integrity.test.js`；CI 在 `acdev test` 前运行 `bun test tests`。
- N02 标签管理：下载历史可添加最多 10 个自定义标签（支持中文与空格），按标签筛选，删除全部标签；非法输入被拒绝且不修改历史，旧条目按空标签读取。
- N02 自动化：`e2e/tags.e2e.ts` 与 `tests/tags.test.js`。
- N04 CSV 导出：`Export CSV` 导出全部下载历史，UTF-8 BOM、CRLF、RFC 4180 转义，并防止公式注入；空历史只导出表头。
- N04 自动化：`e2e/export.e2e.ts` 与 `tests/csv.test.js`。
- N01 任务持久化与恢复：下载任务原子写入 `jobs.json`，单任务排队；应用退出时运行中的任务记为 `interrupted` 并保留进度，重启后可在 `Tasks` 区域 `Resume`，沿用同一任务记录从 `.part` 续传。
- N01 清理：终态任务保留最多 7 天且最多 50 条，未完成任务不清理，清理不删除媒体文件；仅 `interrupted` 任务可恢复，重复恢复返回 409。
- N01 自动化：`e2e/jobs.e2e.ts`、`tests/jobs.test.js`，以及真实客户机回归 `e2e/vm/desktop-vm.mjs --only n01`。
- 最终验收记录：`docs/final-acceptance.md` 对应 65 分目标逐项记录；证据（三轮 summary、日志、截图、录像、审计）保存在 `docs/evidence/final-2026-12-05/`。
- 客户机 Actions 官方分发验收：`acdev action --session vm` 经桌面会话与 `system-agent` 调用四个 Action，33 次请求全部批准并记录审计；参数校验、进度、取消与重启持久化均有实测。

### Changed

- 打开下载文件改为应用内播放器，不再交给客户机默认应用。
- 后端收到 SIGTERM 时终止进行中的预览转换，不留下子进程。
- CI 固定 acdev 1.2.3；0.1.3 不提供 `acdev action` 与 `acde.action` 测试接口。

### Fixed

- v0.1.0 在 Dopame OS 客户机内打开下载文件时交给占位“浏览器”应用、无法播放的问题。
- 运行时未发出响应流结束信号时，页面、Actions 与 CSV 导出按 `Content-Length` 结束读取，加载、下载状态与导出不再卡住。
- 桌面 E2E 安装前清理客户机暂存目录，避免旧构建残留文件混入验收安装目录。

## [0.1.0] - 2026-12-02

首个可安装版本，完成 yt-dlp 最小迁移闭环。

### Added

- 输入媒体地址后由随包 yt-dlp 解析标题与可选格式。
- 选择格式下载视频，界面显示来自实际下载过程的实时进度。
- 仅下载音频并转换为 MP3。
- 下载历史，记录标题、模式、文件大小与完成时间。
- 随包 yt-dlp、FFmpeg、FFprobe，以及固定版本的下载与校验脚本 `scripts/fetch-binaries.sh`。
- 官方 Check/Build/Release 工作流与 GitHub Release 产物 `ytdlp-v0.1.0-linux-x86_64.zip`。

### Known issues

- 在 Dopame OS 客户机内打开下载文件时，`acde:openPath` 把文件交给占位“浏览器”应用，文件未打开（F04 在客户机内不可用）。1.0.0 中的内置播放器修复了该问题。
