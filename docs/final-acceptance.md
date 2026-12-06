# 最终验收记录：de5e899

本记录是 Star Hunter 千星项目迁移挑战赛的最终验收依据。验收对象是合并后的
`main`（`de5e899`）由 GitHub Actions 构建的完整应用包，安装在 acam-lab 的
隔离 Dopame OS 客户机中，通过系统应用入口启动，连续运行三轮端到端测试。
正式发布 v1.0.0 的产物从 GitHub Release 重新下载并复验，结果见第 8 节。

本地自测结果不代表官方比赛评分。

## 1. 验收对象

| 项 | 值 |
|---|---|
| 源码分支 | `main` |
| 源码提交 | `de5e89953180a998078182e8729d301f2040686a`（PR #4–#7 合并后） |
| 构建工作流 | Check and build，run 47521918243，success |
| 集成测试 | Integration tests，run 47521918193，success |
| Artifact | `package-de5e89953180a998078182e8729d301f2040686a`，id 15932773864，162,491,263 字节 |
| Artifact SHA-256 | `0ffd8d1a9c9ffa5de0671b6b3aa9ae58a8cc3ccb13bb777de7a6490df673f968`（GitHub digest，下载后本地复算一致） |
| 封版提交核对 | `5e5599e`（run 47612094223，zip `0de554c9a2e0f2c90b9315959014b2f9015c57a569c946c7e445f56d2d809b1a`）与 `6352909`（run 47613034370，zip `68d5fc3a849aa2c8f964d10badf3d0bd3692334b537f550648363e8571741294`）的 CI 产物均为 13 个文件，`sha256sum -c package.sha256` 全部 OK |
| 内容一致性 | 文档与发布工作流改动不进入构建产物；封版期间已核对 `de5e899`、`5e5599e`、`6352909` 三次构建，文件内容与验收包一致 |
| 客户机镜像 | `dopameos-20261205T020004Z-x86_64.qcow2`，sha256 `87fbad14fab4232c0da6dd66d7db4ed6bd09543172fd3dfcafb6ce9080f1c295` |
| 宿主 | acam-lab，Ubuntu 24.04.5 LTS，kernel 6.17.0-1033-oem，QEMU 8.2.2，KVM，4 vCPU / 8 GiB |
| acdev | 1.2.3（sdk 1.2.3，contract level 1） |
| 客户机运行时 | Dopame Linux 7.3.5-1-ackernel，acdevd 0.5.0，acdes 0.2.1-ces.7 |
| 安装路径 | `/home/tester/.local/share/acde/packages/ytdlp` |
| 数据目录 | `/home/tester/.local/share/acde/apps/ytdlp` |
| 启动方式 | 结束并重新启动桌面会话后，通过 `acdes open --app ytdlp` 从系统应用入口启动，不使用 `acdev dev` 热加载 |
| 运行进程 | `acdes runtime app ytdlp` 与 `bun --preload …/acde-listen.js …/server.js`；包目录以只读方式挂载，数据目录单独绑定 |
| 测试工具 | `e2e/vm/desktop-vm.mjs`，三轮，`--record` |

安装包完整性按文件校验：宿主解压产物与客户机安装目录都是 13 个文件，
每个文件的 SHA-256 与 `package.sha256` 一致。测试前删除客户机旧安装目录，
避免历史构建的残留文件混入验收对象。

本轮验收使用了 `e2e/vm/desktop-vm.mjs` 的安装清理修复。`e2e/` 不进入构建
产物，因此该修复不改变被测应用包，也不影响上面的包清单。

封版提交的构建产物按内容核对，不按 zip 字节哈希核对：zip 的压缩结果随构建
时间变化，各次构建的 zip SHA-256 不同（`0ffd8d1a…`、`0de554c9…`、
`68d5fc3a…`），但解压后的 13 个文件逐个一致。下载时 GitHub 的 Azure Blob
地址在开发机与 acam-lab 均被连接重置，改用中继主机下载并校验；各次 zip 的
SHA-256 与 GitHub 记录的 digest 一致，文件清单与 `package.sha256` 全部一致。

## 2. 总管 Actions 实现路径

### 2.1 调用入口

总管调用通过官方 CLI 的会话路由发起：

```sh
acdev action ytdlp inspect_media '{"url":"http://10.0.2.2:8100/master.m3u8"}' --session vm
acdev action ytdlp download_media '{"url":"...","formatId":"900"}' --session vm
acdev action ytdlp download_audio  '{"url":"..."}' --session vm
acdev action ytdlp open_download   '{"id":"<jobId>"}' --session vm
```

`--session vm` 让 CLI 把请求交给客户机中已登录桌面会话的管理器，而不是
直接调用 acdevd 的调试接口。返回值包含 `ok`、真实结果与 `untrusted: true`
标记。三轮测试共 33 次分发，全部经 system-agent 审批；正常请求返回真实
结果，非法请求按规范返回 `bad_args` 或 `failed`。

### 2.2 为什么不再使用 acdevd 调试接口

acdevd 0.5.0 的调试接口没有 `action` 操作，早期直接请求它返回
`no op action in a single-app session`，因此当时把客户机内调用标记为
BLOCKED。该结论只对调试接口成立，不代表客户机无法分发 Actions。

官方分发路径不经过 acdevd 的调试接口：桌面会话中的 acdes 管理器把
`app.operate` 请求交给 `system-agent`，由它执行审批并向应用投递操作。
`acdev action --session vm` 正是这条路径的客户端入口，因此无需替换系统
代理、无需模拟分发，也不需要审批绕过。

### 2.3 调用链

1. 测试进程执行 `acdev action <app> <action> <json> --session vm`。
2. acdev 把请求写入客户机会话，acdes 管理器记录
   `the system agent is asked for "app.operate" {"app":"ytdlp","action":...,"risk_kind":"risky"}`。
3. `system-agent` 按审批规则裁定，写入 journald 审计：
   `audit id=... uid=1001 op=app.operate verdict=granted by=rule rule=33`。
4. 应用内注册的 Action 处理函数执行，复用与界面相同的后端业务逻辑，
   返回真实执行结果。
5. CLI 输出 JSON；测试记录进度、文件路径、大小与 SHA-256。

### 2.4 审批证据

审批由客户机开发者模式的规则 33 自动授予，不是在对话框里由人点击批准。
本次验收验证的是官方会话分发路径与开发者模式审批规则；人工交互审批
（需要用户确认的场景）没有验证，也不在本记录结论范围内。

验收窗口（2026-12-05 22:18–22:25）内共 33 次 `app.operate` 请求，全部
`verdict=granted by=rule rule=33`。示例：

```text
12月 05 22:24:58 dopame acdes[46737]: ... the system agent is asked for "app.operate" {"app":"ytdlp","action":"inspect_media","risk_kind":"risky"} (operate-32)
12月 05 22:24:58 dopame acdes-system-agent[403]: ... audit id=a-2026-12-05-000109 request=operate-32 uid=1001 op=app.operate verdict=granted by=rule rule=33
12月 05 22:25:00 dopame acdes[46737]: ... the system agent is asked for "app.operate" {"app":"ytdlp","action":"download_media","risk_kind":"risky"} (operate-33)
12月 05 22:25:00 dopame acdes-system-agent[403]: ... audit id=a-2026-12-05-000110 request=operate-33 uid=1001 op=app.operate verdict=granted by=rule rule=33
```

完整审计见 `docs/evidence/final-2026-12-05/agent-audit.log`。

### 2.5 实际结果

三轮结果一致，下表为每轮的实测值：

| Action | 输入 | 实际结果 |
|---|---|---|
| `inspect_media` | `master.m3u8` | 标题 `master`，2 个格式（3000 · 720p、900 · 360p），`untrusted: true` |
| `download_media` | `master.m3u8`，格式 900 | `master [master] [900].mp4`，970,621 字节，sha256 `5a9a7113…f4d45961`，进度 0→100 |
| `download_audio` | `sample.webm` | `sample [sample] [audio].mp3`，54,621 字节，sha256 `68488e61…0cd87f1a002` |
| `open_download` | 上一步 `jobId` | `kind: video`，`preview: true`，返回播放地址与文件 SHA-256 |
| 参数校验 | 缺少 `url` | `bad_args` |
| 参数校验 | 未知参数 | `bad_args` |
| 参数校验 | 非 http(s) URL | `bad_args` |
| 错误处理 | 未知下载 id | `failed` |
| 取消 | 限速下载中取消 | 进度停在 7%，`job: cancelled`，列出 `.part` 与 `.ytdl` 残留文件 |
| 持久化 | 重启应用后查询历史 | 两条 Action 下载记录仍在 |

## 3. 三轮端到端测试

同一安装包连续三轮，每轮从清空应用数据开始，独立生成截图与
`summary-run<N>.json`。全部通过，未重试、未跳过：

| 轮次 | 结束时间（+08） | core | actions | n01 | extras | online | 合计 |
|---|---|---|---|---|---|---|---|
| 1 | 22:20:38 | 7/7 | 10/10 | 2/2 | 6/6 | 1/1 | 26/26 |
| 2 | 22:22:51 | 7/7 | 10/10 | 2/2 | 6/6 | 1/1 | 26/26 |
| 3 | 22:25:03 | 7/7 | 10/10 | 2/2 | 6/6 | 1/1 | 26/26 |

汇总：78 passed，0 failed，0 blocked；`e2e/vm/desktop-vm.mjs` 退出码 0。
在线媒体 `Big_Buck_Bunny_360_10s_1MB.mp4` 三轮均真实下载成功（991,017
字节，sha256 `77145c94…dfeb32016`），未标记 BLOCKED。

关键实测值（三轮一致）：

- F02：11 个进度采样，0→100%，输出 970,621 字节，ffprobe 640×360。
- F04：MP4 预览（应用内转 WebM）、WebM、MP3 三条历史均在应用内播放，
  `currentTime` 前进约 1.9 秒。
- N01：下载到 41.3% 时中断，应用重启后显示 `Interrupted`，恢复后完成一次，
  输出 970,621 字节，历史只有一条记录。
- N02：标签写入、按标签筛选、重启后标签仍在。
- N03：正常文件校验通过；修改文件与删除文件均被识别。
- N04：CSV 实际写入 `/home/tester/ytdlp-history.csv`，2 行数据，UTF-8 BOM，
  CRLF 行尾。

## 4. 评分对应

| 评分项 | 分值 | 状态 | 依据 |
|---|---|---|---|
| 基础迁移：完整打包、独立运行、功能完整 | 20 | PASS | CI 产物安装后经系统入口启动；F01–F04 三轮全部通过 |
| 总管操作：语义化界面 | 10 | PASS | 全部操作按角色与名称完成，无坐标定位 |
| 总管调用：官方 Actions | 15 | PASS | 4 个 Action 覆盖 F01–F04；33 次分发全部经 system-agent 按开发者模式规则 33 自动批准；参数校验、进度、取消、持久化均有实测。人工交互审批未验证 |
| 新增功能 N01–N04 | 20 | PASS | 每项 5 分，均在三轮内独立验证 |
| 合计（本地自测） | 65 | — | 官方评分以主办方结果为准 |

## 5. 证据索引

持久化副本位于 `docs/evidence/final-2026-12-05/`，共 68 个文件；`evidence.sha256`
记录每个文件的校验值。

| 文件 | 内容 |
|---|---|
| `summary.json` | 三轮汇总：78 passed / 0 failed / 0 blocked |
| `summary-run1.json` … `summary-run3.json` | 每轮逐项结果与实测值 |
| `run.log` | 完整运行日志：产物校验、包清单、宿主环境、安装、会话重启、逐项 PASS |
| `package.sha256` | 解压产物的 13 文件清单 |
| `environment-host.txt` | 宿主 OS、kernel、QEMU、镜像与 disk.base 校验值、acdev 版本 |
| `guest-environment.txt` | 客户机 uname、OS、acdevd/acdes 版本、安装目录清单、下载文件校验与 ffprobe |
| `guest-app-processes.txt` | 应用启动命令与运行进程（应用运行时、Bun 后端、system-agent、acdevd） |
| `agent-audit.log` | system-agent 的 `app.operate` 请求与审批记录 |
| `guest-run.mp4` | 客户机桌面全程录像（492 秒，3,910,435 字节） |
| `run1-*.png` … `run3-*.png` | 每轮 19 张关键界面截图（共 57 张）：F01、F02、F04×3、Actions×4、N01×3、N02×2、N03×2、N04、online、重启 |

截图去重说明：三轮里有两组截图的 SHA-256 相同，均为同一轮内的字节一致，
不是跨轮复用文件。

- `run*-actions-inspect.png` 与 `run*-actions-video.png`：Actions 在后台执行，
  不刷新应用窗口；两张截图记录的是同一窗口状态。Action 的实际结果以
  `summary-run*.json` 与 `agent-audit.log` 为准。
- `run*-n03-changed.png` 与 `run*-n03-missing.png`：校验状态行位于窗口可视
  区域下方，截图未包含该行；`Changed` 与 `File missing` 的判定来自 DOM 文本，
  记录在 `summary-run*.json` 的 N03 结果中。

GitHub Actions artifact 保留 30 天。过期后可按 run 47521918243 从同一提交
重新构建，并用 `package.sha256` 校验产物一致。

## 6. 未验证与阻塞

- 无阻塞项：全部核心功能、总管操作、总管调用与新增功能均已在本记录中
  实际执行。
- 官方 Desktop E2E 工作流在 Release 后触发（run 47615448047），因缺少
  self-hosted `dopame-vm` runner 而排队未执行，状态为 BLOCKED；等价的三轮
  桌面验收已由同一 harness 在 acam-lab 完成，见第 8 节。
- 官方 `acdev test --vm` 在本机仍不可用（停在 `acdevd connect`），验收使用
  独立的 VNC 登录适配层；两者分开报告。
- 官方评分尚未公布，本记录的 65/65 是本地自测结论。
- `docs/evidence/actions-2026-12-03.md` 等历史记录中的 BLOCKED 结论针对
  acdevd 调试接口，已被本记录的会话路由结果取代；历史文件保持原样。

## 7. 版本状态

`CHANGELOG.md` 已将 Unreleased 整理为 `[1.0.0] - 2026-12-06`。经项目负责人
批准，已创建 Tag `v1.0.0` 并发布 GitHub Release。发布产物从 Release 重新
下载、校验并安装到隔离客户机，完成三轮验收（78/78，见第 8 节）。

## 8. 正式发布 v1.0.0 验收

发布对象与源码提交一致，发布包与此前验收包内容逐项一致，并在隔离客户机中
连续三轮通过全部检查。

### 8.1 发布对象

| 项 | 值 |
|---|---|
| Release | https://github.com/0x00-Migration/app-yt-dlp-lora-sys/releases/tag/v1.0.0 |
| 发布时间 | 2026-12-06T05:56:17Z，非草稿、非预发布 |
| Tag | `v1.0.0`，附注标签，对象 `1979bc3bb8f5cb4a5d3711dca561b4528e61b785` |
| 目标提交 | `b22aec12ce81db7b22beda3cc252e7aa8ab2b7a7`（`main` 封版提交） |
| 构建工作流 | Release，run 47615368272，success |
| 产物 | `ytdlp-v1.0.0-linux-x86_64.zip`，159,863,830 字节 |
| 产物 SHA-256 | `1b0848b40f8e322ffe640951f17a1f2826edb496ca0405673b23a17c95edf81a` |
| 校验文件 | `ytdlp-v1.0.0-linux-x86_64.zip.sha256`，96 字节，GitHub digest `a67ceb27ed7dfe6a201baf866161920313d3d80983e5edf1cc0db6917685ce0b` |
| 发布说明 | 取自 `CHANGELOG.md` 的 `[1.0.0]` 段 |

### 8.2 下载、校验与包内容

在 acam-lab 上从 Release 重新下载两个资产，执行 `sha256sum -c` 成功。解压后
共 13 个文件，生成 `package.sha256`。

13 个文件与此前验收包（`de5e899`，`docs/evidence/final-2026-12-05/package.sha256`）
逐项比对：两份清单规范化排序后 `diff` 无差异，即每个文件的路径与 SHA-256 都
相同，不只是文件数量一致。客户机安装目录内重新计算的清单也与该清单一致。

| 文件 | 文件 |
|---|---|
| `package.json` | `web/index.html` |
| `backend/src/package.json` | `web/chunk-t6r3r1n8.js` |
| `backend/src/server.js` | `web/bin/yt-dlp` |
| `backend/src/acde-listen.js` | `web/bin/ffmpeg` |
| `web/licenses/ffmpeg-LICENSE.txt` | `web/bin/ffprobe` |
| `web/licenses/yt-dlp-LICENSE.txt` | `web/bin/SOURCES.md` |
| `web/licenses/yt-dlp-THIRD_PARTY_LICENSES.txt` | |

### 8.3 安装与启动

应用包推送到客户机 `/home/tester/.local/share/acde/packages/ytdlp`，通过系统
应用入口启动：`acdes open --app ytdlp`。每轮从空的应用数据目录开始。客户机
环境：Dopame（内核 7.3.5-1-ackernel，x86_64），acdevd 0.5.0，acdes 0.2.1-ces.7。

### 8.4 三轮结果

| 轮次 | core | actions | n01 | extras | online | 合计 | 失败/阻塞/跳过 |
|---|---|---|---|---|---|---|---|
| run 1 | 7 | 10 | 2 | 6 | 1 | 26 | 0 / 0 / 0 |
| run 2 | 7 | 10 | 2 | 6 | 1 | 26 | 0 / 0 / 0 |
| run 3 | 7 | 10 | 2 | 6 | 1 | 26 | 0 / 0 / 0 |
| 合计 | 21 | 30 | 6 | 18 | 3 | **78 PASS** | **0 / 0 / 0** |

`summary.json` 记录 `passed=78`、`failed=0`、`blocked=0`、`failures=[]`、
`blockedChecks=[]`；五组场景的每项检查全部执行，没有跳过项。

四个 Action 在客户机内经官方会话路由（`acdev action --session vm`）调用，
由 system-agent 审批并写入审计。本次运行审计 `a-2026-12-06-000001` 至
`a-2026-12-06-000033` 共 33 次 `app.operate`，全部
`verdict=granted by=rule rule=33`（开发者模式自动审批，非人工交互审批）。

### 8.5 证据索引

目录 `docs/evidence/release-v1.0.0/` 共 68 个文件，另附 `evidence.sha256`
（69 个条目）；`sha256sum -c` 全部通过，敏感信息扫描无命中。

| 类别 | 文件 |
|---|---|
| 截图 | `run1-*.png` … `run3-*.png` 共 57 张（每轮 19 张） |
| 录像 | `guest-run.mp4`，3,982,360 字节，490.7 秒（三轮全程） |
| 运行日志 | `run.log`（含资产校验、包清单、安装与三轮输出） |
| 三轮结果 | `summary-run1.json`、`summary-run2.json`、`summary-run3.json`、`summary.json` |
| 审批审计 | `agent-audit.log`（33 次 granted） |
| 环境与进程 | `environment-host.txt`、`guest-environment.txt`、`guest-app-processes.txt` |
| 文件校验 | `package.sha256`、`evidence.sha256` |

### 8.6 复现命令

```sh
# 1. 下载并校验发布包
gh release download v1.0.0 -R 0x00-Migration/app-yt-dlp-lora-sys \
  -p 'ytdlp-v1.0.0-linux-x86_64.zip*'
sha256sum -c ytdlp-v1.0.0-linux-x86_64.zip.sha256
unzip -q ytdlp-v1.0.0-linux-x86_64.zip -d package
# 与本记录第 8.2 节的 13 文件清单逐项比对
cp docs/evidence/release-v1.0.0/package.sha256 package/
(cd package && sha256sum -c package.sha256)

# 2. 客户机三轮 E2E（VM 已启动并可达测试媒体服务）
cd <checkout at v1.0.0>
ACDEV_RUNTIME=<acdev runtime> VM_E2E_EVIDENCE=<evidence dir> \
  bun e2e/vm/desktop-vm.mjs --package package --runs 3 --record
```

### 8.7 官方工作流状态

- Release 工作流（run 47615368272）success；本次验收的包即由该工作流产出。
- Release 发布后按 `workflow_run` 触发的官方 Desktop E2E（run 47615448047）
  排队等待 self-hosted `dopame-vm` runner。当前环境没有该 runner，作业未执行，
  状态为 BLOCKED。等价的三轮桌面验收由同一 `e2e/vm/desktop-vm.mjs` 在
  acam-lab 执行，结果见 8.4 与 8.5。
- `main` 封版提交 `b22aec1` 的 Check and build、Integration tests 均 success。
