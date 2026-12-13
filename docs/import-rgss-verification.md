# 游戏热切换与 RGSS 验收记录

2026-12-14，Windows x64，Node.js 24.20.0，npm 11.19.0。测试使用本机回环服务。浏览器导入测试使用独立的临时历史文件，完成后清理。源码包不带游戏文件、用户配置或本机缓存。

## 快速验收

项目依赖与前端已构建时，在 PowerShell 运行以下命令。首次安装请先参考 [README](../README.md)。

```powershell
Set-Location '<仓库根目录>'
npm.cmd run fixtures
npm.cmd run viewer -- ".local\demo" --port 5180
```

打开 [本地查看器](http://127.0.0.1:5180/)，点击左上角「切换游戏」，依次试用以下目录。检测目录时保留当前项目，点击「读取游戏地图」才会切换。无需关闭命令行。

| 操作 | 已核对的结果 |
| --- | --- |
| 输入带双引号的 `<仓库根目录>/.local/mv/www/data`，按 Enter | 回溯两层到 MV 根目录，显示 2 张图 |
| 在 MV 中将地图间距改为 0，打开单图，再导入 `<仓库根目录>\.local\mz\data` | 回到全景，新工程间距为 24 px，搜索框清空 |
| 在世界拓扑切到 `<仓库根目录>\.local\tiled\maps` | 识别 Tiled，能打开「渡口」单图，图像与 MV 不同 |
| 导入 `<仓库根目录>\.local\ace-packed` | 正确显示 `Game.rgss3a`，2 张地图，1 条双向连线。点击路线飞到「潮风栈桥」(1, 6)，单图为 32 px / 格，拓扑显示 2 条有向传送 |
| 在拓扑中提交不存在的路径 | 弹窗显示错误，关闭后仍是原项目的拓扑 |
| 依次选择 `.local\vx-packed`、`.local\xp-packed`、`.local\ace\Data` | 分别识别 VX、XP、VX Ace。相同标题的散落和打包目录拥有不同的项目标识 |
| 删除 MZ 历史，点 MV 历史，返回初始项目 | MZ 记录移除，MV 间距及坐标完全恢复，初始项目回到五张图的青铃镇 |
| 窄屏 390 × 780，打开侧栏并导入 XP | 输入框、按钮与记录无横向溢出，导入后关闭侧栏 |
| 无初始项目且选择器不可用 | 可手动粘贴并打开工程 |

![桌面导入弹窗](images/import.png)

![VX Ace 两张地图的全景拼接](images/rgss-ace.png)

[查看窄屏导入弹窗](images/import-mobile.png)

## 自动化结果

`npm.cmd run build` 的严格类型检查和 Vite 生产构建通过。`npm.cmd test` 通过 **66/66**，失败、取消、跳过均为 0。

| 用例组 | 通过 | 核验范围 |
| --- | ---: | --- |
| 既有单元和集成测试 | 40 | MV/MZ、Tiled、CLI、Schema、只读边界、桌面宿主、全景排版、裁剪、连线、渲染缓存 |
| [项目切换 HTTP](../tests/project-switch.test.ts) | 7 | 检测与打开分离、路径修正、同 ID 同名纹理隔离、过期版本拒绝、坏目录与全坏网格回退、并发锁、最近十条跨重启持久化、同源限制 |
| [二进制](../tests/rgss-binary.test.ts) | 8 | 数字、引用与循环、IVAR、文本编码、Table、Color、Tone、Rect、归档 v1/v3、坏头、截断、越界与资源覆盖 |
| [资源](../tests/rgss-resources.test.ts) | 5 | 版本判定、混入坏归档、XP 单格与四象限动画、JPEG 和 WebP 图像尺寸 |
| [RGSS 集成](../tests/rgss.test.ts) | 6 | 三代各两种封装、逐文件一致、事件、双向传送、阴影、通行、CLI、像素、全景和只读校验 |

[夹具生成器](../tests/rgss-fixture.ts) 直接写入 Marshal 4.8 和 RGSSAD 测试数据。每代均检查加密归档读出的各文件与散落文件逐字节一致，单图 IR、世界图、全景切片和 CLI PNG 一致，处理前后的源目录清单与 SHA-256 未变化。XP 的 48 种形状使用独立象限表校验，还检查了七个槽位与每行八格的常规图块。

三代归档都执行了 2 倍导出，各得到 2 张 PNG、2 份单图 JSON 和 1 份世界图。每份世界图有 2 条传送，0 条告警。全景排版中第二张图与第一张图水平间距 24 px，出入口格心高度一致，标题和图面无重叠。

| 另行运行的浏览器与压力测试 | 结果 |
| --- | --- |
| `test:import` | Chrome 158.0.8127.108 与 Edge 159.0.4402.55 通过。页面标记在连续切换中保留，检查全景请求的 projectHash 和 version、图像缓存、地图目录、单图、拓扑与布局 |
| `test:atlas` | Chrome 通过。5 图 4 线，双向飞行、悬停、吸附、5 种显示、保存恢复、缩放、导航、全景 4448 × 2168 与超限安全缩放 |
| `test:ui` | Chrome 通过。六类图层开关、事件、跳转、拓扑、下载、窄屏、BrowserQuest 及不支持目录反馈 |
| `test:scale` | 500 图含 60 张孤立地图，1431 条连线。500 个预览全部到达，导出 8289 × 5790 PNG，逐图采样验证 500/500 |

压力测试在 1440 × 930 无头 Chrome 上执行。该次首次呈现 2774 ms，全部预览就绪 5069 ms，全景位图估算 18.8 MiB。缩放和平移各取 120 个 requestAnimationFrame 间隔，P95 分别为 7.2 ms 和 3.7 ms。导出耗时 5076 ms。数据反映此设备及合成工程的测试运行，无法保证其他硬件、浏览器或任意真实游戏的帧率。

## Windows 选择器与真实目录

- 浏览器回归测试注入可控的选择结果，覆盖选择成功、取消、不可用及重复提交。另在 Windows PowerShell STA 中运行实际 WinForms FolderBrowserDialog，预选本地 `.local\ace-packed` 并对测试进程自己的可见窗口自动确认，返回的绝对路径正确。另核验中文及含空格的路径经 UTF-8 JSON 传输。未人工逐级点击系统目录树。
- 对 5180 服务从网页检测 `.local\xp-packed` 成功，显示 XP 和 Game.rgssad，初始演示工程仍保持打开。旧版 5173 后端需要新启动的服务才能使用这些接口。
- 公开 [Dragon Shadow 数据](https://github.com/RonaldoBento/dragonshadow/tree/main/Data) 来自 RonaldoBento 的 [MIT 许可项目](https://github.com/RonaldoBento/dragonshadow/blob/main/LICENSE)。仅取 MapInfos 和两张 VX Ace 散落地图，MAP001 为 50 × 50 格、6 个事件，UNUSED 为 17 × 13 格、8 个事件，均通过 UnifiedMap 校验。由于未取全部地图和纹理，会提示未找到其他地图和图集。这两张图没有固定传送，实际验收范围为二进制、网格和事件解析。三代归档、传送点及图像精度用可控夹具验证。
- 已有 BrowserQuest 工程识别为 Tiled，地图 172 × 314，97 个事件，84 条传送，10 条工程告警。已复测全景、单图和目标 (155, 311) 定位。
- 《乡村狂想曲 v1.7.3.2》为 Electron 打包的 Cocos2d-JS / Cocos Creator 资源。检测和打开均返回 422 与不支持提示，原 BrowserQuest 项目标识保持不变。该游戏目前不能生成地图。

## 复测命令

```powershell
Set-Location '<仓库根目录>'
npm.cmd run build
npm.cmd run fixtures
npm.cmd test
npm.cmd run test:import
npm.cmd run test:atlas
npm.cmd run test:ui
npm.cmd run test:scale
$env:URM_BROWSER='msedge'
npm.cmd run test:import
Remove-Item Env:URM_BROWSER

foreach ($kind in 'ace','vx','xp') {
  npm.cmd run cli -- inspect ".local\$kind-packed"
  npm.cmd run cli -- export ".local\$kind-packed" -o "exports\rgss\$kind" --ir --scale 2
}
```

`test:ui` 仅在本机已有 BrowserQuest 时加跑该工程，另可在命令末尾追加 `-- "游戏目录"` 校验 Cocos 不支持提示。浏览器测试依赖本机安装的 Chrome 或 Edge。归档预算、编码回退、缓存与接口约定见 [架构说明](architecture.md)。
