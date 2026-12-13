# 参与贡献 · Contributing to UniversalRPGMapper

感谢你对 **UniversalRPGMapper** 的关注与支持！在提交 Issue 或 Pull Request 前，请先阅读以下说明。

## 版权与合规红线（必读）

> [!CAUTION]
> **严禁在任何 PR、Issue、评论、测试夹具或提交历史中上传或粘贴受版权保护的商业/同人游戏素材、完整游戏本体、加密归档文件或非公开解密密钥。**

- 所有自动化测试必须使用仓库内的**程序化合成夹具**（位于 `tests/*-fixture.ts`）或明确采用宽松开源许可（如 MIT、CC0）的公开测试数据。
- 本项目严格坚持**只读解析、不执行游戏代码、不写出解包副本、不破解非标准商业加密**的原则；涉及绕过 DRM 或提取闭源专有密钥的 PR 将不予合并。

---

## 本地开发环境

### 环境要求
- **Node.js**：`>= 22.13.0`（推荐使用 **Node.js 24 LTS**）
- **操作系统**：
  - 核心库、适配器、CLI 与浏览器查看器可在主流桌面系统下开发；
  - Windows 桌面绿色版构建与打包（`desktop:build` / `desktop:pack`）需在 **Windows x64** 环境下执行。

### 常用开发命令

```powershell
# 1. 安装依赖
npm ci

# 2. 类型检查与前端构建
npm run typecheck
npm run build

# 3. 生成原创程序化测试样例并启动浏览器查看器
npm run fixtures
npm run demo

# 4. 启动 Electron 桌面端开发窗口
npm run desktop:dev

# 5. 修改 apps/desktop/assets/icon.svg 后重新生成 .ico / .png / favicon.svg
npm run icons

# 6. 打包 Windows x64 绿色便携版（输出至 release/）
npm run desktop:pack
```

---

## 运行测试

提交 PR 前，请确保核心检查与测试全部通过：

```powershell
# 严格 TypeScript 类型检查 + 前端构建 + 全量单元/集成测试（CI 门禁）
npm run build
npm test
```

如改动涉及查看器界面、全景交互或桌面打包，建议在本地交互式桌面环境下追加运行对应专项回归（需本机安装 Chrome 或 Edge，使用 Edge 时可先设 `$env:URM_BROWSER='msedge'`）：

```powershell
npm run fixtures
npm run test:import   # 多引擎导入与热切换回归
npm run test:atlas    # 全景大地图交互与导出回归
npm run test:visual   # 远景、剧情过滤、裁切与事件外观回归
npm run test:ui       # 单图详情与世界拓扑回归
npm run test:scale    # 500 地图大规模性能与导出压测
npm run test:desktop  # 桌面绿色版 ZIP 实机验收（需先执行 desktop:pack）
```

代码格式化（Prettier）：

```powershell
npm run format
```

---

## 新增引擎适配器（`IEngineAdapter`）流程

详细架构与 IR 字段约定请先阅读 [docs/architecture.md](docs/architecture.md)。新增引擎的基本步骤如下：

1. **创建适配器工作区**  
   在 `packages/adapters/<engine-id>/` 下新建子包（添加 `"license": "MIT"`，依赖 `@urm/core`），实现 `IEngineAdapter` 接口：
   - 必需方法：`detect`、`listMaps`、`parseMap`、`loadTilesetAsset`；
   - 可选方法：`projectName`、`engineLabel`、`encryptedArchive`、`probeInfo`、`isPlaceholder`、`warnings`。
2. **遵守只读边界**  
   所有文件读取必须通过 `@urm/core/node` 提供的 `readBytes`、`readJson`、`readText`、`exists`、`listFiles`、`withReadOnlyFile` 完成，禁止越界读取游戏目录之外的路径，禁止跟随目录符号链接/联接，禁止向游戏目录写入任何文件。
3. **映射到统一中间表示（IR）**  
   将目标引擎的图块、自动图块、通行度、阴影、远景、事件与静态传送映射为符合 `packages/core/schema/UnifiedProject.schema.json` 与 `UnifiedMap.schema.json` 的结构。渲染器与查看器无需添加引擎专用分支。
4. **注册适配器与诊断信息**  
   - 在 `packages/cli/package.json` 添加新适配器依赖；
   - 在 `packages/cli/src/project.ts` 的 `registry()` 中按优先级注册；
   - 按需在 `probeInfo()` 或 `packages/cli/src/diagnostics.ts` 中补充缺文件与格式诊断提示。
5. **补充自动化测试**  
   - 编写原创程序化夹具（`tests/<engine>-fixture.ts`）；
   - 添加覆盖二进制解析、IR Schema（Ajv 校验）、像素渲染、传送关系、缺失资源降级及源目录哈希不变性的测试用例（`tests/<engine>.test.ts`）。

---

## 提交 Pull Request 建议

- 每个 PR 尽量聚焦一个明确目标（修复单个 Bug 或新增单一能力），并在描述中说明改动范围与验证命令。
- 避免提交本机绝对路径、临时调试输出或 `.local/`、`release/`、`exports/` 中的生成物。
