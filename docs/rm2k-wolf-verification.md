# RPG Maker 2000 / 2003、Wolf 与导入诊断验证报告

2026 年 12 月 14 日，Windows x64，Node.js 24.20.0，npm 11.19.0，Chrome 158.0.8127.108，Edge 159.0.4402.55。代码位置和数据布局见[架构指南](architecture.md)。

**全仓 100 项自动化测试通过，0 失败、0 取消、0 跳过。** TypeScript 类型检查、Vite 生产构建、浏览器导入、全景、单图、拓扑和 500 图压力测试通过。本次测试覆盖范围内未发现已有功能回归。

## 快速验收

打开 [本机查看器](http://127.0.0.1:5181/)，点左上角「切换游戏」，粘贴目录，按 Enter。检查「引擎探测」五行明细，点「读取游戏地图」。选择下列任一目录后，可以将鼠标放在两图之间的绿色箭头上，再点击跳转。

| 目录（相对仓库根目录） | 预期结果 | 两图的去程 |
| --- | --- | --- |
| `.local\rm2000` | RPG Maker 2000，XYZ + 索引 PNG | 风车草甸 (23, 9) → 溪畔小屋 (1, 9) |
| `.local\rm2k` | RPG Maker 2003，XYZ + BMP | 同上 |
| `.local\wolf` | WOLF RPG Editor，散落文件 | 风铃水街 (17, 7) → 月见庭 (1, 7) |
| `.local\wolf-packed` | WOLF RPG Editor，Data.wolf，DXArchive v8 标准加密 | 同上 |

![标准加密整包的检测面板](images/wolf-packed.png)

[Chrome 和 Edge 自动化](../tests/import-browser.ts)从左上角进入，检查了切换前后页面保持同一份文档、同号地图不串图、热切换后恢复全景、目录数量、缩略图实际就绪、跨项目布局隔离和版本化请求。对两种新引擎分别验证自动排版后两个格心水平对齐，图面间距 24 px，来回两条边合并为一条线。测试按布局和相机计算屏幕格心，移动鼠标检查两端高亮与提示，点击后等候飞行结束，核对 002 落点、单图格宽和世界拓扑的两条有向传送。另测 390 × 780 窄屏、历史、失败回退和空项目启动。系统文件夹选择器使用模拟返回值，实际目录通过路径输入读取。

![风车谷纪行，16 px 图块与双向出入口](images/rm2k-atlas.png)

![雾港灯会，32 px 图块与双向出入口](images/wolf-atlas.png)

## 自动化与导出

| 文件 | 项数 | 检查内容 |
| --- | ---: | --- |
| [rm2k.test.ts](../tests/rm2k.test.ts) | 8 | BER 边界、地图树、两代 ChipSet 和通行、47 种水岸、600 个地形编号、上下层、XYZ/BMP/PNG 逐像素一致、10810 和损坏数据 |
| [wolf.test.ts](../tests/wolf.test.ts) | 9 | 旧版独立编码、16/32/40 px、三层方向和半格象限、0 号格、130 玩家传送、LZ4、整包导出与降级 |
| [wolf-archive.test.ts](../tests/wolf-archive.test.ts) | 12 | DX3/4/5/6/8、免密与常见标准参数、压缩与分段、日文路径、分包优先级、破损、自定义和越界路径 |
| [diagnostics.test.ts](../tests/diagnostics.test.ts) | 5 | 失败隔离、多匹配、缺文件和缺密钥、未支持的引擎、包内资源、散落/整包/分包的 HTTP 内容一致 |
| 既有测试 | 66 | 核心、Schema、MV/MZ、RGSS、Tiled、CLI、HTTP、切换和全景 |

四套原创工程各输出两张 2 倍单图 PNG、两份单图 IR 和一份 `world_graph.json`，每份世界图两条边、零告警。RPG Maker 两图分别为 768 × 512、640 × 512。Wolf 两图分别为 1152 × 832、896 × 832。散落与归档的 Wolf PNG 解码像素完全一致。另从浏览器「导出全景 PNG」下载四份 `world_atlas.png`，检查尺寸和两两一致的 SHA-256。保存在工作区 `exports\legacy\<目录名>\`。

| 浏览器全景 | 尺寸 | SHA-256 |
| --- | --- | --- |
| rm2000 与 rm2k | 808 × 408 | `12cb020b697e9f80408d7c6b8a698e483d3751a2d6c2d003ac43795f293440b2` |
| wolf 与 wolf-packed | 1128 × 568 | `83d3c7bafc29f65011036f6cc160ec8c431441e90dfc3216e487ec3ff65815e7` |

## 独立样本

工程样本仅在本机读取。源码包不含外部游戏资源、解密内容或任何用户游戏。没有运行游戏程序。

| 来源 | 验证结果 |
| --- | --- |
| [EasyRPG TestGame](https://github.com/EasyRPG/TestGame) 2000 | 前 4 图，106 个事件，65 条传送，地图解析与绘制零告警 |
| 同一工程的 2003 版 | 前 4 图，69 个事件，18 条传送，地图解析与绘制零告警 |
| [WodiLib](https://github.com/kameske/WodiLib/tree/master/WodiLib/WodiLib.Test/Resources) | SampleMapA、SampleMapB、Dungeon 三张 MPS，30 个事件，4 条传送。只选取了数据库和地图，未附 Game.dat 和图块。尺寸回退、缺图时保留事件并显示占位符 |
| [Wolf 2.01、2.10、2.20、2.281 整包](https://github.com/Daviid-P/Wolf_RPG_Decompyler/tree/bb8ab8b28084e25387a396ac1de89230c05a91c2/test_wolf) | 四个版本的同一示例。每包 658 个文件，446 张 PNG，4 张地图、31 个事件、5 条传送。共 1784 张 PNG 全部解码，原包 SHA-256 前后一致 |

以上 27 张地图及其工程通过 Ajv 的 IR Schema 校验。EasyRPG 只取两代的前四图和相应资源，工程级会提示其余 LMU 或跨到未下载地图的传送。Chrome 实测两代都可同屏显示各四图。64 位偏移、压缩包和 2.01 独立数据库解码均在内存内完成。

四份 Wolf 实包的对应地图绘制结果一致，每份第一张图有一条半格碰撞折算提示，绘图没有缺图告警。第四张标题地图原本没有图块。Chrome 导入 2.281、Edge 导入 2.01，均能从地图 001 的 (34, 11) 跳到地下城 003 的 (7, 27)。五条有向传送在全景显示四条线，其中 001 与 002 的返回入口距落点三格，按两格阈值保留两个方向。可在运行 `test:import` 前将环境变量 `URM_WOLF_SAMPLE` 指向上述日文样例的游戏根目录，复测这段可选流程。

## 诊断与既有功能

- `/api/project/detect` 与 `/api/project/open` 的正常响应和不匹配目录的 422 响应均保留五项探测明细。已在 5181 实测 2000、2003、Wolf 散落与整包、VX Ace 及用户提供的《乡村狂想曲 v1.7.3.2》。该游戏检测到 Cocos Creator / Cocos2d-JS，返回 422 并说明现阶段无法解析原生构建资源。原项目保持不变，没有从该游戏导出地图。
- 检查了 [Unity 识别](images/diagnostics-unity.png)、Unreal、Ren'Py、Godot、Cocos、非标准 RGSSAD 和 [Wolf 无法解密提示](images/diagnostics-locked.png)。无法区分密钥异常与文件损坏时会同时提醒检查完整性，避免推测包内缺项。散落文件可读时仍允许打开。
- `test:ui` 通过青铃镇、MV、MZ、Tiled 及 BrowserQuest。BrowserQuest 保留 97 个事件、84 条传送和 10 条兼容性告警。验证了 6 个图层、事件、相机、反向导航、拓扑、单图 PNG 与窄屏。
- `test:atlas` 通过五图四线、双向飞行、Shift 拖动、五种连线模式、布局保存与恢复、搜索、小地图、单图与拓扑、4448 × 2168 全景导出、窄屏和超限安全缩放。
- `test:scale` 在本机无头 Chrome、1440 × 930 视口运行。500 张动态生成的 Tiled 地图中 440 张连通、60 张独立，共 1431 条边。首帧 2.813 秒，全部预览 5.068 秒。各采集 120 个动画帧间隔，全景缩放和局部平移的第 95 百分位分别为 14.3 ms、3.7 ms。导出 8289 × 5790 PNG 用时 6.476 秒，校验到全部 500 张图。该测量只代表这台机器、这个测试工程与这次运行。

## 已知范围

- RM2K 标准 C 动画区只有 3000–3149 三组可绘制编号，3150–3999 为保留值。非标准 ChipSet 尺寸、压缩 BMP、缺失的外部 RTP 使用占位符。10830 变量传送不生成虚构目标。
- Wolf 支持常见 DX3、4、5、6、8 的无密钥或公开标准参数，3.10 与 3.173 使用合成归档验证。未覆盖 DX7、Pro、自定义密钥和 3.31 以后的新加密。另测 1.10 旧包可以读取 68 个成员，但文件名内含替换字符，旧版独立编码地图无法正常解析。
- Wolf 五行自动图块使用首帧，半格碰撞按整边近似。无系统数据库又无文件编号时不能可靠推断传送目标。运行时变量、保存位置和精密坐标等指令会跳过并告警。全景只绘制静态可定位的路线。
- 公开格式参考包括 [liblcf](https://github.com/EasyRPG/liblcf/tree/master/src/generated/lcf)、[EasyRPG Tilemap](https://github.com/EasyRPG/Player/blob/master/src/tilemap_layer.cpp)、[WodiLib](https://github.com/kameske/WodiLib)、[wolftrans_py](https://github.com/UserUnknownFactor/wolftrans_py)、[WOLF 地图导出器](https://github.com/Dithree/WOLF-RPG-Map-Exporter) 与 [DXArchive](https://github.com/Sinflower/WolfDec/tree/master/src/WolfDec)。

## 本地复测

```powershell
Set-Location '<仓库根目录>'
npm.cmd ci
npm.cmd run build
npm.cmd run fixtures
npm.cmd test
npm.cmd run test:import
$env:URM_BROWSER = 'msedge'
npm.cmd run test:import
$env:URM_BROWSER = 'chrome'
npm.cmd run test:atlas
npm.cmd run test:ui
npm.cmd run test:scale
foreach ($kind in 'rm2000','rm2k','wolf','wolf-packed') {
  npm.cmd run cli -- inspect ".local\$kind"
  npm.cmd run cli -- export ".local\$kind" -o "exports\legacy\$kind" --ir --scale 2
}
npm.cmd run viewer -- ".local\wolf" --port 5181
```

浏览器回归使用已安装的 Chrome 或 Edge，默认无需下载真实游戏。复测外部项目需另有合法取得的样本。浏览器的全景下载与 CLI 单图导出是两个独立入口。更多操作见 [README](../README.md)。
