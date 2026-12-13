# UniversalRPGMapper · 本地 RPG 全景地图查看器

一款**开源、免费、全程只读**的本地 RPG 地图全景与世界拓扑查看器。打开任意本机游戏目录，即可自动拼接地图全景、可视化出入口与传送关系、拖拽排布并导出高清全景 PNG，也可切换至单图详情与世界拓扑图。

- **全程只读零侵入**：绝不修改游戏文件、绝不执行游戏 `.exe` 或脚本、绝不写出解包副本。
- **开箱即用**：提供 Windows x64 绿色便携版，解压双击即用，无需安装 Node.js 或外部解包器；支持直接拖入游戏文件夹或 `Game.exe`。
- **全景可读性增强**：自动渲染远景底图、默认折叠纯剧情/空白地图、无损裁切多余留白并绘制静态事件外观（门、宝箱、NPC）。

## 支持引擎一览

| 引擎 / 格式 | 支持版本与特征 | 归档 / 加密支持 |
| --- | --- | --- |
| **RPG Maker MV / MZ** | `data/` 或 `www/data/`、`img/tilesets`、`img/parallaxes`、`img/characters` | 标准 `.rpgmvp` / `.png_` 内存只读解码 |
| **RPG Maker VX Ace / VX / XP** | `Data/*.rvdata2`、`*.rvdata`、`*.rxdata` 与 `Graphics/` | 标准 `Game.rgss3a` / `Game.rgss2a` / `Game.rgssad` 内存只读解码 |
| **RPG Maker 2000 / 2003** | `RPG_RT.lmt`、`RPG_RT.ldb`、`MapXXXX.lmu` 与 `ChipSet/` | 索引色 PNG、XYZ、BMP 内存归一化 |
| **Wolf RPG Editor** | `Data/BasicData/TileSetData.dat`、`Data/MapData/*.mps` | 标准 DXArchive v3/4/5/6/8（`Data.wolf`、`Data/*.wolf`）内存只读读取 |
| **Tiled** | 正交 `.tmj` / `.tmx` 与 `.tsj` / `.tsx`（含外部图块集与对象传送层） | 散落工程目录 |
| **诊断提示（暂不解析）** | 自动识别 Unity、Unreal、Ren'Py、Godot、Cocos Creator 目录并给出说明 | 仅只读诊断提示 |

## 快速下载与使用（面向普通玩家 · GitHub Releases）

**适用于 Windows x64。** 前往本仓库右侧的 **[Releases](../../releases)** 页面下载最新版的 `UniversalRPGMapper-<版本>-win-x64.zip`（同时附带 `SHA256SUMS.txt` 校验文件），无需安装 Node.js、运行命令或单独打开浏览器。

1. 将下载的 `UniversalRPGMapper-<版本>-win-x64.zip` **全部解压** 到游戏目录以外的可写文件夹（例如 `<非游戏目录>\UniversalRPGMapper`）。保留 `resources`、`locales`、DLL 等全部随附文件。不要在压缩包内运行，也不要只复制 EXE。
2. 双击解压目录中的 `UniversalRPGMapper.exe`，窗口先显示内置的《青铃镇物语》。可直接点击出入口试走，按 `F` 回看全图。
3. 从文件资源管理器拖入一个游戏文件夹或该游戏的 `Game.exe`。在窗口任意位置看到「松开鼠标以读取该 RPG 游戏地图」后松开，程序会自动检测并打开地图。拖入程序文件时只取所在目录，不会执行它。
4. 也可点击左上角游戏名称旁的「切换游戏」，选择「浏览文件夹…」，在 Windows 目录选择框中选中游戏根目录。核对检测结果后点「读取游戏地图」。若检测失败，弹窗会列出原因，关闭弹窗即可继续看原项目。
5. 点击「导出全景 PNG」，在系统保存窗口中选游戏目录以外的位置，默认文件名为 `world_atlas.png`。成功后窗口底部会显示完整路径。提示消失后，点击导出按钮右侧的箭头可再次查看保存位置。

**Windows 安全提示**　本版未做商业代码签名。如果 SmartScreen 提示「Windows 已保护你的电脑」，请先核对 Release 附带的 `SHA256SUMS.txt` 确认文件来源可信、未被篡改，再点击「更多信息」→「仍要运行」。来源不明或校验不一致时请取消。

### 0.1.1 的三项全景开关

首次打开工程时默认启用以下显示选项。窗口较窄时，悬停在图标上可看说明。导出全景 PNG 会沿用这三项设置。

| 工具栏 | 效果 |
| --- | --- |
| 隐藏剧情图 | 收起纯事件图、空白图及所有关联路线。数字表示收起的地图总数。再次点击会显示下方的「剧情/事件节点区」。左侧目录始终保留全部地图，点击隐藏的条目可直接进入单图详情。 |
| 裁切空白 | 收紧地图四周未使用的区域，为瓦片、事件和传送落点留一格余量。单图预览跟随这个开关。关闭即可看原始边界。含远景的地图始终显示完整范围。 |
| 事件外观 | 显示 MV/MZ 的门、宝箱、NPC 等静态外观。单图详情的同名开关可独立控制，事件框和传送点仍可单独开关。 |

**为什么有些地图仍然是灰色？** 远景作图的地图现在会自动加载底图，左侧标有「远景图」。有些过场只在运行时显示图片，离线查看器会列出显示图片和传送指令数，不播放剧情。缺失或损坏的背景会在右上角告警。需要查阅所有传送关系时可打开「世界拓扑」。

![合成工程星潮港的远景、长桥和事件外观](docs/images/phase31-atlas.png)

### 便携数据和备份

程序优先在 `UniversalRPGMapper.exe` 同级的 `user-data\` 中保存最近打开的游戏（`recent-projects.json`）、窗口尺寸和最大化状态（`window.json`）、各游戏的全景布局（`layout-*.json`）。若该目录不可写或是目录链接，改用系统用户数据目录，通常为 `%APPDATA%\UniversalRPGMapper\`。导出的 PNG 保存在你选择的位置。

关闭窗口后再复制整个绿色版目录。使用系统用户数据目录时，需另行备份该目录。最近记录包含本机路径，分享软件时请直接发送原始发行 ZIP。移动外部游戏文件夹会改变项目标识，程序会按新目录重新排版。需要保留旧布局时，请保留原游戏路径及其对应的布局文件。

## 开发者指南：从源码运行、打包与自动发版

以下供需要开发、复测、命令行批量导出或自行打包的用户参考。推荐 Windows x64、Node.js 24 LTS（项目要求 Node.js `>= 22.13.0`）。首次安装需要访问 npm 源及 Electron 二进制下载源，或使用已有缓存。以下命令均在**仓库根目录**执行：

```powershell
npm.cmd ci
```

### 桌面端开发、图标生成与自动发版

| 在仓库根目录运行 | 用途 |
| --- | --- |
| `npm.cmd run icons` | 从 `apps/desktop/assets/icon.svg` 重新生成 `icon.ico`（16–256 px）、`icon.png`（512×512）与 `apps/viewer/public/favicon.svg`。 |
| `npm.cmd run desktop:dev` | 构建并启动 Electron 开发窗口，自带演示工程。关闭窗口即可退出。 |
| `npm.cmd run desktop:build` | 执行类型检查，构建浏览器前端及桌面文件至 `apps\desktop\dist\`。 |
| `npm.cmd run desktop:pack` | 重新构建并生成 Windows x64 绿色目录和 ZIP。 |
| `npm.cmd run test:desktop` | 在打包后运行，默认选择最近的发行 ZIP，自动生成独立测试工程。 |

默认产物为 `release\win-unpacked\UniversalRPGMapper.exe` 及其全部配套文件、`release\UniversalRPGMapper-0.1.1-win-x64.zip`。版本号随 `apps/desktop/package.json` 版本变化。若 `release\win-unpacked\user-data\` 已存在，打包器将新产物保存到 `release\build-<时间戳>\` 下，保留原目录和便携数据。

```powershell
npm.cmd run desktop:pack
npm.cmd run test:desktop
```

如需指定某个发行包，可用 `npm.cmd run test:desktop -- '.\release\UniversalRPGMapper-0.1.1-win-x64.zip'`。

#### GitHub Actions 自动化 CI 与打 Tag 发版

- **持续集成（`.github/workflows/ci.yml`）**：每次推送或向 `main` 提交 PR 时，自动在 `windows-latest` 上运行 `npm ci`、`npm run typecheck`、`npm run build`、`npm test` 与 `npm run desktop:build`。
- **一键发布正式版 / 预发布版（`.github/workflows/release-windows.yml`）**：
  1. 同步更新根目录 `package.json`、`apps/desktop/package.json` 版本号与 `CHANGELOG.md` 并提交到 `main`；
  2. 打标签并推送即可触发全自动测试、打包、生成 `SHA256SUMS.txt` 并发布 GitHub Release（含 `-` 的标签如 `v0.2.0-beta.1` 会自动标记为 Prerelease）：
     ```bash
     git tag v0.1.1
     git push origin v0.1.1
     ```
  3. 也可在 GitHub Actions 界面手动运行 **Release Windows Portable**（留空 `release_tag` 仅上传 14 天有效的 Workflow Artifact 供下载演练，不创建公开 Release）。

### 启动浏览器版

安装依赖后构建查看器并生成下文使用的测试工程。

```powershell
npm.cmd run build
npm.cmd run fixtures
```

启动新版服务，打开 [http://127.0.0.1:5181/](http://127.0.0.1:5181/)。保持终端打开，按 Ctrl+C 停止前台进程。

```powershell
npm.cmd run viewer -- ".local\wolf" --port 5181
```

省略目录时，服务优先打开 `.local\demo`。未生成样例时可直接导入本地游戏。也可以在安装后用 `npm.cmd run demo` 一次构建、生成样例并启动。默认端口为 5173。旧服务不会自动载入新适配器。若端口被占用，改用 `--port 0` 并打开终端显示的新地址。

## 导入或切换游戏

1. 点击左上角的文件夹或游戏名称。窄屏先打开左上角菜单。
2. 粘贴游戏根目录，或在 Windows 桌面点击「浏览文件夹…」。按 Enter、点击「检测目录」或离开输入框，核对游戏名、引擎、地图数量、归档和实际目录。
3. 点击「读取游戏地图」。新项目读取成功后自动适配全景，目录、单图与拓扑同步更新。无效路径或整个工程不可读时，原项目保持可用。部分地图或图块损坏时，点击右上角告警查看详情。
4. 再次点击项目卡片，从最近打开列表直接切换，或点「返回初始项目」。每条记录右侧的 × 只移除历史。无需重启服务。

「引擎探测」默认展开，逐行显示五个适配器的匹配情况、可读取的地图数、归档和缺失文件。匹配表示已能列出地图。缺图块时仍可打开，受影响的格子显示占位符。若有多个匹配，顶部显示本次实际选用的引擎。无法访问路径时先修正路径，程序只会对能访问的目录执行探测。

![导入窗口中识别 Wolf 归档并列出五项探测结果](docs/images/wolf-packed.png)

| 类型 | 选择的根目录应包含 | 样例目录（相对仓库根目录） |
| --- | --- | --- |
| MV / MZ | `www\data` 或 `data` 与对应的 `img\tilesets` | `.local\mv`、`.local\mz` |
| VX Ace | `Data\*.rvdata2` 与 Graphics，或 `Game.rgss3a` | `.local\ace-packed` |
| VX | `Data\*.rvdata` 与 Graphics，或 `Game.rgss2a` | `.local\vx-packed` |
| XP | `Data\*.rxdata` 与 Graphics，或 `Game.rgssad` | `.local\xp-packed` |
| 2000 / 2003 | `RPG_RT.lmt`、`RPG_RT.ldb`、`MapXXXX.lmu` 与 `ChipSet\` | `.local\rm2000`、`.local\rm2k` |
| Wolf RPG Editor | `Data\BasicData\TileSetData.dat`、`Data\MapData\*.mps` 和图块，或 `Data.wolf`、`Data\*.wolf` | `.local\wolf`、`.local\wolf-packed` |
| Tiled | 覆盖 TMJ / TMX、外部图块集和纹理的公共目录 | `.local\tiled` |

路径可包含空格、中文、正反斜杠和成对引号。误选 `www\data`、`Data` 或 `maps` 等子目录时会尝试上探，确认识别出的路径即可。选择游戏所在的文件夹，无需选择可执行文件。仅支持本机目录，避免选择整个游戏库。

最近打开最多保留 10 条记录，包含真实路径、标题、引擎和打开时间。桌面版使用上文的便携数据目录，初始项目为内置演示。浏览器版默认使用 `%LOCALAPPDATA%\UniversalRPGMapper\recent-projects.json`，启动时指定的游戏作为本次服务的初始项目。多个标签页共用同一个服务，其他标签页提示版本过期时请刷新。

**Cocos Creator 仅提供诊断。** 检测到其目录结构时，程序会提示尚未支持地图解析。抽查到配置无法按 JSON 读取或 PNG 文件头异常时，还会提示资源可能经过加密或自定义封装。文件损坏也可能导致相同现象。该提示不代表能够解包、解密或绘制 Cocos 原生场景。

## 试用 RPG Maker 2000 / 2003 和 Wolf RPG Editor

运行 `npm.cmd run fixtures` 后，选择上表中的目录。两个版本的《风车谷纪行》分别使用 RPG Maker 2000 和 2003 的数据库。点击风车草甸东边的绿色箭头，从 `(23, 9)` 跳到溪畔小屋的 `(1, 9)`。双击地图进入单图，查看 16 px 格子、动态水面和通行方向。

![风车草甸与溪畔小屋的边界传送](docs/images/rm2k-atlas.png)

《雾港灯会》同时提供散落文件和标准加密的 DXArchive v8 整包。两者打开后，都能从风铃水街 `(17, 7)` 抵达月见庭 `(1, 7)`。全景把去、回两条传送合并为一条双向线。世界拓扑保留两个方向。

![风铃水街与月见庭的边界传送](docs/images/wolf-atlas.png)

Wolf 同名资源优先使用散落文件。标准归档按需读入内存。遇到自定义加密提示时，请检查文件完整性，或选择已有的解包版游戏根目录，确保它下面包含 `Data`。缺少 `Game.dat` 时优先从图块尺寸推断格宽。缺少系统数据库可能使无编号地图的传送无法匹配。动态传送、部分旧版或自定义编码、外部 RTP 及碰撞近似等限制详见[兼容性与验证报告](docs/rm2k-wolf-verification.md)。

## 试用 VX Ace、VX 和 XP

运行 `npm.cmd run fixtures` 后，每个版本同时生成散落目录和加密归档两套样例。可直接打开 `.local\ace-packed`，点击「灯塔海岸」东边的箭头，从 `(15, 6)` 跳转至「潮风栈桥」的 `(1, 6)`。栈桥上方的彩色格专门用于核验自动图块的象限和顺序。

![海灯纪行的两张 VX Ace 地图和双向路线](docs/images/rgss-ace.png)

同名资源优先读取散落文件。标准 RGSSAD v1 / v3 按需在内存中解密，不写出解包目录。未随游戏附带的 RTP 公共图块显示占位符。不会执行 Ruby、游戏脚本或插件。变量指定的传送目标无法静态确定，会保留事件并告警。未声明编码的旧字符串会尝试 UTF-8、Shift-JIS 与 GBK。

## 试走一条路线

在《青铃镇物语》中，悬停青铃镇旅舍门前的青色标记，查看两端的地图名与格坐标。点击后，镜头会从青铃镇 `(13, 5)` 飞到青穗旅舍 `(7, 10)`。点击旅舍的返回图标，可抵达青铃镇 `(13, 6)`。按 `F` 回看全局。

![悬停门口时，仅突出路线与关联地图](docs/images/atlas-hover.png)

## 全景大地图操作

| 任务 | 操作 |
| --- | --- |
| 定位地图 | 按 `/`，输入名称或 ID，用方向键和 Enter 选择。也可点击左侧目录。 |
| 浏览 | 滚轮围绕指针缩放，双指捏合缩放，拖空白处、按住空格拖动或按住中键拖动平移。点击右下角小地图定位，红框表示当前视口。`F` 适配全图，点击比例数值回到 100%。 |
| 查看路线 | 绿色实线代表边界双向通道，青蓝曲线代表室内等双向传送，橙红虚线箭头代表单向传送。点击出入口、连线中部的箭头或左侧路线跳转。单向终点没有返回动作。 |
| 减少干扰 | 默认智能高亮，悬停或单击地图查看直接相连的路线，悬停入口可单独追踪一条路线。也可选全部高亮、仅当前选中、仅跨区主干、隐藏连线。主干包含边界连接和跨地图树根的传送。`Esc` 取消飞行并清除选择。 |
| 微调地图 | 拖动图面或标题，按住 Shift 将地图左上角吸附到本图格网。碰到其他地图或标题时会自动避让。双击图面进入单图详情。 |
| 重排与备份 | 在「布局设置」可导出或导入 `layout.json`。间距默认为 24 px，可调为 0 到 192 px。调整间距和「重新自动排版」都会覆盖手动位置。0 px 时上下两图之间仍保留标题栏。 |
| 下载大图 | 直接点击「导出全景 PNG」，或点旁边的下拉箭头单独选择连线、出入口标记、地图名称。导出的是整个布局，与视口和悬停无关。可在进度条取消。 |

全景使用动画首帧，缩至极小时用编号代替长名称，悬停可读完整名称。导出时保留 40 px 外边距和标题空间。预计超过 16384 px 单边或 4800 万像素时，提示并自动等比缩小。需要某张地图的原始像素或指定动画时刻时，使用单图详情或 CLI。

桌面版按项目自动写入布局文件，重启后重新打开同一游戏即可恢复。浏览器版自动保存到当前浏览器和端口的 `localStorage`，切换浏览器或端口前建议导出文件。新版按引擎和工程真实路径区分，即使两个目录名称相同也不会互用布局。旧服务按工程标题、地图目录、尺寸和传送清单区分，完全相同的副本无法区分。导入时校验工程、编号、尺寸、坐标和标题碰撞，失败保留原布局。

## 检查、导出和浏览

以下以本地生成的 MV 样例为例。使用实际游戏时，将 `$game` 改为含 `www\data` 或 `data` 的游戏根目录。Tiled 请选择能同时覆盖地图、图块集与图片的公共根目录。路径包含空格、中文时保留引号。

```powershell
$game = '.\.local\mv'
npm.cmd run cli -- inspect "$game"
npm.cmd run cli -- export "$game" -o ".\exports\example" --ir --scale 2
npm.cmd run cli -- export "$game" -o ".\exports\frame" --map 1 --time 500
npm.cmd run viewer -- "$game" --port 5174
```

| 选项 | 用途 |
| --- | --- |
| `-o` 或 `--out` | 默认写入当前目录的 exports。禁止选择游戏目录及其子目录。重复导出会替换同名输出，建议每个工程独立目录。 |
| `--scale 1..4` | 默认 1 倍原始像素。2～4 倍采用最近邻整数放大，保留像素边缘。 |
| `--time` | 选择静态动画时刻，单位为毫秒，默认 0。 |
| `--no-sprites` | 关闭事件外观，保留远景、瓦片和全部事件数据。 |
| `--map` | 只输出指定编号的图片及可选 IR，世界图仍覆盖全部地图。 |
| `--ir` | 额外写入每张图的 UnifiedMap JSON。其纹理引用相对于游戏根目录，不包含密钥或解密后的纹理副本。 |

每次批量导出生成 `Map001.png` 等图像及 `world_graph.json`。单图 PNG 保留原始范围，默认包含远景、瓦片和静态事件外观。事件框、传送标注和通行度可在查看器交互显示。世界图包含完整地图目录、全部可静态确定的传送边和告警。退出码 0 表示命令完成，1 表示输入或命令失败，2 表示导出数量不足。占位图会在告警中说明，验收时请检查 warnings。

## 单图详情与世界拓扑

- 在左侧按名称或编号搜索，键盘按 `/` 聚焦，Enter 打开首项。点击目录箭头折叠或展开。
- 滚轮以指针为中心连续缩放，拖动平移，触摸屏可双指缩放。双击或 `F` 适应窗口。点击比例数字恢复 100%。
- 七个开关分别控制底层、上层、阴影、事件外观、通行度、事件框和传送。红色边线表示方向阻挡。事件框颜色分别为 NPC 蓝、宝箱金、触发器紫。
- 点击绿色箭头或标签前往目标。多个目标共用一个入口时可选择。落点居中并显示黄色圆环，左上角返回上次视野。点击底栏的事件数或传送数可打开完整列表。
- 世界拓扑按连通分量布局，箭头标识方向，双向通行显示两端箭头。点击节点直接打开地图。多条同向边在图上合并，在路线列表逐条显示。
- 右上角可暂停动画和下载当前可见美术图层的原尺寸 PNG。交互标记不会写入地图图片。

## 复测命令

```powershell
npm.cmd run build
npm.cmd run fixtures
npm.cmd test
npm.cmd run test:import
npm.cmd run test:atlas
npm.cmd run test:visual
npm.cmd run test:scale
npm.cmd run test:ui
npm.cmd run cli -- export ".local\visual-mz" -o "exports\visual" --ir
npm.cmd run cli -- export ".local\visual-mz" -o "exports\no-sprites" --map 4 --no-sprites
npm.cmd run cli -- export ".local\demo" -o "exports\demo" --scale 2 --ir
npm.cmd run cli -- export ".local\mv" -o "exports\mv" --scale 2 --ir
npm.cmd run cli -- export ".local\mz" -o "exports\mz" --scale 2 --ir
npm.cmd run cli -- export ".local\tiled" -o "exports\tiled" --scale 2 --ir
npm.cmd run cli -- export ".local\ace-packed" -o "exports\rgss\ace" --scale 2 --ir
npm.cmd run cli -- export ".local\vx-packed" -o "exports\rgss\vx" --scale 2 --ir
npm.cmd run cli -- export ".local\xp-packed" -o "exports\rgss\xp" --scale 2 --ir
foreach ($kind in 'rm2000','rm2k','wolf','wolf-packed') {
  npm.cmd run cli -- export ".local\$kind" -o "exports\legacy\$kind" --ir --scale 2
}
```

`npm.cmd test` 会构建前端并生成独立的临时测试目录。它需要 Windows 允许在临时目录内创建目录联接以及本机回环访问。浏览器测试使用已安装的 Chrome 和随机端口，若只有 Edge，在当前终端先执行 `$env:URM_BROWSER='msedge'`。`test:atlas` 可追加已运行的五图演示地址。`test:scale` 动态创建 500 张 TMJ，完成缩放、平移和整图导出后清理测试工程，保留截图及 PNG 到 `.local/screens`。

## 内容与范围

- [0.1.1 远景、剧情过滤、无损裁切与事件外观对比报告](docs/phase31-verification.md)

- [Windows 绿色版验收记录、发行校验值与实测截图](docs/desktop-verification.md)
- [架构、IR、图块与适配器扩展指南](docs/architecture.md)
- [2000 / 2003、Wolf 与导入诊断验收记录](docs/rm2k-wolf-verification.md)
- [热切换与 RGSS 验收记录](docs/import-rgss-verification.md)
- [全景验收结果、性能数据与复测方法](docs/atlas-verification.md)
- [Phase 1 验证报告与已知局限](docs/verification.md)
- [UnifiedProject Schema](packages/core/schema/UnifiedProject.schema.json) 和 [UnifiedMap Schema](packages/core/schema/UnifiedMap.schema.json)
- [测试样例生成器](tests/generate.ts) 只写入本项目的 `.local` 子目录。演示工程《青铃镇物语》使用原创程序化美术，无需游戏运行时。
- [Phase 3 桌面端入口](apps/desktop/src/main.ts) 使用 Electron，复用同一套本地解析服务和查看器。桌面与浏览器服务都只监听 `127.0.0.1`。

导入检测会提示 Unity、Unreal、Ren'Py、Godot 和 Cocos Creator 等目录特征。当前无法直接解析这些引擎的原生构建资源。游戏若另附正交 TMJ / TMX 地图，可选择同时包含地图和纹理的公共目录。

## 开源协议与参与贡献

- 本项目基于 [MIT License](LICENSE) 开源。
- 版本演进记录请见 [CHANGELOG.md](CHANGELOG.md)。
- 欢迎通过 Issue 反馈问题或提交 PR，贡献流程与版权合规要求请见 [CONTRIBUTING.md](CONTRIBUTING.md)。
