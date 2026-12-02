# yt-dlp 迁移审计

> 证据标记：**[源码]** 本仓库 `upstream/yt-dlp` 内代码；**[文档]** 官方文档或赛事文档；**[实验]** 本机实际执行结果；**[未验证]** 尚无证据的推断。
>
> 审计日期：2026-12-02。上游固定版本：`2026.11.23`。

## 1. 固定上游版本与提交

| 项 | 值 |
| --- | --- |
| 仓库 | https://github.com/yt-dlp/yt-dlp |
| 子模块路径 | `upstream/yt-dlp` |
| 标签 | `2026.11.23` |
| 提交 | `6f73a8d1664a58cdef8c25f01ffb5ab9cf730408` |
| 提交时间 | 2026-11-23 23:32:37 +0000 |
| 许可证 | Unlicense（public domain）`LICENSE` |
| 第三方许可证 | `THIRD_PARTY_LICENSES.txt`（随官方二进制一起分发） |

**[实验]** `git ls-remote --tags` 确认 `refs/tags/2026.11.23` 指向上述提交；子模块已 checkout 到该标签。

说明：

- 上游源码未做任何修改，`patches/` 尚未建立。
- 本任务列出的 `yt_dlp/main.py`、`yt_dlp/init.py` 在该版本中**不存在**；实际入口是 `yt_dlp/__init__.py` 与 `yt_dlp/__main__.py`。
- 作者署名保留在上游 `pyproject.toml`、`CONTRIBUTORS`、`Maintainers.md` 中；本项目不复制、不改写这些文件。

## 2. 原项目运行原理

### 2.1 启动入口与调用链

- **[源码]** 控制台入口：`pyproject.toml:140-141`，`yt-dlp = "yt_dlp:main"`。
- **[源码]** `python -m yt_dlp`：`yt_dlp/__main__.py` 直接调用 `yt_dlp.main()`。
- **[源码]** `main()`：`yt_dlp/__init__.py:1077`。设置 `IN_CLI`，调用 `_real_main()`，并把异常映射为退出码：`DownloadError`/`CookieLoadError`/`UnsafeExecExpansionError` → 1，参数解析错误 → 2，`KeyboardInterrupt` → 1。
- **[源码]** `_real_main()`：`yt_dlp/__init__.py:964`。设置进程标题（`:965`）、解析参数、构造 `YoutubeDL` 参数、读取 URL 列表并调用 `ydl.download()`。
- **[源码]** 下载主链：`YoutubeDL.download()`（`yt_dlp/YoutubeDL.py:3699`）→ `extract_info()`（`:1673`）→ `process_ie_result()`（`:1906`）→ `process_info()`（`:3332`）→ 选择下载器并下载 → 后处理器。

结论：这是一个**单进程、同步主流程**的 CLI。每个 URL 顺序处理；并发只发生在分片下载和少量线程中。

### 2.2 进程、线程与子进程

- **[源码]** 核心下载流程无线程池、无多进程；分片下载按需使用 `ThreadPoolExecutor`，并发数由 `concurrent_fragment_downloads` 控制（`yt_dlp/downloader/fragment.py:376`；CLI `-N`：`yt_dlp/options.py:1012`）。
- **[源码]** 直播聊天等少量功能使用线程（`yt_dlp/downloader/youtube_live_chat.py`）。
- **[源码]** 子进程只用于外部程序：
  - FFmpeg/FFprobe 后处理与合并（`yt_dlp/postprocessor/ffmpeg.py`）；
  - 外部下载器 `FFmpegFD`（`yt_dlp/downloader/external.py:377`，启动子进程在 `:560`）；
  - `--cookies-from-browser` 调用浏览器/密钥环（`yt_dlp/cookies.py:897`）；
  - 自更新与重启（`yt_dlp/update.py:486`、`:593`）；
  - 可选的 `fribidi` 双向文本处理（`yt_dlp/YoutubeDL.py:727-735`）。
- **[源码]** 没有常驻守护进程，也没有端口监听。进程退出即结束。

### 2.3 输入、输出与进度

- **[源码]** 输入：命令行参数（`yt_dlp/options.py`）、配置文件、stdin（`-a -`）、URL 列表。
- **[源码]** 输出：媒体文件、`.part` 临时文件、`.ytdl` 状态文件、`--write-info-json` 的元数据、归档文件；人类可读日志写 stderr，`-j/--dump-json` 与 `-J/--dump-single-json` 的 JSON 写 stdout（`yt_dlp/options.py:1306`、`:1312`）。
- **[源码]** 进度：
  - CLI 文本进度可用 `--newline`（`yt_dlp/options.py:1328`）和 `--progress-template`（`:1344`）变成可解析输出；
  - Python API 使用 `progress_hooks` 回调（`yt_dlp/YoutubeDL.py:650`、`:963`、`:3307`），回调收到 `status`、`downloaded_bytes`、`total_bytes`、`speed`、`eta`、`filename` 等字段。
- **[源码]** 取消：CLI 依靠信号/终止进程；Python API 有 `DownloadCancelled` 异常路径（`yt_dlp/YoutubeDL.py:3679` 附近）。

### 2.4 网络层

- **[源码]** 请求处理器注册：`yt_dlp/networking/__init__.py:16`（urllib）、`:20`（requests，可选）、`:27`（websockets，可选）、`:34`（curl-cffi，可选）。
- **[源码]** 由 `RequestDirector` 统一选择处理器（`yt_dlp/YoutubeDL.py:4350`）。
- **[源码]** 默认没有代理配置；会读取环境变量/参数中的代理设置。

### 2.5 JavaScript 运行时与 EJS

- **[源码]** 默认 JS 运行时是 `deno`（`yt_dlp/YoutubeDL.py:740`）。
- **[源码]** 支持 `deno`、`node`、`bun`、`quickjs`（`yt_dlp/__init__.py:1100-1103`）。
- **[源码]** EJS 由 Python 包 `yt_dlp_ejs` 提供，属于可选导入（`yt_dlp/dependencies/__init__.py:85`）；默认不允许远程拉取组件（`yt_dlp/YoutubeDL.py:743`）。
- **[源码]** 没有可用 JS 运行时，YouTube 提取器退回无 JS 客户端集合（`yt_dlp/extractor/youtube/_video.py:2983-2987`），部分格式/清晰度可能缺失。
- **[实验]** 官方 `yt-dlp_linux` 二进制内包含 `yt_dlp_ejs`（`strings` 可检索到 `yt_dlp_ejs`），但**不包含**任何 JS 运行时可执行文件。

### 2.6 文件与配置读写

- **[源码]** 默认缓存目录为 `$XDG_CACHE_HOME/yt-dlp` 或 `~/.cache/yt-dlp`（`yt_dlp/cache.py:17-20`）。
- **[源码]** 默认插件目录为 `['default']`（`yt_dlp/globals.py:24`、`yt_dlp/__init__.py:448-449`），会搜索用户插件目录；`YTDLP_NO_PLUGINS` 可禁用（`yt_dlp/plugins.py:197`）。
- **[源码]** 输出路径由 `-o/--output` 与 `-P/--paths` 决定（`yt_dlp/options.py:1397`）；`--no-part` 控制 `.part` 文件（`:1478`）。
- **[源码]** 配置文件可用 `--ignore-config` 跳过（`yt_dlp/options.py:424`）。
- **[源码]** 自更新会替换自身可执行文件（`yt_dlp/update.py:486`）；`--no-update` 可关闭（`yt_dlp/options.py:370`）。

## 3. 运行依赖及必要性

### 3.1 分类

| 类别 | 内容 | 是否核心必需 |
| --- | --- | --- |
| 核心运行时 | CPython ≥ 3.11（`pyproject.toml:18`）；官方二进制内嵌 Python 3.14（`build.yml` 的 `PYTHON_VERSION: '3.14'`） | 是 |
| 核心 Python 依赖 | `brotli`/`brotlicffi`、`certifi`、`charset-normalizer`、`idna`、`mutagen`、`pycryptodomex`、`requests`、`urllib3`、`websockets`、`yt-dlp-ejs==0.8.0`（`bundle/requirements/default.txt`） | 是（官方二进制已内置） |
| Linux 条件依赖 | `cffi`、`cryptography`、`curl-cffi==0.17.0`（CPython）、`jeepney`、`secretstorage`（`bundle/requirements/linux.txt`） | 否；影响部分站点、impersonation、密钥环 cookie |
| FFmpeg / FFprobe | 外部可执行文件，不在 Python 依赖中 | **F03 必需**；合并音视频/转码也必需 |
| EJS | `yt-dlp-ejs` Python 包（内含 JS 脚本） | YouTube 完整支持必需；官方二进制已内置 |
| JavaScript 运行时 | `deno`（默认）/`node`/`bun`/`quickjs` | YouTube 完整支持需要；官方二进制**不带** |
| 系统库/能力 | glibc ≥ 2.17（manylinux2014 构建，`bundle/docker/compose.yml:10`）、`libz`、`libdl`、`libpthread`、可执行 `/tmp`（onefile 解包） | 是 |
| 证书 | `certifi` 内置 CA；也可用系统 CA | 是（官方二进制已内置 certifi） |
| 外部服务 | YouTube 等目标站点网络访问 | 是 |
| 构建/开发依赖 | `hatchling`、`pyinstaller`、`pytest`、`ruff` 等 | 否，不进入运行时 |

### 3.2 官方独立二进制 vs 自带 Python 运行时

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 官方 `yt-dlp_linux`（onefile） | 单文件、官方构建、已内置 Python 3.14 + 全部默认依赖 + EJS；manylinux2014 基线，glibc ≥ 2.17 | 启动时解包到 `/tmp`，首次启动较慢；不包含 FFmpeg/JS 运行时；单文件约 39.3 MB |
| 官方 `yt-dlp_linux.zip`（onedir） | 启动更快、无需 `/tmp` 解包 | 目录文件多，打包和权限处理更复杂 |
| 自带 Python + wheel | 可裁剪依赖 | 需要自带 Python 运行时与 site-packages，体积/维护成本更高，且仍需处理 FFmpeg/EJS |

**结论：优先采用官方 `yt-dlp_linux` 独立二进制。**

**[实验]** 已下载并校验：

- 文件：`yt-dlp_linux`，39.3 MB
- SHA-256：`249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d`（与官方 `SHA2-256SUMS` 一致）
- ELF 64-bit x86-64，动态链接，解释器 `/lib64/ld-linux-x86-64.so.2`，GNU/Linux 3.2.0
- 构建基线：`manylinux2014`（glibc 2.17）

### 3.3 分发许可证

- yt-dlp 本体：Unlicense。
- 官方二进制内置的第三方组件：见 `THIRD_PARTY_LICENSES.txt`，分发时必须保留。
- FFmpeg：许可证取决于构建选项。含 libmp3lame 的静态构建通常涉及 LGPL/GPL 义务；需要选择明确的构建并随包附带许可证与源码获取说明。**[未验证]** 具体选型与合规文本。

## 4. 迁移前后运行假设差异

| 上游假设 | Dopame 运行时实际 | 迁移措施 |
| --- | --- | --- |
| 有可写 `HOME`、`~/.cache`、`~/.config` | 后端环境从零构造，只有 `HOME`/`PATH`/`LANG` 等；工作目录是 `$XDG_DATA_HOME/acde/apps/<id>/`（[文档] `guide/backend.md:89-91`） | 显式传 `--cache-dir`、`--ignore-config`、`--no-plugin-dirs`、`--no-update`，输出路径用绝对路径 |
| FFmpeg 在 `PATH` 中 | 生产环境不保证有 FFmpeg；后端 `PATH` 来自会话 | 随包携带 FFmpeg/FFprobe，并用 `--ffmpeg-location` 指定 |
| 默认 JS 运行时 `deno` 可用 | 目标机不保证安装 deno | 随包 deno，或显式使用 Bun（`--js-runtimes bun:<path>`）**[未验证]** |
| 用户交互式终端，可读 stdin | 页面/后端没有终端 | 全部参数显式传入；禁止交互提示 |
| 进程由用户启动、可长期运行 | 后端随窗口启停，最后窗口关闭后 3 秒被 SIGKILL | 每次请求启动短命子进程；后端负责超时与终止 |
| 可直接写任意路径 | 页面只能通过 `acde:fs` 访问 roots；后端可写自身数据目录 | 下载到 `ACDE_APP_DATA`；需要用户目录时用文件选择器或 Downloads 共享位置 |
| 自更新可用 | 随包二进制不应自更新 | `--no-update`，并避免 `--update-to` |
| 用户插件目录可加载 | 会引入不确定代码 | `--no-plugin-dirs` 或 `YTDLP_NO_PLUGINS=1` |
| 可监听端口/常驻服务 | 后端禁止 TCP 端口，改用 unix socket（[文档] `guide/backend.md:64-70`） | 不引入额外服务；需要状态就放后端内存/文件 |
| 无沙箱限制 | 后端是普通进程，但页面能力受 capabilities 约束 | 原生执行放后端；页面只通过同源 `/api` 调用 |

## 5. 最小迁移架构

```
页面 (index.html + src/)
  ├─ 输入 URL、展示标题/格式、下载按钮、进度、历史
  └─ fetch('/api/...') 同源请求
        │
后端 (server.ts，Bun/Node)
  ├─ POST /api/info      → 启动 yt-dlp --dump-single-json，返回标题与格式
  ├─ POST /api/download  → 启动 yt-dlp 下载，解析进度行，推送 SSE/轮询
  ├─ GET  /api/history   → 读取 ACDE_APP_DATA/history.json
  └─ POST /api/open      → 返回可打开的文件路径/句柄
        │
随包二进制
  ├─ yt-dlp_linux（官方 onefile，Python + EJS 内置）
  ├─ ffmpeg / ffprobe（Linux x86_64 静态构建）
  └─ （可选）deno 或复用 Bun 作为 JS 运行时
        │
文件系统
  └─ ACDE_APP_DATA/downloads/  +  history.json  +  cache/
```

设计要点：

- 后端是唯一执行原生程序的地方；页面不直接 `spawn`。
- 每个任务一个 `yt-dlp` 子进程，任务状态保存在后端内存；后端退出即清理。
- 进度优先用 `--progress-template` + `--newline` 解析；若不够稳定，改用 Python API 的 `progress_hooks`（需要把 yt-dlp 当库嵌入，和独立二进制方案冲突，暂不采用）。
- 历史记录只存元数据和相对路径，不存绝对路径。
- 打开已下载文件有两条路径：
  1. **后端 `xdg-open <绝对路径>`**（首选）。后端本来就能执行子进程，不依赖页面 roots。
  2. 页面 `acde:openPath`（需要 `openFiles` 能力）。它只接受应用 roots 内的文件（[文档] `reference/modules.md:313`）；后端数据目录 `ACDE_APP_DATA` 与页面的 `private` root 不是同一目录，因此需要额外实验确认能否把文件放进 roots。
- 注意：`acde:fs` 的 `fs.openPath` 只对系统应用开放，普通应用调用会得到 `EACCES`（[文档] `reference/modules.md:244`），不能用于本应用。
- 不新增端口、不新增常驻服务。

## 6. 原生程序打包方案

### 6.1 结论

1. **yt-dlp**：随包放入官方 `yt-dlp_linux`（onefile）。记录版本、SHA-256、许可证。
2. **FFmpeg/FFprobe**：随包放入 Linux x86_64 静态构建；优先选择许可证义务更清晰的构建，并附 `LICENSE`/`COPYING` 与源码获取说明。
3. **JS 运行时**：优先复用运行时自带的 Bun（`--js-runtimes bun:<绝对路径>`）；若不可行，再随包 deno。**[未验证]**
4. **许可证**：保留上游 `LICENSE`、`THIRD_PARTY_LICENSES.txt`，以及 FFmpeg/JS 运行时的许可证文本。
5. **权限**：构建产物必须保留可执行位；运行时若丢失，后端首次启动时 `chmod 0755`。

### 6.2 打包位置的限制（重要）

- **[文档/实验]** 当前 acdev `0.1.3` 的 `acde.config.jsonc` 只支持 `backend: { entry, port }`，schema 对 backend 字段 `additionalProperties: false`；文档配置参考中**没有** `backend.files`。
- **[文档]** Star Hunter 选手指南把 `backend.files` 列为需要理解的能力，但本机 acdev 0.1.3 尚不支持，`acdev --help` 也没有 action 调试命令。
- **因此**：把 39 MB 二进制和 FFmpeg 放进安装包，当前只能走以下未验证路径之一：
  1. 放进 `public/`（`public` 默认原样拷贝，`acde.config.jsonc` 的 `public` 字段），由后端首次启动时从同源 URL 下载/复制到 `ACDE_APP_DATA` 并 `chmod`；
  2. 等待支持 `backend.files` 的 acdev 版本，再按官方方式随包；
  3. 构建脚本在 `acdev build` 之后手动把文件放入 `.acde`（会破坏“干净构建”可复现性，不推荐）。

在完成实验前，不把“随包原生程序可用”标记为通过。

## 7. 四项核心需求对应的 CLI 接口

### F01 贴一个网址，列出标题和可选格式

```sh
yt-dlp --dump-single-json --no-playlist --ignore-config --no-warnings URL
# 播放列表：
yt-dlp --dump-single-json --flat-playlist --ignore-config URL
```

- 对应源码：`-j/--dump-json`（`yt_dlp/options.py:1306`）、`-J/--dump-single-json`（`:1312`）、`--flat-playlist`（`:502`）、`--no-playlist`（`:769`）。
- 输出 JSON 中的 `title`、`formats[]`（`format_id`、`ext`、`resolution`、`filesize`/`filesize_approx`、`vcodec`、`acodec`、`tbr`）可直接映射为格式列表。
- `-F` 是给人看的表格，不建议解析。

### F02 选格式下载，进度实时显示

```sh
yt-dlp -f FORMAT_ID \
  -o "$ACDE_APP_DATA/downloads/%(title)s [%(id)s].%(ext)s" \
  --newline \
  --progress-template "download:%(progress.downloaded_bytes)s/%(progress.total_bytes)s|%(progress.speed)s|%(progress.eta)s" \
  --no-playlist --ignore-config --no-update URL
```

- 对应源码：`--progress-template`（`yt_dlp/options.py:1344`）、`--newline`（`:1328`）。
- 后端逐行读取 stdout，按 `download:` 前缀解析；stderr 保留为错误日志。
- 取消：终止子进程；需要区分“用户取消”和“失败”退出码。

### F03 只下载音频存成 MP3

```sh
yt-dlp -x --audio-format mp3 --audio-quality 0 \
  -f ba \
  --ffmpeg-location "$BUNDLE_DIR" \
  -o "$ACDE_APP_DATA/downloads/%(title)s [%(id)s].%(ext)s" \
  --no-playlist --ignore-config URL
```

- 对应源码：`--audio-format`（`yt_dlp/options.py:1620`）、`--ffmpeg-location`（`:1764`）、`FFmpegExtractAudioPP`（`yt_dlp/postprocessor/ffmpeg.py:432`）。
- FFmpeg 的查找顺序：`ffmpeg_location` 参数/选项 → `PATH`（`yt_dlp/postprocessor/ffmpeg.py:105`、`:194`）。必须显式传 `--ffmpeg-location`。

### F04 下载历史里能打开已下载的文件

- yt-dlp 没有对应 CLI。后端在下载完成时记录：
  ```json
  { "id": "...", "title": "...", "path": "downloads/xxx.mp4", "finished_at": "..." }
  ```
- **首选：后端打开**。后端执行 `xdg-open <绝对路径>`（或等价的原生打开命令），不经过页面能力。
  ```js
  spawn('xdg-open', [absolutePath], { detached: true, stdio: 'ignore' }).unref()
  ```
- **备选：页面 `acde:openPath`**（需要 `openFiles` 能力）：
  ```js
  const { openPath } = await import('acde:openPath')
  await openPath(absolutePath)   // 文件必须位于应用 roots 内
  ```
  对应文档：`reference/modules.md:296-313`。普通应用不能使用 `acde:fs` 的 `fs.openPath`（`reference/modules.md:244`）。
- 由于 `ACDE_APP_DATA` 与页面 `private` root 不是同一路径，备选方案需要实验确认；未确认前以 `xdg-open` 为准。

## 8. 尚未验证的假设及阻塞

| # | 假设 | 状态 | 影响 |
| --- | --- | --- | --- |
| 1 | acdev 0.1.3 支持 `actions` 声明与 `acdev action` 调试 | **[实验] 否**：`acdev --help` 无 action/actions 命令；配置 schema 无 `actions` | 总管调用（15 分）无法实现，不能标记通过 |
| 2 | acdev 0.1.3 支持 `backend.files` 随包非 JS 文件 | **[实验] 否**：配置参考与 schema 只有 `backend.entry/port` | 原生程序打包路径未定 |
| 3 | `public/` 中的二进制会进入安装包，并可在运行时执行 | **[未验证]** | 决定 6.2 的方案 1 |
| 4 | 后端在 Dopame 运行时中可执行随包二进制（无沙箱/挂载限制） | **[未验证]** | 核心架构前提 |
| 5 | 官方 `yt-dlp_linux` 在目标 Dopame OS（Linux x86_64）可运行 | **[未验证]** | glibc ≥ 2.17、`/tmp` 可执行、解包权限 |
| 6 | Bun 可作为 yt-dlp 的 JS 运行时（`--js-runtimes bun:<path>`） | **[未验证]** | 决定是否额外打包 deno |
| 7 | FFmpeg 静态构建的许可证与体积可接受 | **[未验证]** | 分发合规与包体积 |
| 8 | CI 会拉取 git 子模块 | **[实验] 否**：`.github/workflows/check.yml` 的 `actions/checkout` 未设置 `submodules: true` | 一旦构建依赖 `upstream/`，CI 会失败；修改 CI 需授权 |
| 9 | 目标网络可访问 YouTube 等站点 | **[未验证]** | 核心功能验收环境 |
| 10 | 下载目录与 `acde:fs` roots 的映射在打包后保持一致 | **[未验证]** | F04 打开文件 |

## 9. 下一阶段最小技术验证的验收条件

按顺序执行，全部通过才进入功能开发：

1. **原生程序随包**：`acdev build` 产物中包含 `yt-dlp_linux`、`ffmpeg`、`ffprobe`；在干净目标环境启动后，后端能报告三者版本。
2. **无宿主依赖**：目标机未安装 Python、FFmpeg、deno；上述版本检查仍通过。
3. **F01 冒烟**：输入一个公开视频 URL，页面显示标题与至少一个格式；JSON 解析无异常。
4. **F02 冒烟**：选择一个格式下载到应用数据目录；进度至少更新 3 次；文件存在且可播放；取消能终止子进程。
5. **F03 冒烟**：同一 URL 生成 MP3；`ffprobe` 确认音频编码为 MP3。
6. **F04 冒烟**：历史记录出现该文件；点击后能打开（`fs.openPath` 或保存选择器）。
7. **工程门禁**：`acdev check --platform linux`、`acdev build`、`bun install --frozen-lockfile`、`acdev doctor` 全部通过；GitHub Actions 绿。
8. **总管调用**：仅在 acdev 支持 `actions` 后实施；在此之前不得标记通过。

## 10. 本轮结论

- 上游已以 git 子模块固定在 `2026.11.23`（`6f73a8d…`），许可证与署名保留。
- 原项目是单进程 CLI，核心依赖与 FFmpeg/EJS/JS 运行时的边界已确认。
- 推荐最小架构：页面 + 同源后端 + 随包 `yt-dlp_linux` + FFmpeg/FFprobe；不引入额外服务。
- 最大阻塞是 acdev 0.1.3 **不支持 `backend.files` 与 `actions`**；随包二进制路径和总管调用必须先解决或等待新版本。
- CI 未拉取子模块，构建一旦依赖 `upstream/` 就会失败；修改 CI 需明确授权。
