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
| 测试媒体 | 随包 FFmpeg 生成的 6 秒 `testsrc` + 440 Hz 正弦波 MP4（335,660 字节），由本地 HTTP 服务提供 |

## 2. 构建与主机级端到端测试

以下命令在干净 Linux 主机的工作副本中执行：

```sh
acdev check --platform linux
acdev build
acdev test e2e/minimal.e2e.ts --timeout 180000
```

结果：

- `acdev check --platform linux`：`ok: app-yt-dlp-lora-sys, app (acde.config.jsonc)`；`ok: linux (session, desktop, standalone)`。
- `acdev build`：成功。`.acde/web/bin` 共 311 MB：
  - `yt-dlp` 41,184,064 字节
  - `ffmpeg` 142,358,800 字节
  - `ffprobe` 142,133,456 字节
- `acdev test e2e/minimal.e2e.ts`：`1 pass`，9 个断言通过。
  - 健康检查返回随包 yt-dlp 版本 `2026.11.23`，FFmpeg/FFprobe 版本可执行。
  - F01：真实调用 yt-dlp 解析生成的 MP4，页面显示标题 `sample` 与格式列表。
  - F02：真实下载视频，`#message` 显示 `Saved ... .mp4`，下载目录出现大于 1000 字节的 MP4。
  - F03：真实转出 MP3，下载目录出现大于 1000 字节的 MP3；随包 `ffprobe` 返回 `mp3`。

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
| 打开文件后端 | `POST /api/open` | `{ "ok": true, "file": ".../sample [sample].mp4" }` |

结论：解压后的发布包形态可以安装并独立运行，F01–F03 使用真实执行结果。

注意：该压缩包是本地构建，不能冒充 GitHub Actions 的 `v0.1.0` 发布产物；后者见第 5 节。

## 4. Dopame OS 虚拟机与 F04

目标：在真实 Dopame OS 桌面中验证 F04（历史里打开已下载文件，前端 `acde:openPath`）。

实际结果：**BLOCKED**（客户机平台缺陷，非应用缺陷）。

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
- 尝试把构建产物放入客户机 `~/.local/share/acde/packages` 后，应用商店不扫描该目录（“已安装”仍只有系统组件），无法通过官方界面安装并启动应用。
- 没有通过替换 `acdes` 或伪造登录结果绕过该缺陷；这类做法会产生虚假验收结果。

因此 F04 的桌面 `openPath` 行为**未验证**。`/api/open` 的后端契约已验证，但不能替代桌面打开文件的验收。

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
  - 历史 2 条；`POST /api/open` 返回 `{ ok: true }`。

注意：上述运行环境是干净的 Ubuntu 主机，不是 Dopame OS 客户机；客户机内的验收状态见第 6 节。

## 6. 验收状态

| 项目 | 状态 | 依据 |
|---|---|---|
| 完整打包 | PASS | `acdev build` 产物含 311 MB 随包运行依赖 |
| 独立运行（干净 Ubuntu） | PASS | 解压包 `acdev dev --headless` 启动，真实调用 |
| F01 解析媒体 | PASS | 主机级 e2e + 已安装包 API 调用；真实标题与格式列表来自 yt-dlp |
| F02 选择格式、下载与实时进度 | UNVERIFIED | 真实任务 `done`、文件存在且大小正确；尚未验证非默认格式选择与进度数值变化，见第 7 节 |
| F03 音频转 MP3 | PASS | 真实 MP3 文件，ffprobe 确认 |
| F04 历史中打开文件 | BLOCKED | 客户机自动登录缺陷，桌面 openPath 未执行 |
| GitHub Actions 自动构建发布 | PASS | run 46870593027，产物已上传 Release |
| v0.1.0 在干净 Dopame 环境运行 | BLOCKED | 发布产物在干净 Ubuntu 主机安装并运行；Dopame OS 客户机内因自动登录缺陷无法通过官方工具启动应用 |

## 7. 未验证事项

- F02 的非默认格式选择与下载进度数值变化：现有测试只断言下载完成和文件存在，不构成 F02 完整验收。
- 桌面 `acde:openPath` 的实际打开行为。
- `acdev test --vm` 在 Dopame OS 客户机内的完整桌面端到端测试。
- `v0.1.0` 在 Dopame OS 客户机内通过官方工具安装、启动和操作（受客户机自动登录缺陷阻塞）。
- 应用在客户机应用商店中的安装路径（商店不扫描手动放入的包目录）。
