# 四项核心功能验收记录

记录时间：2026-12-03。被验收源码：`aed27dd`（应用代码自该提交后未变）。验收对象：由该提交构建的 `.acde` 包，安装到 Dopame OS 客户机。

## 结论

| ID | 核心需求 | 状态 |
|---|---|---|
| F01 | 贴一个网址，列出标题和可选格式 | PASS |
| F02 | 选格式下载，进度实时显示 | PASS |
| F03 | 只下载音频存成 MP3 | PASS |
| F04 | 下载历史里能打开已下载的文件 | PASS |

F04 指应用内播放器打开并实际播放下载文件。v0.1.0 在客户机内把文件交给占位“浏览器”应用，F04 失败；Unreleased 中的内置播放器修复了该问题，本次验收使用修复后的构建。

## 验收方法

两层，互相独立：

1. **主机级自动化**：`acdev test --timeout 180000`，headless 会话，覆盖解析、下载、进度、MP3、播放器控件。
2. **真实桌面自动化**：`e2e/vm/desktop-vm.mjs` 在 Dopame OS 客户机内安装包、通过 VNC 登录真实会话、用 `acdev inspect/query/act/eval --session vm` 驱动应用。连续 3 次，每次从空的应用数据目录开始。

命令：

```sh
# 主机
acdev test --timeout 180000

# 客户机（验证主机上）
ACDEV_VM_TRANSPORT=tcp bun e2e/vm/desktop-vm.mjs --package .acde --runs 3
```

## 结果

主机级，2026-12-03 在 `acam-lab` 的同步工作副本执行：

```text
acdev test: 7 tests in 4 files: 7 passed, 0 failed, 1 not run (skipped, todo, or not matched by -t)
```

`desktop.e2e.ts` 跳过，因为 headless 会话没有桌面；桌面路径由客户机 E2E 覆盖。

客户机桌面级：3 次 × 7 项 = **21 passed, 0 failed**。逐次原始输出见 `docs/evidence/desktop-e2e-2026-12-03.md`，截图与 `summary.json` 在同目录 `desktop-e2e-2026-12-03/`。

## 逐项证据

### F01 解析

- 实现：`src/backend/engine/ytdlp.js` 调用随包 yt-dlp 输出 JSON；`src/server.js` 的 `POST /api/info`；`src/frontend/main.js` 渲染标题与格式列表。
- 自动化：`e2e/formats.e2e.ts`「F01/F02: lists every rendition and downloads a non-default one」；`e2e/minimal.e2e.ts`。
- 客户机结果：标题 `master`，格式 `3000 · mp4 · 720p`、`900 · mp4 · 360p`，来自真实 HLS 解析。
- 截图：[run1-f01.png](evidence/desktop-e2e-2026-12-03/run1-f01.png)

### F02 下载与进度

- 实现：`src/backend/engine/ytdlp.js` 启动下载并解析进度行；`src/server.js` 的任务接口；前端轮询任务状态。
- 自动化：`e2e/formats.e2e.ts` 三个用例：非默认格式下载、进度值在 0–100 之间、下载中重复开始只产生一条记录。
- 客户机结果：选择 360p，采样到 `0,5,16.8,32,41.3,40.1,52.1,75.1,81.6,91,100`；文件 `master [master] [900].mp4`，970,621 字节；`ffprobe` 为 640×360。
- 截图：[run1-f02.png](evidence/desktop-e2e-2026-12-03/run1-f02.png)

### F03 MP3

- 实现：`mode: audio` 时由 yt-dlp 调用随包 FFmpeg 转出 MP3。
- 自动化：`e2e/minimal.e2e.ts` 下载 MP3 并用随包 FFprobe 校验。
- 客户机结果：`sample [sample] [audio].mp3`，54,621 字节，`ffprobe` 返回 `mp3`。
- 截图：[run1-f04-mp3-direct.png](evidence/desktop-e2e-2026-12-03/run1-f04-mp3-direct.png)（历史记录中的 MP3 条目）

### F04 打开下载文件

- 实现：`POST /api/open` 返回 `/api/play/<id>`；`src/backend/playback.js` 对客户机引擎不能解码的 MP4 用随包 FFmpeg 转成 WebM，按源文件路径、大小、修改时间缓存；播放器使用自定义控件。
- 自动化：`e2e/player.e2e.ts` 三个用例：WebM 直接播放、MP4 转换后播放、MP3 播放。
- 客户机结果：MP4、WebM、MP3 三条历史记录均在应用内播放，`currentTime` 前进约 1.9 秒；控件显示 Close / Pause / preview。
- 截图：[MP4 预览](evidence/desktop-e2e-2026-12-03/run1-f04-mp4-preview.png)、[WebM](evidence/desktop-e2e-2026-12-03/run1-f04-webm-direct.png)、[MP3](evidence/desktop-e2e-2026-12-03/run1-f04-mp3-direct.png)

## 边界

- 官方 `acdev test --vm` 仍受 issue #1 阻塞；桌面验收使用独立的 VNC 登录适配层，两者分开报告。
- 官方 Check/Build/Release 受上游 acdev 0.1.3 安装缺陷阻塞（0x00-Migration/enroll#161）；本次验收使用本地构建产物。
- 本记录不代替官方比赛评分。
