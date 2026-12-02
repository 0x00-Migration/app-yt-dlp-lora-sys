# 最小迁移技术验证记录

记录时间：2026-12-02。本文件只记录实际执行过的命令与结果，不包含计划项。

## 1. 环境

| 项目 | 值 |
|---|---|
| 验证主机 | `acam-lab`（远程开发机，非开发笔记本） |
| 系统 | Ubuntu 24.04.5 LTS, x86_64 |
| acdev | 0.1.3（用户级安装，`~/.acdev/bin`） |
| Bun | 1.4.4 |
| 应用包 | `app-yt-dlp-lora-sys`，应用 ID `ytdlp` |
| 随包 yt-dlp | `2026.11.23`，PyInstaller `yt-dlp_linux`，SHA-256 `249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d` |
| 随包 FFmpeg | BtbN `ffmpeg-n8.1.3-1018-g945159fc5b-linux64-lgpl-8.1`，SHA-256 `254dbd9798cfd2248168239121a3385f06c6d41919051ebe11a5317c2ac2af5e` |
| 测试媒体 | 随包 FFmpeg 生成的 `testsrc` + 440 Hz 正弦波素材：6 秒 MP4、WebM（VP8/Opus）、20 秒长样本，以及 360p/480p/720p 的 HLS，由本地 HTTP 服务提供 |

## 2. 构建与主机级端到端测试

以下命令在干净 Linux 主机的工作副本中执行：

```sh
acdev check --platform linux
acdev build
acdev test --timeout 180000
```

结果：

- `acdev check --platform linux`：`ok: app-yt-dlp-lora-sys, app (acde.config.jsonc)`；`ok: linux (session, desktop, standalone)`。
- `acdev build`：成功。`.acde/web/bin` 共 311 MB：
  - `yt-dlp` 41,184,064 字节
  - `ffmpeg` 142,358,800 字节
  - `ffprobe` 142,133,456 字节
- `acdev test`：`7 passed, 0 failed, 1 skipped`。
  - `minimal.e2e.ts`：1 pass，9 个断言。健康检查返回随包 yt-dlp 版本 `2026.11.23`；F01 解析生成 MP4 并显示标题与格式列表；F02 下载视频；F03 转出 MP3，随包 `ffprobe` 返回 `mp3`。
  - `formats.e2e.ts`：3 pass，51 个断言。F01 列出 3 个真实 HLS 分辨率；F02 选择非默认 360p 并下载，`ffprobe` 返回 `640,360`；进度采样覆盖 0 到 100 之间；下载进行中再次点击开始只产生 1 条历史记录。
  - `player.e2e.ts`：3 pass，21 个断言。WebM 直接播放；MP4 经转换后播放；MP3 播放；自定义控件可暂停和继续。
  - `desktop.e2e.ts`：跳过（`YTDLP_DESKTOP_E2E` 未设置，headless 会话没有桌面）。

## 3. 发布包形态验证（本地构建，不是 GitHub Actions 产物）

按 `.github/workflows/release.yml` 的打包步骤在本机复现：

```sh
rm -rf .acde
acdev check --platform linux
acdev build
(cd .acde && zip -qr /home/lora/releases/ytdlp-v0.1.0-local-linux-x86_64.zip .)
sha256sum ytdlp-v0.1.0-local-linux-x86_64.zip
```

结果：

- 压缩包 153 MB，SHA-256 `0d9a14d29607fe0cb09cbc423aca74ba3fb3337da39770caa883af0ea183ab95`。
- 解压后 `acdev install .` 成功：`installed app-yt-dlp-lora-sys in /home/lora/.local/share/acde/packages/app-yt-dlp-lora-sys`。
- 在解压目录运行 `acdev dev . --headless --force`，后端启动成功。

通过 `acdev eval ytdlp` 对已安装包执行真实 API 调用：

| 步骤 | 请求 | 实际结果 |
|---|---|---|
| F01 解析 | `POST /api/info`，URL 为本地测试 MP4 | 返回 `extractor: Generic`、标题 `sample`、格式 `mp4` |
| F02 下载视频 | `POST /api/download`（`mode: video`） | 任务 `done`，文件 `downloads/sample [sample].mp4`，335,660 字节 |
| F03 下载 MP3 | `POST /api/download`（`mode: audio`） | 任务 `done`，文件 `downloads/sample [sample] [audio].mp3`，56,462 字节；随包 `ffprobe` 返回 `mp3` |
| 历史 | `GET /api/history` | 2 条记录，文件路径与大小真实 |
| 打开文件后端 | `POST /api/open` | `{ "ok": true, "kind": "video", "url": "/api/play/<id>", "preview": false, "file": ".../sample [sample].mp4" }` |

结论：解压后的发布包形态可以安装并独立运行，F01–F03 使用真实执行结果。

注意：该压缩包是本地构建，不能冒充 GitHub Actions 的 `v0.1.0` 发布产物；后者见第 5 节。

## 4. Dopame OS 客户机与 F04

### 4.1 自动登录仍阻塞官方桌面测试

- `acdev test e2e/desktop.e2e.ts --vm` 在 2026-12-02 再次执行，10 分钟无输出，进程停在 `acdevd connect`；手动终止。该路径仍 **BLOCKED**。

已完成的排查：

- `acdev vm fetch` / `acdev vm provision` 成功，镜像 `dopameos-20261122T062717Z-x86_64`，acdevd 0.5.0 可应答；`acdev vm fetch` 报告该镜像已是最新。
- `acdev vm login tester` 超时（exit 124）；`acdev test --vm e2e/desktop.e2e.ts` 卡在登录阶段，无测试输出。
- 客户机日志显示自动登录命令由 acdevd 以 root 执行：
  `acdes greeter login tester < /run/acdev-login-...`
  系统代理拒绝该会话：
  `system_agent::keeper: user 0: pid 12020 is refused the session's own connection: uid 0 is no person's`
  因此没有创建 tester 的 logind 会话，桌面后端无法 serve，`acdev test --vm` 一直等待。
- 手动通过 VNC 在 greeter 界面登录 tester 成功：创建 session 10（tty1），桌面后端日志显示
  `the desktop's backend serves desktop, store, debug, window`，说明镜像本身可以登录并运行桌面；缺陷在 acdev 调用的 root 自动登录路径。
- `acdev test --vm` 仍会重新执行 root 登录，因此官方桌面 e2e 路径依旧不可用。
- `acdev test --desktop dopame` 在主机上启动桌面失败：
  `desktop needs the session manager (ACDE_MANAGER_FD)`，随后 acdev 运行时以 134 退出（double free）。
- 应用商店不扫描手动放入的包目录（“已安装”仍只有系统组件）；本次验收把构建产物放入 `~tester/.local/share/acde/packages/ytdlp`，用 `acdes open --app ytdlp /home/tester` 启动，未经过商店。
- 没有通过替换 `acdes`、修改系统代理或伪造登录结果绕过缺陷。

### 4.2 手动会话中的应用验收

目标用户未设置 `XDG_DATA_HOME`、`XDG_DATA_DIRS`，安装目录按默认值落在 `~tester/.local/share/acde/packages/ytdlp`；`acdes open --app ytdlp` 能在 tester 桌面会话中按应用 ID 找到并启动该包。

在 VNC 登录的真实 tester 桌面中，应用窗口可操作，四项核心功能全部执行：

| 功能 | 实际结果 |
|---|---|
| F01 | 输入 HLS 地址后列出 3 个真实分辨率；标题来自 yt-dlp |
| F02 | 选择非默认 360p，下载得到 `master [master] [800].mp4`，`ffprobe` 为 `640,360`；界面进度从 17.3% 到 75.2% 连续变化 |
| F03 | 下载 MP3，历史中打开后时长 20 秒，音频实际播放 |
| F04 | 打开 MP4（H.264 与 mpeg4）后视频实际播放，640×360，时间前进；打开 MP3 后音频实际播放；暂停与拖动进度条有效 |

### 4.3 客户机 Web 引擎的编解码限制

- 同一客户机中，`<video>` 加载 MP4 返回 `MEDIA_ERR_SRC_NOT_SUPPORTED`（`error.code = 4`），H.264/AAC 与 mpeg4 都失败；WebM（VP8/Opus）与 MP3 可以播放。
- 客户机没有为 `video/mp4` 或 `audio/mpeg` 注册默认程序（`gio mime` 返回“未设置默认应用程序”），因此 `openFiles` / `acde:openPath` 无法把文件交给系统播放器。
- 应用因此使用随包 FFmpeg 把引擎不能解码的文件真实转换为 WebM（VP8/Opus）或 MP3，转换结果按源文件路径、大小和修改时间缓存到应用数据目录的 `cache/previews`；原下载文件不变。转换后由 `/api/play/<id>` 支持 Range 流式播放。后端收到 SIGTERM 时终止进行中的转换，不留下子进程。
- 客户机引擎不绘制原生媒体控件，播放器对话框使用自己的播放/暂停、进度条和时间显示。

## 5. GitHub Actions 发布

状态：**PASS**。

- 用户明确授权推送 `7996e04`（含 `check.yml` / `release.yml` 的 fetch-binaries 步骤）并创建 `v0.1.0` 标签。
- 推送后 `Check and build` 运行 46870564366：success。
- 创建并推送 annotated tag `v0.1.0`，`Release` 运行 46870593027：success（约 58 秒）。步骤全部通过：Install acdev、Install dependencies、Fetch runtime binaries、Check、Build、Package、Upload workflow artifact、Publish release。
- Release 页面：https://github.com/0x00-Migration/app-yt-dlp-lora-sys/releases/tag/v0.1.0
- 产物：
  - `ytdlp-v0.1.0-linux-x86_64.zip`，159,853,433 字节，SHA-256 `036b30c597fdee53541dfad45e3425ca77bd65390086e37eebdf9b3f8585776b`
  - `ytdlp-v0.1.0-linux-x86_64.zip.sha256`，96 字节
- 在干净 Ubuntu 24.04 主机（仅安装 acdev/Bun）上用 `gh release download v0.1.0` 下载，`sha256sum -c` 通过；解压到 `/home/lora/releases/v0.1.0-gh/app`，`acdev install .` 成功，`acdev dev . --headless --force` 启动。
- 对该发布产物执行真实调用（清空下载与历史后）：
  - F01 解析：标题 `sample`，格式列表返回。
  - F02 视频：`done`，`sample [sample].mp4`，335,660 字节。
  - F03 音频：`done`，`sample [sample] [audio].mp3`，56,462 字节，随包 `ffprobe` 返回 `mp3`。
  - 历史 2 条；`POST /api/open` 返回 `{ ok: true, file }`（v0.1.0 的契约）。

注意：上述运行环境是干净的 Ubuntu 主机，不是 Dopame OS 客户机；客户机内的验收状态见第 6 节。

## 6. 验收状态

| 项目 | 状态 | 依据 |
|---|---|---|
| 完整打包 | PASS | `acdev build` 产物含 311 MB 随包运行依赖 |
| 独立运行（干净 Ubuntu） | PASS | 解压包 `acdev dev --headless` 启动，真实调用 |
| F01 解析媒体 | PASS | 主机级 e2e + 已安装包 API 调用；真实标题与格式列表来自 yt-dlp |
| F02 选择格式、下载与实时进度 | PASS | `formats.e2e.ts` 验证 3 个真实格式、非默认 360p 与进度区间；客户机手动验证进度 17.3%→75.2% |
| F03 音频转 MP3 | PASS | 真实 MP3 文件，ffprobe 确认；客户机内实际播放 |
| F04 历史中打开文件 | PASS | 客户机手动验收：MP4 与 MP3 均在应用内播放，暂停和拖动有效；`openPath` 因无默认程序不使用 |
| GitHub Actions 自动构建发布 | PASS | run 46870593027，产物已上传 Release |
| v0.1.0 在干净 Dopame 环境运行 | BLOCKED | 发布产物在干净 Ubuntu 主机安装并运行；v0.1.0 未在客户机内安装，客户机验收使用本地构建 |

## 7. 未验证事项

- `acdev test --vm` 的桌面端到端测试（停在 `acdevd connect`，受 issue #1 阻塞）。
- 桌面 `acde:openPath` 的实际打开行为（客户机无默认媒体程序，应用改用内置播放器）。
- `v0.1.0` 发布产物在 Dopame OS 客户机内的安装、启动和操作。
- 应用在客户机应用商店中的安装路径（商店不扫描手动放入的包目录）。
