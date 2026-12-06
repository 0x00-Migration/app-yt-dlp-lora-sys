# 最小迁移技术验证记录

记录时间：2026-12-02，2026-12-03 更新。本文件只记录实际执行过的命令与结果，不包含计划项。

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
| 客户机 | Dopame OS 镜像（2026-11-22 构建），QEMU 8.2.2，VNC `127.0.0.1:5900`，acdevd 0.5.0 over tcp |
| 桌面自动化 | `vncdotool` 位于 `/tmp/vncenv/bin/vncdotool` |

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
- 2026-12-03 再次执行 `acdev test --vm`：仍在 `acdevd connect` 停止（子进程停在 `vsock_connectible_wait_d`），10 分钟后手动终止。
- 尝试绕过 root 登录：以 greeter 用户（uid 962）执行 `acdes greeter login tester < 密码文件`，结果 `LOGIN_CODE=124`，没有创建 tester 会话；该路径不能绕过缺陷。
- 改用 `ACDEV_VM_TRANSPORT=tcp acdev vm start --vnc`：`acdev vm status` 显示 `acdevd (over tcp (127.0.0.1:35813)): 0.5.0`，daemon 可连接；`acdev vm login tester` 仍返回 exit 124，`acdev test --vm` 仍停在登录。传输方式不是阻塞点。
- 通过 VNC 在真实 greeter 登录 tester 后，`acdev webs/inspect/query/act/eval/screen --session vm` 全部可用。该路径用于第 6 节的桌面自动化；没有修改系统代理、认证机制或登录返回值。
- 未升级 acdev：官方 CI 固定 0.1.3；1.2.3 的相关修复无法在混淆代码中确认，升级会偏离官方工具链。
- `acdev test --desktop dopame` 在主机上启动桌面失败：
  `desktop needs the session manager (ACDE_MANAGER_FD)`，随后 acdev 运行时以 134 退出（double free）。
- 应用商店不扫描手动放入的包目录。官方安装文档（`guide/install.md`）说明商店与 `acdev publish` “仍在开发中”，当前分发方式是把构建出的 `.acde` 包目录放入文档列出的位置；因此这是当前设计，不是缺陷。本次验收把构建产物放入 `~tester/.local/share/acde/packages/ytdlp`，用 `acdes open --app ytdlp /home/tester` 启动，未经过商店。
- 桌面在会话开始时缓存每个包的清单（能力与资源）。直接替换包后页面不会重新扫描；需要结束会话（`loginctl terminate-session`）并重新登录，桌面才会加载新清单（见 5.1）。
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

注意：上述运行环境是干净的 Ubuntu 主机，不是 Dopame OS 客户机。

### 5.1 v0.1.0 发布产物在 Dopame OS 客户机内

2026-12-03 在 `dopameos-20261122T062717Z-x86_64` 客户机内安装 Release 产物 `ytdlp-v0.1.0-linux-x86_64.zip`（SHA-256 `036b30c5…776b`，`sha256sum -c` 通过）。

- 安装：解压后复制到 `~tester/.local/share/acde/packages/ytdlp`，二进制 `chmod 755`，属主改为 `tester`。
- 启动：替换包后直接启动时，页面停在 “Checking bundled tools…”，`import 'acde:openPath'` 失败，因为桌面仍使用缓存的旧清单。结束会话并重新登录后桌面重新扫描清单，应用恢复，状态行显示 `2026.11.23 · ffmpeg version n8.1.3-…`。
- F01 PASS：真实 yt-dlp 解析 `http://10.0.2.2:8099/sample.webm`，显示标题 `sample`、`Generic · 1 formats`、格式 `webm · webm`。
- F02 PASS：点击 “Download video”，界面显示 `Saved …/sample [sample].webm (462.7 KiB)`；客户机磁盘文件 473,839 字节，与源文件一致；历史新增 `Video · 462.7 KiB · 2026/12/3 00:48:48`。
- F03 PASS：先删除旧 MP3 再点击 “Download MP3”，得到新文件 54,621 字节（`2026/12/3 00:51`），随包 ffprobe 返回 `format_name=mp3`、`duration=6.0`。
- F04 FAIL：点击历史的 “Open sample”，`acde:openPath` 把文件交给客户机默认应用 “浏览器”；该应用是占位启动器，只显示 “网页在 Firefox 窗口里打开”，没有打开文件，客户机中也没有 Firefox 进程。v0.1.0 的打开能力在客户机内不可用。
- 对照：换回当前构建（含内置播放器）并重启会话后，点击同一 WebM 记录会打开应用内播放器对话框，显示真实画面，按钮为 “Pause preview”，时间从 `0:02 / 0:06` 前进；F04 在当前构建上 PASS。

结论：v0.1.0 可在客户机内安装并完成 F01–F03，但 F04 不通过；当前构建已修复。客户机验收与后续发布应使用含内置播放器的构建。

### 5.2 发布流程与 acdev 版本

- 2026-12-03 重试 Release 流程（run 47048401803），在 `Install acdev` 步骤失败。
- 直接检查 0.1.3 运行时包：`acdevrt-x86_64-unknown-linux-gnu.tar.zst` 的内容只有根目录的 `acdev`，而安装脚本要求 `runtime/acde`；该文件 SHA-256 为 `ba3323e4…956ec`，与 `SHA256SUMS` 一致，因此不是下载损坏。
- 对照：2026-12-02 11:23 UTC 的 Release 运行 46870593027 用同一版本安装成功（`installed acdev 0.1.3 with acdev runtime 0.1.3`）；归档中的 `acdev` 与验证主机上 12-02 安装到 `libexec/acdev` 的运行时逐字节相同。是归档布局还是安装脚本期望路径变化，尚未确认。
- 已向官方提交可复现证据：https://github.com/0x00-Migration/enroll/issues/161 。
- 2026-12-03 复测：在隔离 `HOME` 下，`install.sh --version 0.1.3` 与 `--version 1.2.3` 均返回成功，并安装对应的运行时。该缺陷在当前安装脚本与包上不再复现。
- 0.1.3 不提供 `acdev action`（`unknown command "action"`）与 `acde.action` 测试接口；应用已声明 Actions，因此 `check.yml`、`integration.yml`、`release.yml`、`desktop-e2e.yml` 的固定版本升到 1.2.3，检查与构建步骤未改动。1.2.3 下 `acdev doctor` 无 error，`acdev check --platform linux` 与 `acdev build` 通过。
- 2026-12-03 CI：`check.yml` 在 ubuntu-24.04 通过。`integration.yml` 首次运行失败，运行时二进制缺 `libgstvideo-1.0.so.0`；补装 GStreamer 后又缺 `libpipewire-0.3.so.0`。在 `ubuntu:24.04` 容器中逐项解析 `ldd` 依赖后，工作流补装 `libgstreamer1.0-0`、`libgstreamer-plugins-base1.0-0`、`gstreamer1.0-plugins-base`、`gstreamer1.0-plugins-good`、`libpipewire-0.3-0t64`、`liborc-0.4-0t64`、`libunwind8`、`libdw1`、`libelf1`、`libvulkan1`、`mesa-vulkan-drivers`；容器内 `acdev --version` 返回 `contract level 1`。这是 1.2.3 运行时的宿主依赖，不涉及应用代码。
- 按当前发布策略，不立即发布 v0.1.1；使用本地构建与 CI Artifact 继续测试。

### 5.3 acdev 1.2.3 dev 运行时的响应体结束缺陷

- 现象：页面对后端 `/api/*` 的 `fetch` 能收到完整响应体分块，但 `response.text()` / `response.json()` 可能永久等待；静态资源正常，行为随机（约三分之一到三分之二成功）。
- 证据：同一后端用 `curl --unix-socket` 请求返回正确的 `Content-Length`；页面读取器收到最后一块后 `read()` 不再返回 `done`。Bun 与 Node 后端均复现。
- 处理：`src/frontend/api.js` 与测试辅助 `e2e/page.ts` 按 `Content-Length` 读取字节后结束，不依赖流结束事件；无 `Content-Length` 时回退到 `text()`。未修改运行时。
- 结果：该处理下 12 项主机测试连续 3 轮通过，`acdev action` 调用稳定返回。

## 6. 桌面 E2E 自动化

`acdev test --vm` 的自动登录仍受 issue #1 阻塞（见 4.1）。项目适配层 `e2e/vm/desktop-vm.mjs` 只替换登录步骤：

1. 通过 VNC 在真实 greeter 中登录 tester，确认 logind 会话存在。
2. 安装 GitHub Release 产物或本地 `.acde` 包，结束会话并重新登录，让桌面重新扫描包清单。
3. 用 `acdev webs/inspect/query/act/eval/screen --session vm` 操作真实窗口。
4. 断言客户机内的真实文件大小、`ffprobe` 结果与媒体 `currentTime` 前进。

媒体由 `e2e/vm/media.mjs` 生成并服务：8099 提供 WebM/MP4/MP3，8100 以约 160 KB/s 提供 16 秒 HLS master（360p/720p）。

命令：

```sh
sh scripts/fetch-binaries.sh
bun e2e/vm/media.mjs &
ACDEV_VM_TRANSPORT=tcp bun e2e/vm/desktop-vm.mjs --package .acde --runs 3
ACDEV_VM_TRANSPORT=tcp bun e2e/vm/desktop-vm.mjs --tag v0.1.0 --runs 1
```

结果（2026-12-03，提交 `aed27dd`，媒体由 `e2e/vm/media.mjs` 生成）：

- 当前构建，连续 3 次：21 项通过，0 项失败（每次 7 项）。每轮从空的应用数据目录开始，不依赖上一轮历史或缓存。
  - F01：HLS master 列出 `3000 · mp4 · 720p` 与 `900 · mp4 · 360p`，标题 `master`。
  - F02：选择 360p，下载过程记录到 0 到 100 之间的真实百分比；客户机文件 970,621 字节，`ffprobe` 为 640×360。
  - F02b：WebM 526,598 字节；F03：MP3 54,621 字节，由 yt-dlp 转出，`ffprobe` 为 `mp3`。
  - F04：MP4（经应用内转换）、WebM、MP3 三条历史记录均在播放器中播放，`currentTime` 前进约 1.9 秒。
- v0.1.0 Release 产物：4 项通过，3 项失败。F01–F03 通过；三条 F04 检查都因 v0.1.0 没有内置播放器而失败。适配层能确定性地发现该回归，失败不是环境抖动。
- 证据：`/home/lora/vm-evidence-final/`（`summary.json` 与每项截图）；逐项输出另见 `docs/evidence/desktop-e2e-2026-12-03.md`。早前的单次复核在 `/home/lora/vm-evidence-confirm/`。
- 2026-12-03 含 Actions 的构建：1 次 7/7 通过；`summary.json`、截图与运行日志见 `docs/evidence/actions-2026-12-03/`。

限制：

- 客户机用户固定为 tester（uid 1001），密码来自 `ACDEV_VM_PASSWORD`；greeter 布局变化时 Tab 序列需要更新。
- 适配层要求宿主能运行 QEMU VNC 与 vncdotool，并能从客户机访问 `10.0.2.2`。
- 这不是官方 `acdev test --vm`；两者分开报告，官方路径仍为 BLOCKED。

### 6.1 CI 分层

| 工作流 | 层 | 触发 | 状态 |
|---|---|---|---|
| `check.yml` | 官方检查与构建 | 每次 push/PR | PASS：run 47129819181（`90c1b03`），acdev 1.2.3，`acdev check --platform linux` 与 `acdev build` 通过 |
| `integration.yml` | 主机级集成测试（`acdev test`） | 每次 push/PR | PASS：run 47129819221（`90c1b03`），17 tests / 6 files，17 passed，0 failed；运行时依赖见 5.2 |
| `desktop-e2e.yml` | 真实 Dopame 桌面 | 打标签的同仓库 PR、Release 工作流成功后、手动 | 已加入；需先配置 self-hosted runner，尚未在 Actions 执行 |

`desktop-e2e.yml` 的安全边界：fork PR 不进入 runner；同仓库 PR 只有维护者添加 `desktop-e2e` 标签后才执行，标签即审查门。作业只读仓库内容，PR 场景构建当前 checkout 并以 `--package .acde` 测试；Release 工作流成功后用该 tag 的发布产物测试，不用 `release: published`（用 `GITHUB_TOKEN` 创建的 Release 不会触发该事件）。结束上传 `evidence/` 并停止媒体服务。

## 7. 验收状态

| 项目 | 状态 | 依据 |
|---|---|---|
| 完整打包 | PASS | `acdev build` 产物含 311 MB 随包运行依赖 |
| 独立运行（干净 Ubuntu） | PASS | 解压包 `acdev dev --headless` 启动，真实调用 |
| F01 解析媒体 | PASS | 主机级 e2e + 已安装包 API 调用；真实标题与格式列表来自 yt-dlp |
| F02 选择格式、下载与实时进度 | PASS | `formats.e2e.ts` 验证 3 个真实格式、非默认 360p 与进度区间；客户机手动验证进度 17.3%→75.2% |
| F03 音频转 MP3 | PASS | 真实 MP3 文件，ffprobe 确认；客户机内实际播放 |
| F04 历史中打开文件 | PASS | 当前构建（含内置播放器）客户机手动验收：MP4 与 MP3 均在应用内播放，暂停和拖动有效；v0.1.0 的 `openPath` 在客户机内失败，见 5.1 |
| GitHub Actions 自动构建发布 | PASS | run 46870593027，产物已上传 Release |
| v0.1.0 在 Dopame 客户机内安装并启动 | PASS | Release 产物解压安装；会话重启后应用启动，状态行显示随包版本 |
| v0.1.0 客户机内 F01–F03 | PASS | 真实解析；WebM 473,839 字节；MP3 经 ffprobe 确认 |
| v0.1.0 客户机内 F04 | FAIL | Open 交给“浏览器”占位应用，未打开文件；当前构建的内置播放器 PASS |
| 桌面 E2E 自动化（当前构建） | PASS | 连续 3 次，21/21 项通过；真实文件、ffprobe 与播放时间 |
| v0.1.0 发布产物桌面 E2E | FAIL | 4/7 通过；三条 F04 因 v0.1.0 无内置播放器稳定失败 |
| 四项核心功能正式验收记录 | PASS | `docs/core-acceptance.md`：主机 17/17 连续 2 轮，客户机连续 3 次 21/21 |
| 总管操作（语义化界面） | PASS | `acdev inspect` 语义树 + `acdev act` 完成解析与 MP3 下载，见 `docs/evidence/actions-2026-12-03.md` |
| 总管调用（Actions） | PASS | 4 个 Action 真实调用；`bad_args`、进度与取消；5 项测试连续 3 轮通过 |
| 客户机内 Actions 调用 | PASS | 2026-12-05：`acdev action --session vm` 经 system-agent 分发，33 次全部批准；见 `docs/final-acceptance.md` |
| v0.1.1 发布 | 取消 | 按新发布策略不立即发版 |
| CI 主机级集成测试 | PASS | run 47129819221：17 passed，0 failed（acdev 1.2.3） |
| CI 桌面 E2E | BLOCKED | `desktop-e2e.yml` 已加入；self-hosted runner 未注册，仓库权限为 WRITE，需管理员 |

## 8. 未验证事项

- `acdev test --vm` 的桌面端到端测试（停在 `acdevd connect`，受 issue #1 阻塞）。
- 含内置播放器的发布产物在客户机内的完整回归：未发布新版本；当前构建已通过同一适配层的 3 次运行。
- `desktop-e2e.yml` 尚未在 Actions 执行，等待 self-hosted runner 注册。
- 客户机运行时的 Actions 调用：acdevd 0.5.0 不提供 `action` 操作，见 `docs/evidence/actions-2026-12-03.md` 第 6 节。
- 客户机应用商店安装路径：官方文档说明商店仍在开发中，当前分发方式是复制包目录。
