# Changelog

All notable changes to **UniversalRPGMapper** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- 原创矢量应用图标（`apps/desktop/assets/icon.svg`）与可复用图标生成脚本（`npm run icons`），自动生成多尺寸 `icon.ico`（16–256 px）、`icon.png`（512×512）及浏览器 `favicon.svg`。
- 完整 GitHub 开源仓库治理文件：`LICENSE`（MIT）、`CHANGELOG.md`、`CONTRIBUTING.md` 及结构化 Issue 模板。
- GitHub Actions 持续集成（`ci.yml`）与 Windows x64 绿色便携版自动打包发版流水线（`release-windows.yml`），支持自动生成 `SHA256SUMS.txt` 与预发布标签识别。

## [0.1.1] - 2026-12-14

### Added
- **远景底图渲染（Parallax Mapping）**：支持 RPG Maker MV/MZ（含加密 `.rpgmvp` / `.png_` 内存解码）与 RGSS 散落/归档远景图，自动标记「远景图」徽标并对超大或损坏资源做安全上限保护与告警。
- **剧情/空白图智能过滤**：在全景大地图中默认收起纯事件图、过场图与空白草稿及其关联连线，支持一键展开「剧情/事件节点区」，目录与世界拓扑继续保留完整索引。
- **无损空白裁切**：为无远景的可玩地图自动计算含一格缓冲的 `contentBounds`（包含跨图传入落点），大幅缩小全景与单图视觉留白，同时保持原始逻辑坐标与全幅单图导出不变。
- **静态事件外观绘制**：支持 MV/MZ 的门、宝箱、NPC 等字符表（含单人 `$`、物件 `!` 与八人表）与图块事件外观，支持全景与单图独立开关及 CLI `--no-sprites` 参数。
- **桌面端便携升级**：升级至 `0.1.1`，在本地已有便携数据时自动分目录输出以保护旧版 `user-data/`，并支持自动迁移和手动导入旧版布局。

## [0.1.0] - 2026-12-14

### Added
- **Phase 3 · Windows x64 桌面绿色便携版**：基于 Electron 打造免安装便携桌面应用，内置原创五图演示工程《青铃镇物语》，支持窗口内拖入游戏文件夹或 `Game.exe`（仅定位目录、绝不执行）、原生文件夹选择器、全景 PNG 另存为对话框、单实例锁定及随目录携带的 `user-data/` 便携数据存储。
- **Phase 2.5 · RPG Maker 2000 / 2003 与 Wolf RPG Editor 适配及导入诊断**：
  - 纯 TypeScript 解析 RPG Maker 2000/2003 LCF 二进制格式（`RPG_RT.lmt`、`RPG_RT.ldb`、`MapXXXX.lmu`）及索引色 PNG / XYZ / BMP ChipSet。
  - 纯 TypeScript 解析 Wolf RPG Editor `TileSetData.dat`、`Game.dat`、`MapTree.dat`、`*.mps`（含 LZ4）及 DXArchive v3/4/5/6/8 标准归档（内存只读解压）。
  - 全引擎结构化导入诊断面板，支持识别并提示 Unity、Unreal、Ren'Py、Godot 及 Cocos Creator（含资源封装抽查）等暂不支持的目录结构。
- **Phase 2 · 自主导入热切换与 RGSS（VX Ace / VX / XP）支持**：
  - 查看器内置「导入/切换本地游戏」弹窗、子目录自动上探修正、最近打开历史记录及跨项目缓存/布局隔离。
  - 纯 TypeScript Ruby Marshal 4.8 解析器与标准 RGSSAD v1 / v3 内存只读解码器，完整支持 RPG Maker VX Ace、VX、XP 散落与归档工程。
- **Phase 1.5 · World Atlas 全景大地图**：
  - 基于传送关系的连通分量自动空间拼接、防重叠装箱、网格吸附拖拽、五种传送连线高亮模式、点击出入口平滑飞行跳转、小地图导航、布局 JSON 导入导出及全景 PNG 导出（含安全分辨率上限缩放与 500 地图大规模压测验证）。
- **Phase 1 · 核心引擎、IR 规范与 MV/MZ/Tiled 支持**：
  - 建立只读文件系统边界、`IEngineAdapter` 注册表机制及基于 JSON Schema Draft-07 的 `UnifiedProject` / `UnifiedMap` 中间表示（IR）。
  - 支持 RPG Maker MV / MZ（散落与标准加密素材内存解码、完整自动图块与桌沿/阴影/通行度）及正交 Tiled（`.tmj` / `.tmx` / `.tsj` / `.tsx`）。
  - 提供 CLI 批量检查/单图导出工具及本地回环浏览器查看器（单图详情、图层开关与世界拓扑图）。
