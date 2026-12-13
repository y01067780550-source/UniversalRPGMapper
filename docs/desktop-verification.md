# Phase 3 · Windows 绿色版验收记录

2026 年 12 月 14 日，在 Windows 11 专业版 x64（构建 26200）验证 UniversalRPGMapper 0.1.0。开发机使用 Node.js 24.20.0、npm 11.19、Electron 45.7.0、electron-builder 26.18.0、@napi-rs/canvas 1.2.1。此版本没有代码签名，未对外发布。

## 交付物

| 路径（相对项目根目录） | 实测体积 | 用法 |
| --- | ---: | --- |
| `release/UniversalRPGMapper-0.1.0-win-x64.zip` | 169,188,287 字节，161.35 MiB | 分发此文件，解压到游戏目录之外 |
| `release/win-unpacked/` | 414,759,916 字节，395.55 MiB | 保留完整目录，双击其中的 `UniversalRPGMapper.exe` |
| `release/UniversalRPGMapper-0.1.0-win-x64.zip.sha256` | 104 字节 | 核对本次 ZIP，重新构建后请重新计算 |

ZIP 的 SHA-256 为 `BCF9056DE75C87F908C5B897B6DA84246EEF095198E1354A0B6BD1FD3A136A68`。本次 ZIP 内的 101 个文件逐项核对 SHA-256，全部与绿色目录一致。目录体积按文件内容合计，未计入运行后生成的用户数据。

`app.asar` 仅含入口、预加载桥、图标、应用清单、Viewer 静态文件及原生目录索引。原生 Skia 库 `resources/app.asar.unpacked/native/skia.win32-x64-msvc.node` 为 27,715,584 字节，同目录附带 ICU 数据和许可。Electron、Chromium 与打包依赖的许可随包提供。16 张 PNG 均属于内置演示工程。发行包中没有 tests、docs、开发期测试图片、node_modules、用户记录、默认 Electron 示例或独立 Node.js 安装程序。

![桌面端演示工程](images/desktop-demo.png)

## 实测结果

| 检查项 | 结果 |
| --- | --- |
| 构建和全仓库测试 | `npm.cmd run build`、`npm.cmd test` 成功。113 项通过，失败、跳过、取消均为 0。包含 9 项桌面数据测试及 3 项新增 Cocos 专项测试。 |
| 普通启动 | 从绿色目录复制独立副本，启动参数为空，仅保留 Windows 系统目录在子进程 PATH 中。窗口标题显示《青铃镇物语》，本机回环端口 50133 返回 5 张地图，地图 1 的缩略图为有效 PNG，68,539 字节，0 条图像告警。关窗退出码为 0，端口及副本进程均释放。 |
| 开发与打包 | `desktop:dev` 实际启动并打开 5 张演示地图，退出码为 0。`desktop:pack` 通过类型检查、Vite、esbuild、electron-builder，生成目录及 ZIP。使用 npm 锁定的 7-Zip，消除了首次压缩阶段额外下载工具的依赖。 |
| ZIP 验收 | `test:desktop` 从最终 ZIP 解压到含中文和空格的新路径，直接运行包内 EXE。Playwright 检查窗口状态和页面，应用自身负责启动服务。两次端口分别为 60456、59653。演示首屏显示 5 张地图和 4 条连线。页面无 Node.js 的 require，仅暴露 5 个桥接方法。 |
| 单实例与状态 | 最小化后第二次启动，第二进程退出，原窗口恢复。设置 1100 × 720 窗口后最大化并关窗，重启后保持最大化，最近游戏可重新打开，VX Ace 的自定义 0 px 间距保留。两轮关窗分别确认 4 个应用进程退出，原服务地址无法再访问。 |
| 选目录及拖入 | 实际调用 Windows 文件夹选择框，选择 MZ 并打开。通过 Chromium 拖放事件注入磁盘上的 MV 根目录、MZ 的 data、MV 的 www，以及 VX Ace 下不可执行的 Game.exe 占位文件。各次均显示引导，依次发出 detect 和 open，打开 2 张地图、1 条连线。Game.exe 在导入弹窗已打开时拖入。 |
| 保存全景 PNG | 在真实 Windows 保存对话框中指定新文件，MZ 为 632 × 296、13,048 字节，VX Ace 为 976 × 536、62,991 字节。检查 PNG 签名、实际解码尺寸、成功提示与路径。桌面验收测试前后比较所有测试游戏文件名和内容摘要，完全相同。 |
| 诊断和失败回退 | 明文、非 JSON 配置、异常或截断 PNG、独立 assets、跨包抽样、目录链接和混合工程均有测试。向窗口拖入模拟受保护 Cocos 构建，只发 detect，明确提示封装或加密，保留 5 个引擎状态以及当前 VX Ace 地图。 |
| 存储异常 | 单测覆盖不可用的 user-data 路径、目录联接、禁止向已打开的游戏目录保存 PNG、按项目隔离、内置演示迁移、并发保存、写入失败后的恢复、关窗等待队列。 |
| CLI | `cli -- export .local/ace-packed -o <新目录> --ir` 生成 2 个地图 PNG、2 个 IR JSON 和 world_graph.json。提取 2 条传送，0 条告警。 |
| Chrome 回归 | Chrome 158.0.8127.108 的 test:import、test:ui、test:atlas 均通过。覆盖已支持的各引擎、历史和回退、浏览器选择器、单图、全景拖放和跳转、拓扑、移动布局及 4448 × 2168 全景导出。既有 BrowserQuest 样例显示 97 个事件、84 条传送和 10 条原有数据告警，页面测试通过。 |
| 规模测试 | Chrome 的 test:scale 在 1440 × 930 视口使用 500 张合成 TMJ 地图和 1,431 条边。500 个预览均完成，缩放与平移各采样 120 帧。全景 PNG 8289 × 5790，逐图核验 500 张，导出耗时 5.205 秒。这是该机器上的浏览器测量值。 |

[拖放遮罩截图](images/desktop-drop.png) · [Cocos 诊断与当前地图保留截图](images/desktop-diagnostics.png)

## 复测

在仓库根目录的交互式 Windows x64 会话中运行。首次安装和首次获取 Electron 二进制需要可用的下载源或本地缓存。Chrome 测试也可在设置 `$env:URM_BROWSER='msedge'` 后用 Edge 复测。

```powershell
npm.cmd ci
npm.cmd run fixtures
npm.cmd run build
npm.cmd test
npm.cmd run test:import
npm.cmd run test:ui
npm.cmd run test:atlas
npm.cmd run test:scale
npm.cmd run desktop:pack
npm.cmd run test:desktop
Get-FileHash -Algorithm SHA256 -LiteralPath '.\release\UniversalRPGMapper-0.1.0-win-x64.zip'
```

桌面测试脚本默认选择最新发行 ZIP，可通过 `npm.cmd run test:desktop -- '完整的本地 ZIP 路径'` 指定可信的自建包。请保留可见的交互式 Windows 桌面，测试期间不要手动操作对话框。脚本在临时副本中生成工程，使用仅限测试应用进程的 Win32 辅助脚本控制真实系统对话框，截图及导出样本留在 `.local/desktop-check/`。这些脚本不随成品分发。

## 边界

- Cocos Creator 只识别目录和资源异常。设置脚本只查看名称，最多验证 2 个配置和 2 张 PNG 的前 8 字节签名，不解密、不执行脚本。异常特征也可能来自损坏的文件。未实现 Cocos 地图导入。
- 已测 Windows 11 x64。没有在全新虚拟机、其他 Windows 版本或其他 CPU 架构上测试。普通启动排除了开发服务器和 PATH 中的 Node.js，未卸载开发机已有软件。
- 拖放使用 Chromium 的文件拖放事件和真实路径，未用物理鼠标从资源管理器拖动。文件夹及保存对话框通过 Win32 控件自动操作。桌面工程使用合成数据，本轮未运行玩家的游戏。
- 发布时应分发未经运行的原始 ZIP。最近项目使用绝对路径，移动外部游戏后需要重新选择目录。签名和跨机器 SmartScreen 信誉不在本次验收范围内。
