# 架构和扩展指南

## 三层边界

```text
游戏目录（只读）
  └── AdapterRegistry → IEngineAdapter → 文件读取 / 内存解码 / 归档索引
                 │ listMaps / parseMap      │ loadTilesetAsset
                 ▼                          ▼
        UnifiedProject / UnifiedMap     纹理字节（内存）
                 │                          │
                 └───────┬──────────────────┘
                         ▼
                  通用 drawMap()
                    ├── Node Canvas → 单图 PNG、全景缩略图和高清切片
                    └── 查看器 Canvas → 全景、单图和世界拓扑
                               ├── 浏览器
                               └── Electron 窗口 → preload → 主进程原生能力
```

| 位置 | 职责 |
| --- | --- |
| `packages/core/src/index.ts` | 浏览器安全的类型入口，定义适配器、切片、图层、事件、传送、工程和地图 |
| `packages/core/src/node.ts` | 只读访问、注册与探测、项目会话、逐图扫描及告警汇总 |
| `packages/core/src/viewer.ts` | 项目检测、打开、历史列表及目录选择器的前后端共享类型 |
| `packages/core/src/desktop.ts` | 声明可选的 `window.desktopBridge` 及五项桌面接口 |
| `packages/core/schema/` | 两份可独立校验的 JSON Schema Draft-07，自动化测试用 Ajv 编译并校验实际导出 |
| `packages/adapters/mv-mz/src/` | 目录和数据库、解密、形状枚举、图块和事件解释 |
| `packages/adapters/rgss/src/` | VX Ace、VX 与 XP 的 Ruby Marshal 数据、只读归档、图块和事件解释 |
| `packages/adapters/rm2k/src/` | RPG Maker 2000/2003 的 LCF 数据、索引色图集、动画和事件解释 |
| `packages/adapters/wolf/src/` | WOLF 的 MPS、数据库、DXArchive、图块和事件解释 |
| `packages/cli/src/diagnostics.ts` | 根据注册表与文件证据组织导入诊断，提示缺失文件及未支持的引擎 |
| `packages/cli/src/cocosDiagnostics.ts` | 只读抽查 Cocos Creator 的目录和资源特征，提供诊断提示 |
| `packages/adapters/tiled/src/` | JSON/XML 归一、外部图块集、坐标和翻转、组与对象层 |
| `packages/core/src/draw.ts` | 只消费 IR 及已解码图片，处理裁片、时间、透明度、变换、阴影、可见范围和占位符 |
| `packages/core/src/atlasLayout.ts` | 与引擎无关的全景排版、格网吸附和矩形碰撞 |
| `packages/cli/src/atlasRaster.ts` | 按需渲染缩略图和原像素切片，管理单个项目会话的内存缓存 |
| `packages/cli/src/projectHost.ts` | 管理服务当前项目、候选项目、版本、历史记录及切换互斥 |
| `packages/cli/src/` | 组合适配器、执行 CLI、调度分带 PNG、提供回环 API |
| `apps/viewer/src/` | Vite、原生 TypeScript、Canvas，复用浏览器安全的核心类型与绘图函数 |
| `apps/desktop/src/index.ts` | 复用 CLI 的 `serve`，返回随机回环 URL 和关闭函数 |
| `apps/desktop/src/main.ts`、`preload.ts` | Electron 主窗口、单实例、IPC 调用方校验、原生选择和保存对话框 |
| `apps/desktop/src/portable.ts` | 便携目录探测、拖放路径检查、布局与 PNG 写入保护 |

适配器按 [project.ts](../packages/cli/src/project.ts) 中的注册顺序探测，依次检查 MV/MZ、RGSS、2000/2003、Wolf、Tiled。`AdapterRegistry.probe()` 按序产生探测结果。某一探测器抛错时继续尝试其他适配器，重复 ID 在注册时拒绝。CLI 普通打开取首个命中。导入弹窗收集全部结果，复用探测时建立的索引，从能列出地图的项目中按注册顺序选择首项。混合发行包应选择具体游戏的目录。每次打开会建立新的目录快照，扫描时逐图取得传送关系。原游戏更新后可从查看器重新打开同一目录刷新索引。

每个适配器实现四个必需方法。其余方法提供标题、版本、归档名称、整图占位标记和工程告警。

```ts
interface IEngineAdapter {
  readonly id: string
  detect(gameDir: string): Promise<boolean>
  listMaps(gameDir: string): Promise<MapInfo[]>
  parseMap(gameDir: string, mapId: number): Promise<UnifiedMap>
  loadTilesetAsset(gameDir: string, assetRef: string): Promise<Uint8Array>
  projectName?(gameDir: string): Promise<string>
  engineLabel?(gameDir: string): Promise<string>
  encryptedArchive?(gameDir: string): Promise<string | undefined>
  probeInfo?(gameDir: string): Promise<{ detail?: string; missing?: string[] }>
  isPlaceholder?(map: UnifiedMap): boolean
  warnings?(gameDir: string): Promise<string[]>
}
```

## IR 约定

`UnifiedProject` 同时是 world_graph.json 的根结构。地图目录项保留 id、name、parentId，根节点的 parentId 为 0。传送边保留 sourceMapId、sourceX、sourceY、targetMapId、targetX、targetY。单图还包含尺寸、图层、图块字典、通行、事件和该地图的出边。事件分类为 npc、chest、trigger、transfer、other。

所有地图使用左上角原点和零基格坐标。按 `y * width + x` 取格子。图层、通行数组的长度均为 width × height，会话层检查长度与编号。图层按数组顺序绘制，允许重复的 kind。0 表示空格，非零 ID 指向 tiles 字典。shadow 使用低四位按左上、右上、左下、右下分配的覆盖掩码，颜色为 50% 黑。passability 的 1、2、4、8 表示向下、左、右、上阻挡。判断跨格移动还要检查相邻格反向位。

同一种图块只保存一份帧序列。每帧 duration 单位为毫秒，parts 为有序矩形列表。asset 来自适配器，sx/sy/sw/sh 是纹理像素矩形，dx/dy/dw/dh 是相对当前格左上角的绘制矩形。升层、桌沿、翻转、动画因此可以使用普通裁片和变换表达。图层级可选 offsetX、offsetY 和 opacity。传送关系独立于地图树，两张同父地图不一定互通。

### 地图视觉信息与坐标

[UnifiedMap.schema.json](../packages/core/schema/UnifiedMap.schema.json) 和 [IR 类型](../packages/core/src/index.ts) 允许适配器增量提供 `parallax`、`events[].graphic`、`stats`、`classification`、`contentBounds`。未自行分类的适配器由会话调用 [enrichMap](../packages/core/src/visuals.ts) 补齐。

| 判定次序 | 分类值 | 处理 |
| --- | --- | --- |
| 非阴影图层有非零项 | `playable` | 每层分别计数。即使瓦片透明，仍优先保留这张图。有有效远景时显示远景徽标。 |
| 无瓦片，有已验证远景 | `parallax` | 参与正常拼接，保留全幅。 |
| 无瓦片和有效远景，有事件或传送指令 | `event-only` | 默认从全景隐藏。目录保留入口与指令计数。 |
| 其余 | `empty` | 与纯事件图一起过滤或分区。 |

仅无远景的可玩图生成 `contentBounds`。闭区间覆盖非空格、阴影、事件锚点与出入口，各边保留至多一格。项目扫描完成后 `includeLandings` 补入其他地图的落点，包含被隐藏地图传入的落点。CLI 导出 IR 时先扫描所有传送，再按选择写出。单图预览以原图为坐标系，通过相机平移、可见矩形和通行度索引范围实现裁切。单图下载与离线 PNG 始终使用完整逻辑尺寸。

[drawMap](../packages/core/src/draw.ts) 按远景、瓦片与阴影、事件外观的顺序绘制。调试标记与传送连线由查看器叠加。远景与精灵相对原图原点定位，512 px 切片和离线 PNG 分带均沿用此原点。带 `!` 的远景以原像素绘制并限制在地图范围内。普通远景较小时，循环轴重复铺设，其余不足的轴拉伸填充。保存 `showInEditor` 以记录编辑器设置，预览不依赖该开关。

MV/MZ 的远景和角色分别使用 `img/parallaxes`、`img/characters`，沿用图块的路径检查、大小写归一和 PNG、RPGMVP、PNG_ 内存解码。RGSS 通过既有虚拟文件系统查询 `Graphics/Parallaxes`，支持标准归档及散落文件。适配器按引用缓存校验结果。远景文件上限 96 MiB，单边上限 32767 px，像素上限 67,108,864。损坏、超限或缺图时告警并回退到底色。解码结果超过纹理缓存预算时，同一时间的请求可共享解码结果，完成后不加入常驻缓存。

MV/MZ 的事件外观选择具有 image 的首个无条件页，无此页时选首个有效页。图块事件引用 B–E 裁片。角色表按文件名前缀 `$` 区分单人和八人表，按人物编号、朝向和动作帧取样。`!` 物件底部对齐格底，其他角色上移八分之一格。按脚部位置排序，不执行开关、变量或插件。统计全部页中的 231 和 201 指令，画面不叠加剧情图片。直接传送边按起终点去重，所以指令数可能大于可导航路线数。

## RPG Maker MV/MZ

探测根下 data 或 www/data，优先完整且含地图的布局。MapInfos 提供名称、顺序和父级，缺项按 MapNNN.json 兜底。Tilesets 提供九个图集及标志，System 提供标题、格尺寸和密钥。通过运行时文件名、System 特征及加密后缀判断版本，线索不足或冲突时使用 MV / MZ 共同标签。不会加载执行游戏脚本或插件。

`AssetDecoder` 接收字节和密钥，支持通过构造函数替换。标准 PNG 直接使用。对 .rpgmvp 和 .png_ 校验 16 字节包头，复制有效载荷，以 encryptionKey 对前 16 个字节做 XOR，再校验 PNG 签名和 IHDR。异常头、错密钥、缺失或越界裁片会带来源告警并显示品红棋盘占位符，不把解密纹理写回磁盘。

### 自动图块

1. 令 `k = floor((id - 2048) / 48)`，`shape = (id - 2048) % 48`，`x = k % 8`，`y = floor(k / 8)`。地图已编码形状，直接使用 shape，保留编辑器手工指定的边缘。
2. [shapes.ts](../packages/adapters/mv-mz/src/shapes.ts) 以边界和内角组合生成三张有序表。地面为 47 个边角组合加独立样本，墙体为 4 条边的 16 种组合，瀑布为左右边的 4 种组合。每个表项依次给出左上、右上、左下、右下的半格索引。
3. [tiles.ts](../packages/adapters/mv-mz/src/tiles.ts) 先求图集中整格原点 bx/by，再取 `(2*bx+qx, 2*by+qy)` 乘半格尺寸。48 px 时每片为 24 × 24 px。无效形状不越界读取。

| 图集 | 编号范围 | 原点和规则 |
| --- | --- | --- |
| B–E | 1–1023 | 每张 256 个编号，依次排完左侧 8 × 16 和右侧 8 × 16。0 为空白 |
| A5 | 1536–1663 | 单个 8 × 16 普通图块区，其余保留编号降级 |
| A1 | 2048–2815 | 水面每 500 ms 取 0、1、2、1，瀑布取 0、1、2。k 0/1 为水面，2/3 固定列 6，后续偶数组取水面，奇数组取瀑布 |
| A2 | 2816–4351 | bx=2x，by=3(y−2)。0x80 桌台补底和半片，必要时在下一行补四分之一格桌沿 |
| A3 | 4352–5887 | bx=2x，by=2(y−6)，墙体表 |
| A4 | 5888–8191 | bx=2x，by=ceil(2.5(y−10))，偶数行地面表，奇数行墙体表 |

顺序为 Z0、Z1、阴影、桌沿、Z2、Z3，随后按原顺序绘制带 0x10 的星标图块。通行度由最高的非空非星标图块决定。所有事件页中 201 指令直接指定的目标会去重并生成边。变量指定、插件指令和运行时条件无法完全静态还原，会对可识别的动态指令告警。名称、角色图和对话等用于推断事件分类。

## RPG Maker VX Ace、VX 与 XP

[RgssAdapter](../packages/adapters/rgss/src/index.ts) 共用适配器 ID `rgss`，用 `engineLabel` 区分三代。优先选择同时具有 `MapInfos` 和相同扩展名 `MapNNN` 的版本，其次依次检查实际地图、目录文件和归档后缀。同一优先级内按下表顺序选择，避免无关的损坏归档遮蔽现有地图。

| 版本 | Data 下的扩展名 | 常见归档 | 图集与通行标志 |
| --- | --- | --- | --- |
| VX Ace | `.rvdata2` | `Game.rgss3a`，v3 | `Tilesets` 中的 `tileset_names` 对应 `Graphics/Tilesets`，`flags` 低四位为方向阻挡 |
| VX | `.rvdata` | `Game.rgss2a` 或 `.rgssad`，v1 | 固定读取 `Graphics/System/TileA1` 至 `TileA5` 及 `TileB` 至 `TileE`，用 `System.passages` 的步行阻挡位映射四个方向 |
| XP | `.rxdata` | `Game.rgssad`，v1 | `Tilesets` 提供 `tileset_name`、七个 `autotile_names`、`passages` 与 `priorities` |

### 二进制数据与归档

[marshal.ts](../packages/adapters/rgss/src/marshal.ts) 直接读取 Ruby Marshal 4.8 字节。解析器分开维护符号表与对象表，在填充数组、Hash 和对象前先登记引用，允许共享与循环引用。Hash 映射为 `Map`，普通对象使用空原型，保留 `$class` 标签并去除字段名开头的 `@`。可安全表示的整数使用 `number`，更大的 Bignum 使用 `bigint`。字符串优先使用 IVAR 编码标记。无标记时先尝试 UTF-8，再按假名与首字节特征判断 Shift-JIS 或 GBK。双重合法的旧编码有误判可能。

内置 `Table` 先读五个小端无符号 32 位字段 `dim, xsize, ysize, zsize, total`，核对维度乘积与载荷长度后才分配 `Int16Array`。索引为 `x + xsize * (y + ysize * z)`。`Color`、`Tone` 分别读取四个小端双精度数，`Rect` 读取四个有符号 32 位整数。未知的 `u` 载荷只保留类型名与字节。解析器限制嵌套深度为 256，节点总数为 200 万，不依赖 Ruby，也不执行游戏脚本、类构造器或自定义加载钩子。

[rgssArchive.ts](../packages/adapters/rgss/src/rgssArchive.ts) 把游戏目录与根目录下的标准归档合并为只读索引。只公开 `Data/`、`Graphics/` 和 `Game.ini`，查找时统一路径分隔符、Unicode NFC 和大小写。同一路径优先采用散落文件。归档成员名只作为索引键，拒绝绝对路径、盘符和越界路径，不解包到磁盘。

- v1 从 `0xDEADCAFE` 开始，每读一个长度字段或文件名字节后按 `(key * 7 + 3) mod 2³²` 递推。记录数据起点、长度和当时的密钥副本，跳过文件内容继续索引。
- v3 用文件头中的 seed 计算 `(seed * 9 + 3) mod 2³²`，解码连续文件表，取得每个条目的偏移、长度、独立密钥和名称。两种版本均在读取指定条目时按小端 32 位字异或，处理结尾不足四字节的部分。
- 每次最多检查 32 份归档，单份目录索引最多读取 32 MiB、10 万个条目。单个资源限制 256 MiB，容器可以更大。坏头、越界、文件表重叠等问题会产生归档级告警，其他有效来源仍可使用。

### 图块和传送

三代均按 32 × 32 px 格子渲染。[tiles.ts](../packages/adapters/rgss/src/tiles.ts) 对 VX/Ace 调用共享的 `buildGrid`，启用三个图块平面，象限为 16 × 16 px。Ace 的第四平面仅取低四位阴影，忽略高位区域号。XP 在 `Graphics/Tilesets` 按每行 8 格查找 `id - 384`，编号 48–383 对应 `Graphics/Autotiles` 的七个槽位。每个标准帧为 96 × 128 px，按 `id % 48` 选形状，在 6 列 8 行的半格网格上取四片。也支持高 32 px 的简单条带。横向动画每帧 400 ms，超过 256 帧时仅用首帧。XP 的正优先级装饰按优先级绘制在普通层上方。

事件从 Ruby Hash 或稀疏数组读取，转换后复用 201 指令扫描。固定目标生成传送边，变量目标保留事件并告警。仅解析游戏目录中已有的图块，缺少随游戏分发的 RTP 公共资源时显示占位符。独立的二进制样本见 [rgss-binary.test.ts](../tests/rgss-binary.test.ts)，图像尺寸与版本选择测试见 [rgss-resources.test.ts](../tests/rgss-resources.test.ts)，三代的散落文件、打包文件、CLI 像素和全景集成测试见 [rgss.test.ts](../tests/rgss.test.ts)。

## RPG Maker 2000 / 2003

[`Rm2kAdapter`](../packages/adapters/rm2k/src/index.ts) 使用 ID `rm2k`。[`lcf.ts`](../packages/adapters/rm2k/src/lcf.ts) 实现纯 TypeScript LCF 读取。BER 按高位组在前的顺序拼接每字节的低 7 位，单个整数限制为 32 位。字段为编号、字节长度、内容。记录数组先读记录数，再读各记录 ID 和以零结束的字段序列。未知字段按明确的字节数跳过。文件头、长度、数组数量、格数和事件指令数都有边界检查。

- `LcfMapTree` 用记录 ID、名称、父 ID 和顺序表建立可折叠目录，排除编辑器根和遭遇区域。目录与磁盘文件不一致时告警并按 LMU 文件补齐。优先使用 INI 明示的 Encoding。
- `LcfDataBase` 的 0x14 存放 ChipSet，提取名称、图块名、下层 162 项、上层 144 项通行表及动画设置。通行位在 LCF 中表示允许，在 IR 中取反表示阻挡，结合星标、高位、桥和墙顶计算。
- `LcfMapUnit` 的 1、2、3 为图块集与宽高。0x47、0x48 为行优先的 16 位小端双层格网。0x51 事件表中的各页指令按顺序读取，10810 取前三个参数为地图 ID、X、Y，重复边去重。10830 等运行时位置仅保留事件并提示。

[`images.ts`](../packages/adapters/rm2k/src/images.ts) 只在 ChipSet 目录内查找 480 × 256 图像。调色板 PNG 通过内存 tRNS 块标记索引 0 透明。XYZ1 将 zlib 输出限制为 768 字节 RGB 调色板加 122880 个索引。BMP 处理无压缩 1、4、8、24、32 位和正负高度。XYZ 与 BMP 在内存归一化为 PNG，供两个渲染端共用。

| LMU 编号 | [映射](../packages/adapters/rm2k/src/tiles.ts) |
| --- | --- |
| 0–2999 | A/B 水岸。千位区分三类水域，余数除以 50 的商为四象限深水位，余数为 47 种岸形。水面序列取 0、1、2 或 0、1、2、1。有效水面 0 映射为 IR 65536 |
| 3000–3999 | 标准 C 区实际提供三组，每组 50 个编号，按列取四帧。3150–3999 保留编号走告警占位 |
| 4000–4599 | D 区 12 组，每组 3 × 4 格。将公共形状表的边和内角换算成四个 8 × 8 源片。形状 47、48 取中心，49 取独立样本 |
| 5000–5143、10000–10143 | E/F 下层、上层常规格。按每列区宽 6 格和各区高度换列 |

## Wolf RPG Editor

[`WolfAdapter`](../packages/adapters/wolf/src/index.ts) 使用 ID `wolf`。[`archive.ts`](../packages/adapters/wolf/src/archive.ts) 将游戏根下的 Data.wolf 挂载为 Data，将 Data 下的各个分包挂载为对应子目录。同名散落文件优先。目录名称大小写和斜杠归一化，拒绝越界路径。只读取索引和实际请求的成员。成员字节不写回游戏，HTTP 纹理接口仍受当前会话登记集合限制。

[`dxArchive.ts`](../packages/adapters/wolf/src/dxArchive.ts) 支持 DXArchive v3、4、5、6、8。根据头部版本、偏移位宽、编码和标志选择无密钥或公开的标准版本参数。[解压模块](../packages/adapters/wolf/src/dxCompression.ts) 处理 LZ、Huffman 及只压缩首尾的成员。单包目录最大 32 MiB，单个成员最大 128 MiB。一次索引最多检查 64 个包，虚拟目录最多 100000 个文件。目录循环、越界读、异常压缩长度均产生告警。非标密钥、封装或破损会提示检查文件并改用可读 Data 目录。不会运行游戏、提取程序内密钥或写出解包副本。

1. [数据库](../packages/adapters/wolf/src/database.ts)从 TileSetData.dat 读基础图、自动图槽位和标志，D1 为 15 个槽位，D2/D3 为 31 个。兼容 2.01 的旧版独立编码。标准工程的格宽实际位于 Game.dat。缺失时尝试用基础 PNG 宽除以 8 或自动 PNG 高除以 5 推断，最后回退到 32 px 并告警。
2. 优先按 SysDatabase.dat 地图路径还原原生 ID，以同名 .project 的行名和 MapTree.dat 补上名称及父级。原生 0 号图转换成空闲正整数，传送同步转换。缺失地图表时优先用文件名编号，无编号的地图仅排序分配 ID，不凭次序猜测传送。
3. [MPS 读取](../packages/adapters/wolf/src/map.ts)处理 WOLFM 头、0x67 的 LZ4 块、普通及短地图头、三层列优先矩阵和无图块标记。转换到 IR 行优先数组。遍历事件页与指令，130 的玩家指定形式为 `[-1, x, y, mapId, flags]`，地图号 -1 表示当前地图。过滤 NPC 位移，变量、保存位置或无法确定的精密坐标不生成静态边。
4. [图块映射](../packages/adapters/wolf/src/tiles.ts)按每行 8 格取基础纹理，0 号基础格映射为 IR 100000。原始 100000–199999 代表透明。更高编号按十万位段选择自动槽，末四位是左上、右上、左下、右下在五行图条中的行号，各裁出半格，使用左侧首帧。保留源层次和角色遮挡标志。半格碰撞按同一条边两半均封闭折算为方向阻挡并提示。

## Tiled

- 读取正交 .tmj/.tmx、内嵌图块集、外部 .tsj/.tsx。支持数组、CSV、XML tile 列表和 Base64 原始、zlib、gzip 数据。旧式纯 GID 长列表在内存转成 CSV 后再建 XML 树。禁用 DTD 和外部实体。无限地图按已保存分块的最小包围框平移坐标。
- 图层组累积偏移与透明度，按照文件顺序叠加。首个可见瓦片层默认 ground，后续 upper，可通过 layerKind 指定 ground、auto、upper。GID 清除高位标记后定位 firstgid，先交换归一化横纵坐标，再依次水平、垂直镜像。阻挡方向同步变换。
- 地图 properties 中 mapId 优先，其次从 MapNNN 或数字文件名读取，其余按相对路径自然排序分配未用编号。稳定引用建议显式设置 mapId。可选 parentId 和 name。
- 对象的 type/class 为 npc、chest、trigger、transfer 或 portal。传送通过 targetMapId、targetX、targetY 三个整数属性表达，目的坐标使用格，源对象位置使用像素。旧工程的 doors 层含 x/y 属性时按同图传送解释并提示，chests 层可推断宝箱。两种元数据层即使在编辑器隐藏也会读取，隐藏美术层跳过。
- 通过 blocked、solid、collision、passable=false 或 passability 掩码识别阻挡，复杂形状按格近似。自定义脚本、色键、复杂混合、非正交投影、对象模板和专用物理规则有局限。

## 只读、渲染与服务

适配器通过受限的相对路径读取游戏文件，逻辑路径和 realpath 均须留在游戏目录内。递归枚举不跟随目录链接。完整读取文件及单次范围读取均限制为 256 MiB。[withReadOnlyFile](../packages/core/src/node.ts) 以只读模式打开大文件，回调只拿到文件大小和读取函数，结束或异常时关闭句柄。CLI 在创建输出目录前解析已存在的祖先，拒绝路径或联接落入源目录，先写同目录唯一临时文件再更名。批处理中个别地图失败会继续扫描其他地图并报告失败，单个贴图异常可继续合成。不会原地清空输出目录。

Node 使用带 Windows x64 预编译二进制的 @napi-rs/canvas。按水平分带、可见区域筛选、zlib 连续压缩输出单张 RGBA PNG，带与带之间不会重置地图坐标。CLI 单图输出宽度上限 32767 px。单图网格上限 4194304 格，Tiled 各层合计最多 16777216 格。浏览器对中小地图按原始像素缓存，放大时避免图块边界采样错位。更大的图采用视口裁剪。浏览器下载限制 6400 万像素且单边不超过 32767 px，超出时请使用 CLI 并降低倍率。

[server.ts](../packages/cli/src/server.ts) 只监听 `127.0.0.1`。服务校验 `Host` 与实际监听端口，拒绝不匹配的 `Origin` 和跨站的 `Sec-Fetch-Site`，仅接受 GET 及下表列出的 POST。响应使用 `no-store`、同源资源策略和内容安全策略。浏览器访问本机服务时使用 CLI 输出的地址。该服务信任本机进程，没有账户鉴权，不应代理至公网或局域网。

页面由 Vite 本地构建，无 CDN 依赖。静态路由只允许首页和构建后的资源。GET `/api/project` 返回项目图，`/api/maps/{id}` 返回单图 IR，`/api/asset?ref=...` 仅接受当前会话已读取单图中登记过的纹理。服务没有任意文件下载、向游戏写入或启动游戏的接口。

## 本地导入与热切换

`serve [游戏目录]` 可省略路径。CLI 优先使用显式指定的初始目录，未指定时尝试工作区的 `.local/demo`。没有初始工程或加载失败时，查看器仍可通过左上角入口选择游戏。启动时成功加载的目录单独保存在当前服务的 `initial` 中，移除历史记录不会取消这个快捷入口。

[importGame.ts](../apps/viewer/src/importGame.ts) 处理路径输入、回车和失焦检测、系统选择框及最近记录。路径请求发送 `application/json`，正文上限 64 KiB。检测、打开和移除历史使用形如 `{"dirPath":"D:/Games/Example"}` 的对象。传输类型集中在 [viewer.ts](../packages/core/src/viewer.ts)，项目路径、会话版本与最近记录不作为地图 IR 的字段。

| 方法及路径 | 行为 |
| --- | --- |
| `POST /api/project/detect` | 建立候选目录索引，返回 `ok`、`resolvedPath`、`adapterId`、`engineLabel`、`gameTitle`、`mapCount`、可选 `encryptedArchive` 和 `warnings`。保留活动项目和历史记录 |
| `POST /api/project/open` | 重新检测路径并扫描地图，成功后切换会话。除检测摘要外返回 `version` 和 `projectHash` |
| `GET /api/project/recent` | 返回 `projects`、可用时的 `initial` 与 `activePath`、`pickerSupported` 以及可选的配置告警 |
| `POST /api/project/recent/remove` | 按目录移除最近记录并返回新列表。当前项目和游戏文件保持原样 |
| `POST /api/system/pick-directory` | Windows 交互会话使用系统文件夹选择框。成功时返回 `supported` 和 `dirPath`，用户取消时省略路径，不支持时返回 `supported: false` |

### 诊断响应

对可访问目录，检测和打开接口均返回 `probes` 和 `unsupported`。每个注册项包含 `adapterId`、`engineLabel`、`status`、`detail`、`missing`。状态为 matched（可列图）、partial（有部分文件）、absent（未发现）、blocked（加密或封装异常）、error（读取失败）。可列图的工程也可能缺图集。可选的 `probeInfo()` 能用实际归档索引修正散落文件的提示，前端只显示文本。诊断信息不会写进地图 IR。

可读目录若无可用适配器，HTTP 422 仍返回完整探测结果和简短的 `reason`。未知 Wolf 密钥下不推测包内缺项。Unity 的 `*_Data`、Unreal 项目或 Paks、Ren'Py 脚本或归档、Godot 与 Cocos 等特征仅用于解释，不能触发适配器选择。路径本身不可读时直接返回路径错误。误选 ChipSet、MapData、BasicData、MapChip 等会按目录结构尝试向上定位。

### Cocos Creator 诊断范围

[cocosDiagnostics.ts](../packages/cli/src/cocosDiagnostics.ts) 检查所选目录以及沿 `resources/app/game` 能找到的构建目录，兼容直接选择 `assets`。识别证据包括 `cocos2d-js*.js`、`cocos2d.dll`、`src/settings*.js` 或 `.json`，以及资源包的 `config*.json`、`import`、`native` 组合。程序按目录项枚举，不执行 JS，也不跟随目录链接。

单次诊断最多检查 32 个资源包和 32 个纹理分片目录，优先检查 `main` 与 `resources`。最多各取两个配置和 PNG 样本。配置按 UTF-8 和 JSON 检查，超过 16 MiB 或读取失败时不据此推断加密。PNG 仅读取前 8 字节核对签名。若样本格式异常，提示可能经过加密或自定义封装，文件损坏也可能触发提示。Cocos 诊断不注册适配器，不生成地图 IR，也不尝试恢复自定义封装中的资源。若同一目录另有支持的正交 Tiled 文件，仍由 Tiled 适配器独立判定。

### 目录、选择器和历史

- [project.ts](../packages/cli/src/project.ts) 清理首尾空白和成对引号，统一斜杠，解析真实目录。拒绝控制字符、UNC 路径、磁盘根和普通文件。对 `www/data`、`Data`、`maps`、`Graphics/Tilesets` 等常见选择，结合引擎特征向上查找工程根，自动修正时返回提示。其他目录直接从所选位置探测，避免向上扫描整个游戏库。
- 浏览器模式下，[picker.ts](../packages/cli/src/picker.ts) 用固定 PowerShell 脚本和 WinForms `FolderBrowserDialog`，脚本不拼接请求中的路径。对话框隐藏新建文件夹按钮。非 Windows、CI、SSH 或无交互桌面的环境可粘贴路径。选择框不可用时前端隐藏该按钮。桌面模式通过 IPC 打开 Electron 原生对话框，HTTP 选择器返回不支持。
- [recent.ts](../packages/cli/src/recent.ts) 按目录去重，最多保存 10 条成功打开记录，每条包含 `title`、`engineLabel`、`dirPath` 和 ISO 时间 `lastOpenedAt`。浏览器版 Windows 默认文件为 `%LOCALAPPDATA%\UniversalRPGMapper\recent-projects.json`，其他平台使用 `$XDG_CONFIG_HOME/UniversalRPGMapper/recent-projects.json`。环境变量为空时使用用户目录下的 `.config`。桌面版由宿主注入 `recentFile`。
- 历史文件路径由服务端确定，使用临时文件和重命名更新。写入前核对配置目录与已激活的游戏目录，遇到路径冲突或无写权限时保留本次服务内的记录并告警。配置文件包含本机真实路径，分享调试材料时应移除个人路径。

### 会话提交和缓存隔离

1. [ProjectHost](../packages/cli/src/projectHost.ts) 为每个服务管理一个活动项目。检测、打开、选择目录和移除记录互斥，重复提交返回 409。候选项目建立期间，已有 GET 继续使用原会话。检测只核对目录和元数据，不能保证每张地图都能解析。
2. 动态打开时，服务用新注册表构建 `ProjectSession` 和 `AtlasRaster`，扫描地图尺寸与传送。至少一张图须成功解析，适配器标记的整图占位不计入。若全部失败则返回 422，原项目继续使用。个别坏图或缺失纹理可降级显示。成功后统一替换会话、最近单图、纹理许可集合和全景缓存，旧请求结束后旧缓存可被回收。
3. `projectHash` 与清单的 `projectId` 相同，按引擎 ID 和真实目录计算。每次激活都递增 `version`，重新打开同一路径也会得到新版本。项目资源响应带 `X-URM-Project` 和 `X-URM-Version`。[atlasSource.ts](../apps/viewer/src/atlasSource.ts) 在后续请求中附加这两个值作为查询参数。服务端拒绝显式携带过期标识的请求并返回 409，未带标识的旧客户端读取当前项目。
4. [main.ts](../apps/viewer/src/main.ts) 重新获取项目，作废旧单图加载结果，释放旧全景观察器、待处理图像和位图，清空导航、搜索、命中和画布缓存。重建目录和拓扑后，按当前项目恢复布局或自动排版，并将全景缩放至视口。单图在选择后按需读取。多个标签页共用同一服务时，其他标签页遇到版本冲突需要刷新。

热切换回归用例见 [project-switch.test.ts](../tests/project-switch.test.ts)，覆盖子目录修正、同名资源隔离、失败回退、并发请求、历史持久化和同源校验。浏览器流程见 [import-browser.ts](../tests/import-browser.ts)，通过 `npm.cmd run test:import` 在已构建页面与本地样例上运行。

## World Atlas Canvas

页面入口仍为 `/`，默认打开全景。全景、单图、拓扑在同一页内切换。全景和单图拥有独立相机，进入单图时暂停全景图像队列。全景不需要 CLI 预先导出，命令行的 `world_graph.json` 继续保留全部有向传送。

### 排版、坐标和布局存档

1. [atlasLayout.ts](../packages/core/src/atlasLayout.ts) 接收地图元数据和传送。可见图面左上角为 `(worldX, worldY)`。标题栏占据图面上方 72 个世界像素，参与自动排版、拖拽和布局导入的碰撞检测。格心坐标为 `worldX + (x + 0.5) * tileWidth - offsetX` 和 `worldY + (y + 0.5) * tileHeight - offsetY`。偏移量为裁去的左侧和顶部像素数。悬停先还原偏移再除以格尺寸向下取整。
2. 按传送划分弱连通分量，优先拼接距相反边界均不超过两格的地图。东西边对齐格心 Y，南北边对齐格心 X。对同一位置有竞争时，优先匹配距边缘更近的一对，其次优先父子关系。拼接后整组平移，遇到碰撞或过长的链则另找位置。
3. 对普通门、楼梯和未直接拼接的组，按连通关系广度优先搜索。以出入口对齐位置为候选，将其他地图扩张为原点不可进入的矩形，按横向距离扫描候选列并合并被占用的纵向区间，选欧氏距离最近的可行位置。不同分量分行装箱，仅有同图传送或没有传送的地图按目录顺序排在下方独立区。拖拽复用最近位置搜索，Shift 时只取本图格网点。
4. [atlasModel.ts](../apps/viewer/src/atlasModel.ts) 负责视口换算和布局。文件包含 `version: 1`、`projectId`、`gap` 和 `maps`。可选 `view` 保存三项开关，`alternate` 保留另一种裁切状态的手动排版。每张图保存编号、可见图面原点、像素宽高和偏移。导入上限 4 MiB，校验项目、坐标范围、编号唯一性和完整性、尺寸、偏移与碰撞，不从导入文件提取资源、事件或传送。
5. 浏览器按 `urm.atlas.v1.<projectId>` 保存。新版服务用引擎 ID、零字节和游戏根目录真实路径计算 SHA-256。旧版服务无法读取根路径时用工程类型、标题、地图目录及尺寸、传送清单计算摘要。新版可显式导入匹配的旧版文件，之后按当前目录保存。不会自动从另一个目录恢复布局。

剧情及空白图不参与普通地图的连通分量和装箱宽度计算。自动排版结束后单独放入下方区域。过滤在双向传送配对前进行，任一端隐藏就移除该路线。导航小图、可见计数、路线列表和全景 PNG 使用同一批可见地图。目录、世界拓扑和 `world_graph.json` 继续保留原始关系。

### 传送和交互

[atlasLinks.ts](../apps/viewer/src/atlasLinks.ts) 为起点建立索引，对反向记录的起点和终点分别检查曼哈顿距离 ≤ 2。先配对最接近的候选，密集门区可重新分配已配对的记录。每条记录最多用一次。双向线共享一条桥，实际跳转沿用所选方向的原始格坐标。当返程口与去程落点在屏幕上相距超过 24 px 时补画返程格。单向终点只作提示。同格或邻格的命中优先选择最近端点，同位置优先能出发的入口。

边界双向为绿色直线，内部双向为青蓝三次贝塞尔，单向统一为橙红虚线。弧线控制点受整个布局范围约束，镜头平移不改变弯曲方向。智能高亮默认线条透明度为 18%。主干的定义是边界相邻或跨目录树根。地图缺失和位置越界的路线保留在原始项目中，跳过全景绘制并告警。

[atlasView.ts](../apps/viewer/src/atlasView.ts) 使用视口大小的 Canvas，按需请求动画帧。按地图矩形、线段或曲线控制点包围盒剔除视野外内容。两端都在屏幕外但穿过视口的连接仍会绘制。传送时对镜头中心平滑插值、比例按指数插值，时长 520 ms，系统偏好减少动画时直接定位。小地图仅复用缓存，红框可反向定位。

### 图像接口和预算

新版 `/api/project` 响应头带有 `X-URM-Atlas: 1`，表示以下同源只读接口可用。兼容旧预览时，[atlasSource.ts](../apps/viewer/src/atlasSource.ts) 使用原有项目、地图、纹理接口，在浏览器中顺序绘制所需尺寸，保留最近一张图的源数据。该模式适合小型项目。

| GET 路径 | 输出 |
| --- | --- |
| `/api/atlas` | 项目标识、地图尺寸、分类、统计、有效远景标志和裁切边界，不含网格、原图或文件系统路径 |
| `/api/atlas/{id}/thumb.png?size=384` | 保持比例的首帧缩略图，长边上限可选 128、384 或 1024，不放大源图 |
| `/api/atlas/{id}/tile.png?x=0&y=0` | 原图像素，按 512 × 512 分片，索引从零开始，边缘裁去超出部分 |

两种 PNG 请求都支持 `trim=1` 和 `sprites=0`。省略时返回全幅且绘制事件外观。裁切时切片索引从可见区域左上角开始。服务端缓存键包含显示参数与原图像素矩形，前端也按不同请求 URL 分开缓存。

服务端用一次扫描收集尺寸和项目传送。每个会话限制为 2 个绘图任务及 64 个等待任务，相同请求共用结果。IR、原始纹理、已编码 PNG 的 LRU 分别按约 32、96、48 MiB 限额管理。纹理失败或个别地图损坏时使用告警及占位图。响应头只给出有限长度的告警摘要。

[atlasImages.ts](../apps/viewer/src/atlasImages.ts) 同时最多请求 5 张图，缓存最多 3200 万像素及 1500 项，淘汰时关闭位图。按屏幕像素密度和可见图数选择缩略级别。相机移动时先复用预览，静止后按需取视口内高清切片。以上预算只约束对应缓存，进程、浏览器和显存的实际总用量还包含运行时数据。

### 全景导出

[atlasArt.ts](../apps/viewer/src/atlasArt.ts) 从点击时的布局快照合成 `world_atlas.png`，按全局范围加四周各 40 px。缩放比例取 1、两边各自的 16384 px 限制和总面积 4800 万像素限制中的最小值。超限时显示预计尺寸。按地图逐张绘制，同图最多并行读取 4 块，写入后释放位图，最后绘制勾选的标注。导出始终采用静态首帧，忽略浏览中的视口、高亮和隐藏连线模式。布局尺寸不因取消勾选地图名称而变化。单图 CLI 仍使用原分带编码路径。

## Phase 3 · Windows 桌面端

### 启动与关闭

[Electron 主进程](../apps/desktop/src/main.ts) 设置应用数据目录，申请单实例锁。重复启动会唤起已有窗口。启动时以随包附带的《青铃镇物语》作为初始工程，在同一进程调用 [createDesktopSession](../apps/desktop/src/index.ts)。它把端口 `0` 交给现有的 `serve`，直接读取系统分配的 `127.0.0.1` 端口。窗口只加载本次会话 URL。游戏扫描、缓存、切图和导入错误处理沿用同一个 `ProjectHost`，不依赖命令行子进程和固定端口。

窗口关闭时将正常尺寸和最大化状态保存到 `window.json`，下次启动按显示器工作区约束尺寸。退出时关闭 HTTP 服务及其连接，等待已提交的写入队列结束。窗口快捷键包括 `F5` 或 `Ctrl+R` 刷新、`Ctrl++` / `Ctrl+-` 调整界面比例、`Ctrl+0` 复位、`F12` 或 `Ctrl+Shift+I` 切换开发者工具。地图缩放仍使用查看器自己的相机。

### 进程边界与交互

渲染进程使用沙箱、上下文隔离和 Web 安全策略，关闭 Node 集成和 webview。主进程阻止页面导航、重定向、新窗口和权限请求。[preload](../apps/desktop/src/preload.ts) 通过 `contextBridge` 暴露 [DesktopBridge](../packages/core/src/desktop.ts) 定义的五项方法。每次 IPC 均校验发送窗口、主框架和当前会话的完整 URL。页面无法藉由该接口任意调用 IPC 或指定任意路径读写文件。原生目录选择与 PNG 保存窗口互斥。

| 页面方法 | IPC | 行为 |
| --- | --- | --- |
| `pickDirectory()` | `urm:pick` | 主进程打开系统文件夹选择器，取消时不返回路径。选择后检测，用户点击「读取游戏地图」提交。 |
| `directoryForDrop(file)` | `urm:drop` | preload 通过 `webUtils.getPathForFile` 取得真实路径，主进程校验本机绝对路径和文件类型。目录原样返回，普通文件取父目录。不会读取或执行拖入的 EXE。 |
| `loadLayout(projectId)` | `urm:layout:read` | 等待此前的写入，读取已激活项目的布局。文件不存在返回 `null`。 |
| `saveLayout(projectId, text)` | `urm:layout:write` | 校验项目和 JSON 外层结构，按提交顺序写入应用数据目录。 |
| `saveAtlas(png)` | `urm:save-png` | 收到 PNG 的 `ArrayBuffer`，用系统「另存为」对话框选择路径，取消返回 `null`，成功返回实际保存路径。 |

[desktopDrop.ts](../apps/viewer/src/desktopDrop.ts) 只在桌面桥存在时绑定窗口级文件拖放。顶层遮罩可覆盖已打开的对话框，拖离、失焦、结束或放下时移除。放下时同步取得 `File`，避免异步流程访问失效的 `DataTransfer`。[importGame.ts](../apps/viewer/src/importGame.ts) 对单项拖放依次请求检测与打开，已有导入操作进行时暂存最近一次拖放。失败时保留诊断弹窗，用户可重新选择目录。

### 便携数据和写入边界

[portable.ts](../apps/desktop/src/portable.ts) 优先使用 EXE 旁的 `user-data/`，开发模式使用 `apps/desktop/user-data/`。首选位置为目录链接或临时写入探测失败时，回退到 Electron 的系统 `userData`，Windows 通常为 `%APPDATA%\UniversalRPGMapper\`。宿主将 `userData` 和 `sessionData` 指向选定位置。该目录还保存 `recent-projects.json` 和 `window.json`。若待激活游戏根目录包含此数据目录，拒绝导入并提示改选具体游戏。

桌面布局文件名为 `layout-<projectId>.json`。主进程只接受本次运行中已激活的项目标识，格式为 64 个小写十六进制字符。内置演示使用 `layout-demo.json`，绿色目录移动后，加载时以本次演示标识替换旧值。外部游戏仍按引擎和真实路径区分。布局文件最大 4 MiB，读取时检查真实路径，保存时检查版本、项目标识和地图数组。前端仍用 `decodeLayout` 检查坐标、尺寸和碰撞。自动恢复失败时显示告警并回退到自动排版。浏览器沿用原有 `localStorage`，无需桌面桥。

[atlasControls.ts](../apps/viewer/src/atlasControls.ts) 取得全景 PNG 的 Blob 后，浏览器按原流程下载，桌面将字节传给主进程。宿主检查 PNG 签名、大小（24 字节至 256 MiB）及 `.png` 扩展名。写入前检查目标路径和父目录真实位置，拒绝写入本次进程已激活的游戏根目录。布局和全景 PNG 都通过同目录唯一临时文件写入后重命名。保存结果由界面提示，导出菜单保留该项目本次打开后的上次成功路径。

### 构建与发行

在 Windows x64 上安装依赖后，`npm.cmd run desktop:dev` 构建并启动开发窗口。`npm.cmd run desktop:build` 先检查类型、构建 Vite 前端，再由 [build.ts](../apps/desktop/build.ts) 用 esbuild 将主进程和 preload 分别输出到 `apps/desktop/dist/main.cjs` 和 `preload.cjs`。生成多尺寸图标、演示数据，复制前端资源、Windows x64 Skia 原生模块及其 ICU 数据。

`npm.cmd run desktop:pack` 调用 [electron-builder 配置](../apps/desktop/electron-builder.cjs)，把主进程、preload 和前端放入 ASAR，`native/**` 放在 ASAR 外，演示工程单独放在 `resources/demo`。默认输出 `release/win-unpacked/` 和 `release/UniversalRPGMapper-<版本>-win-x64.zip`。若既有绿色目录含 `user-data/`，本次输出改用 `release/build-<时间戳>/`。发行包未签名，分发时应保留整个目录。打包后用 `npm.cmd run test:desktop` 运行桌面复测，或追加 `-- "<ZIP 路径>"` 指定发行包。

## 新引擎扩展

1. 新建 packages/adapters 下的工作区，依赖 @urm/core 并实现 IEngineAdapter。文件访问使用 @urm/core/node 的 readBytes、readJson、readText、exists、listFiles 和 withReadOnlyFile。
2. 将独有的图块格式、通行标志、事件语义映射为 IR。需要归档时在适配器内部引入只读索引，提供按引用获取字节的函数。解包结果通过 loadTilesetAsset 返回。
3. 在 packages/cli/package.json 添加依赖，在 [project.ts](../packages/cli/src/project.ts) 的 registry() 调用 register。增加动态样例、Schema 校验、像素基准、传送和缺失资源测试。渲染器与查看器均不需要引擎专用分支。
4. 提供可选的 `probeInfo()` 或在 [diagnostics.ts](../packages/cli/src/diagnostics.ts) 补充该引擎的目录特征，以便在缺少关键文件时提示用户。适配器不需要提供界面代码。格式参考、独立样本范围和已知限制见[验收报告](rm2k-wolf-verification.md)。
