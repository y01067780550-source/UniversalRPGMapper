# Phase 1 Windows 验证报告

验证日期为 2026 年 12 月 14 日。环境为 Windows x64、Node.js 24.20.0、npm 11.19.0、TypeScript 5.9.3、Vite 7.3.8、@napi-rs/canvas 1.2.1。下面的结果来自实际执行。

## 结论

- 首次安装成功，使用 Windows 预编译 Canvas。将源码抽出到独立空目录后，使用本机缓存执行 `npm.cmd ci --offline --no-audit --no-fund` 成功安装 41 个包。构建、样例生成、14 项测试、演示图导出再次通过，Map001.png 的 SHA-256 一致。无现成 npm 缓存的设备首次安装仍需网络。
- `npm.cmd run build` 的 TypeScript 严格检查和 Vite 生产构建通过。npm 提示 esbuild 的安装脚本尚未配置 allowScripts，当前系统使用预编译包构建成功。
- `npm.cmd test` 共 14 项通过，0 失败，0 跳过。受限沙箱最初禁止目录联接与回环访问，改在 Windows 正常权限环境执行后，这两项测试均实际通过。
- Chrome 158.0.8127.108 与 Edge 159.0.4402.55 的 Playwright 无头验收通过。两者均在本机测试，未使用远程渲染服务。
- 用户提供的《乡村狂想曲 v1.7.3.2》使用 Electron 和 Cocos2d-JS 构建资源。没有找到 MV/MZ 数据库、独立 TMJ/TMX 或可直接使用的内嵌 Tiled 地图。已验证 CLI 的格式错误退出与 [Web 提示](images/unsupported.png)。**没有从该游戏导出地图，也没有验证其游戏内传送。** 本轮未启动游戏、未写入游戏目录、未增加 Cocos 适配器。真实项目成功路径使用公开的 BrowserQuest Tiled 工程。MV/MZ 使用动态生成的工程，未取得另一份真实 MV/MZ 发行包进行验证。

## 自动化覆盖

| 测试 | 数量 | 验收内容 |
| --- | ---: | --- |
| [core.test.ts](../tests/core.test.ts) | 3 | 注册去重和探测失败隔离、拒绝跨目录及联接写回、Tiled 隐藏对象层、桌面会话启动与关闭、限制 HTTP 方法和来源 |
| [maker.test.ts](../tests/maker.test.ts) | 5 | 两种布局、内存解密、正常 PNG、裁片位置、动画、层序、桌沿、阻挡、201、变量目标、缺图、错误头和插件字段 |
| [tiled.test.ts](../tests/tiled.test.ts) | 3 | TMJ、TMX、TSJ、TSX、翻转、动画、组、负坐标分块、传送、越界资源和异常输入 |
| [integration.test.ts](../tests/integration.test.ts) | 3 | 子进程调用 CLI，逐像素检查 6 张 PNG，校验 3 份世界图和 6 份单图 JSON，对比游戏文件哈希及目录项，验证拒绝写回 |

MV/MZ 形状测试在 24、32、48 px 三种格尺寸下检查 5239 个有效编号的全部动画帧边界，验证 48 种地面、16 种墙、4 种瀑布形状互异。独立像素基准覆盖代表性形状、A1 动画、A2 桌沿、A3/A4、A5 和 B–E、阴影、星标以及 Tiled 翻转。像素基准不使用被测 IR 反推预期。边界遍历与代表性像素对照的验证范围不同，未声称所有形状均与商业引擎截图逐像素比较。

| 子进程 | 时刻 | 倍率 | 逐像素检查 |
| --- | ---: | ---: | ---: |
| MV | 0 ms | 1× | 69120 像素 |
| MZ | 500 ms | 2× | 276480 像素 |
| Tiled | 250 ms | 3× | 3538944 像素，包括 PNG 分带接缝 |
| 合计 | | | **3884544 像素，RGBA 均匹配** |

## 交互验收

[浏览器脚本](../tests/browser.ts) 对每个工程启动一个临时本地服务，执行完关闭。测试会校验页面错误和结果，截图默认写到 .local/screens。以下为验收实拍。

- [青铃镇主图](images/demo.png) 通过目录折叠、搜索、六个图层的像素变化、NPC 悬停与事件详情、滚轮缩放、拖动和复位测试。
- [落点](images/landing.png) 从青铃镇 (13, 5) 点击进入青穗旅舍，验证画布中心为 (7, 10)，黄色圆环可见。返回恢复原图。
- [世界拓扑](images/graph.png) 显示五张地图和八条有向传送，点击节点进入银杏小径，触发 Map002.png 下载。
- [通行度叠加](images/collision.png) 和 [390 px 窄屏](images/mobile.png) 均完成截图检查。窄屏采用桌面浏览器模拟视口，未在实体手机上测试。
- 动态 MV 和 MZ 样例均从图块图鉴传送至侧室，Tiled 从渡口跳至小岛。初检中发现的非整数缩放细线已用原始像素合成缓存修正，相邻传送标签也已避开落点高亮。

## 保留在本工作区的产物

| 目录 | PNG | 传送边 | 告警 | 代表输出 |
| --- | ---: | ---: | ---: | --- |
| `exports/demo` | 5 | 8 | 0 | 青铃镇 2880 × 1920 |
| `exports/mv` | 2 | 2 | 0 | 图块图鉴 768 × 288 |
| `exports/mz` | 2 | 2 | 0 | 图块图鉴 768 × 288 |
| `exports/tiled` | 2 | 2 | 0 | 渡口 1024 × 768 |
| `.local/output/BrowserQuest` | 1 | 84 | 10 | 原尺寸 2752 × 5024 |

前四组以 2× 导出，均含单图 JSON 和 world_graph.json。独立安装复测后的演示主图 SHA-256 为 `819D120567546FB37E8CBD24D8F0D7AF848721544C6A096842B790B0B37E0796`。

## 真实 Tiled 工程

使用 [Mozilla BrowserQuest](https://github.com/mozilla/BrowserQuest) 的原始地图和两张纹理，创作者为 Little Workshop 的 Franck Lecollinet 和 Guillaume Lecollinet。内容遵循 [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)，原说明及许可保留在 .local/BrowserQuest。验收仅使用地图及图集，未运行其游戏代码。生成的地图预览是对这些输入的图层合成，按相同许可保留在本机。原始资源和派生图像均未加入源码包。

| 原始相对路径 | 与仓库一致的 Git blob SHA-1 |
| --- | --- |
| tools/maps/tmx/map.tmx | d8585d63cd0d9ca02b87acd2066448541e36b1a2 |
| client/img/1/tilesheet.png | b9f7707d4239a650a68f513b48f826062c0372fb |
| tools/maps/tmx/mobset.png | 0ebd3d07eeed6e327ea179aada0eea73ebe1c9fa |

读取 172 × 314 格、格宽高均为 16 像素的 TMX。解析隐藏对象层的 13 个宝箱及 84 个同图门，合计 97 个事件。实际操作路线列表，已验证从 (80, 211) 指向 (155, 311) 并定位目标。10 条告警包含 9 个未参与绘制的自定义属性和 1 条 doors 坐标解释提示。该游戏的 c 等属性具有项目专用语义，未验证其运行时碰撞与本工具的通行度一致。

## 本机复测

完整安装、启动、批量和测试命令见 [README](../README.md)。在本工作区，另可使用以下 PowerShell 命令。每条查看器命令在各自终端执行，按 Ctrl+C 结束。

```powershell
Set-Location '<仓库根目录>'
npm.cmd run cli -- export ".local\BrowserQuest" -o ".local\output\BrowserQuest"
npm.cmd run viewer -- ".local\BrowserQuest" --port 5175
```

验证不支持格式的路径时，将以下变量换成这份 Cocos 发行包的实际根目录。`inspect` 预期以 1 退出。常规支持格式的游戏请按 README 的 inspect、export 和 viewer 命令使用。

```powershell
Set-Location '<仓库根目录>'
$cocos = '<本地 Cocos 发行包根目录>'
npm.cmd run cli -- inspect "$cocos"
npm.cmd run test:ui -- "$cocos"
$env:URM_BROWSER='msedge'
npm.cmd run test:ui -- "$cocos"
npm.cmd run viewer -- "$cocos" --port 5176
```

## 限制和待验收项

- 传送收集所有事件页的静态候选，不能推算变量、插件脚本与当前存档条件。事件框提供位置和名称，不绘制运行时角色精灵、插件着色、天气、动态光照或远景图。
- Tiled 支持正交网格，复杂碰撞按格近似。非正交地图、非标准压缩或特殊混合方式会产生告警或占位。只有自包含路径下的 Tiled 源文件和贴图可以直接加载。
- 超大地图受到画布、网格和内存限制，具体上限见 [架构说明](architecture.md)。浏览器定位只涉及地图格坐标。
- 本轮不含桌面安装包。Phase 2 的 Ruby Marshal、归档、LMU 和 Wolf 解析器均未实现。
