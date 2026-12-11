# iWP-S 1.5.3 Dev 记录

> **本文件约定**：同一大版本（`1.5.3`）内的**所有改动都记在这里**。每条用三级标题 `### <构建号>-Dev　<提交短哈希>　　<类型标签>`，
> 下面依次 `**概述**：` / `**用户需求**：` / `**改造思路**：`，末行引用式元信息（日期 ｜ 提交 ｜ 文件）。
> 类型标签：`⚙️ 功能` · `✅ 布局` · `🎨 外观` · `🐞 修复` · `🚀 性能·构建` · `🏗 重构` · `🧪 工具` · `♻️ 回退` · `📄 文档`。
> 1.3.12 及更早见 `iWP-S-1.3.12-Dev-记录.md`；上游跟进评估见 `IWP-1.3.12-1.5.3上游跟进评估.md`。

## 速查索引

| 构建 | 提交 | 概述 | 类型 |
| :--: | :--: | --- | --- |
| 1 | `fe27d1f` | 跟进上游 v1.5.0–v1.5.3：歌单多重排序（手动/名称/歌曲/歌手/最近/数字/随机）+ 手动拖拽 + LX/WebDAV 在线排序与落盘；WebDAV 新增 `/dav/sort`；base 升到 1.5.3-dev | ⚙️ 功能·跟进上游 |

> 共 **1** 条改动。

---

## 阶段 1 · 跟进上游 v1.5.x（多重排序）

### 1.5.3.01-Dev　fe27d1f　　⚙️ 功能·跟进上游

**概述**：跟进上游 v1.3.12 → v1.5.3（4 个版本、10 文件 +1,786/−316，含新增 `sort.js` 857 行）—— 移植**歌单多重排序**（手动拖拽 / 名称 / 歌曲 / 歌手 / 最近 / 数字 / 随机）、工具栏 UI、本地歌单与虚拟歌单排序、LXMusic 歌单排序记忆、WebDAV 文件夹排序落盘（新增 `POST /dav/sort`）；base 版本提升为 `1.5.3-dev`

**用户需求**：「上游更新了」→ 先按约定 8 与 `docs/` 既有判据做逐项评估（4 个版本跨度较大、且压在本仓库分叉最深的三处），确认范围后用户选择「整套排序都做」。

**改造思路**：
- **①排序引擎**（上游 v1.5.0，新增 `static/sort.js`）：
  - `window.SortEngine`：7 种排序 + 升降序；真实歌单分流（歌曲/歌手/最近 = 纯前端排序 + `PUT /songs/reorder`；名称/数字/随机 = `POST /songs/sort`）；虚拟歌单（所有歌曲）纯内存排序 + `virtual_sort_prefs`；LXMusic 歌单把排序记进搜索历史，重进详情自动恢复；WebDAV 文件夹 `POST /dav/sort` 落盘。
  - 键名/路由按本仓库统一为 `iwebplayer-s.` 与 `/api/v1/jsplugin/iwebplayer-s/...`。
- **②三处按本仓库改造**：
  - **分栏裁切线**：不抄上游 `:has(#playlist-sort-toolbar[style*="display: flex"])`（本仓库 CSS 零 `:has()`，且违反「布局只有一个执行者」）。改成 `SortEngine.setToolbarVisible()` 唯一维护 `body.sort-bar-open`，CSS 只消费 `body.sort-bar-open { --split-list-top: 88px; }`（导航 56 + 余量 2 + 工具栏 30）。
  - **「最近」排序**：上游用 `updated_at`，本仓库后端统一下发毫秒级 `added_at`；引擎加 `songTimeMs()` 两者都认、优先 `added_at`。
  - **拖拽滚动容器**：上游滚 `#scroll-wrapper`（整页滚动），本仓库分栏下 `#playlist` 自己内部滚动；新增 `getScrollContainer()` 按实际溢出判定，自动滚动与「回到顶部」都改用它。
- **③手动拖拽排序**（上游 v1.5.0）：自定义歌单点「手动」进入排版模式，卡片左侧手柄（绝对定位，卡片 `padding-left: 50px` 让位），占位符 + 自动滚动 + `PUT /songs/move` 落盘；虚拟/系统歌单不提供。
- **④在线资源联动**（上游 v1.5.1/1.5.2，`online.js`）：
  - 切引擎时通知引擎刷新按钮可用性（LX 隐藏「名称/最近」，WebDAV 隐藏「最近」，虚拟歌单隐藏「手动/数字」）；
  - `HistoryManager.save` 在重存同一歌单时**继承 `sort`**，`performPlaylistDetail` 按历史里的排序恢复 LX 详情顺序；
  - 搜歌出结果补 `currentOnlineView = 'song'`、发起搜单先切 `'playlist'`，并各自通知排序栏显隐；返回/进网盘文件夹时收起排序栏；
  - 网盘曲库解包 `sorts` 并做**中文拼音二次校准**（后端 JS 引擎无完整拼音字典）；`renderWebDavFolder` 用 `[...songs]` 浅拷贝隔离，点「随机」只影响当前视图；
  - 两处 `currentPlaylist === '在线资源'` 补 `isWebDAVMode` 守卫，避免网盘分支污染 LX 列表。
- **⑤WebDAV 排序落盘**（上游 v1.5.2，`src/webdav.ts`，按本仓库扫描器重写）：
  - 新增 `parseJsonBody()`（字符串 / `Uint8Array` UTF-8 安全解析）与 `sortDavSongs()`（缺项沉底、中文 `localeCompare`）；
  - `runScanTask` 开始读旧缓存的 `sorts`，新扫出的目录当场按规则排序；心跳与收尾写入都带 `sorts`，收尾只保留仍存在的目录（自动清理已删文件夹）；
  - 新增 `POST /dav/sort`：校验参数（拒绝 `random`）→ 更新 `sorts` → 优先按前端 `sortedIds` 重排（前端做过拼音校准）→ 落盘 + 广播曲库。
  - **未照搬上游实现**：上游 `runScanTask(version, …)` 是单线程队列 + 3 秒心跳；本仓库已重写为有界并发 4 + 游标队列 + 心跳串行化 + 同名目录防覆盖（与上游 v1.3.12 相差 160/203 行），只能按我们的结构实现。
- **⑥刻意不跟**：
  - **封面加载架构重写**（删 `ScrapeManager` → `BatchCoverLoader` + `loadImgOrScrape`）：我们的四处「封面 404 连环抢救」靠 3 并发槽压住（1.3.10 实测），新方案把并发控制交给渲染闭包、`fetchScrape` 失去全局上限；
  - `autoResume` 默认改 `true`（1.3.9 已确认的取舍）；
  - LXMusic 源 URL 映射 / 插件 URL 导入（面向小爱语音助手，本仓库 MIoT 分支无消费方）；
  - 设置页 GitHub / Issue 按钮、文案微调（与本仓库设置页结构无关）。
- **测试**：
  - `tests/sort-engine.test.ts`（新增 7 例）：工具栏显隐（含 `sort-bar-open`）、客户端排序（升/降 + `reorder` 提交内容）、「最近」按 `added_at`（升/降）、虚拟歌单偏好写入、切歌单时的菜单/工具栏复位；
  - `tests/webdav.test.ts`（+9 例）：`sortDavSongs`（名称升/降、未知歌手沉底、random/空规则不动）、`parseJsonBody`（字符串/中文 `Uint8Array`/非法）、`/dav/sort`（sortedIds 落盘 + `sorts` 记录 + 广播；缺参/random 不写坏缓存）。
- **版本号**：按约定 8 把 base 提到 `1.5.3-dev`，同步 `plugin.json`、`package.json`、`package-lock.json`(2 处)、`README.md`、`DEV_RELEASE_NOTES.md`、`AGENT.md`。

> `2026-12-11` ｜ `feat(sort): follow upstream v1.5.0-v1.5.3 (multi-sort engine + manual drag + dav sort persistence); bump base to 1.5.3-dev` ｜ 文件：`static/sort.js`(新增)、`static/index.html`、`static/playlist.js`、`static/online.js`、`src/webdav.ts`、`tests/sort-engine.test.ts`(新增)、`tests/webdav.test.ts`、`plugin.json`、`package.json`、`package-lock.json`、`README.md`、`DEV_RELEASE_NOTES.md`、`AGENT.md`、`docs/IWP-1.3.12-1.5.3上游跟进评估.md`
>
> 验证：`npx tsc --noEmit` ✅｜`npm test` ✅（7 文件 / 100 用例）｜`npm run build` ✅（版本 `1.5.3-dev`，731.4 KB）｜`npm run audit:breakpoints -- --strict` ✅｜`git -c core.whitespace=cr-at-eol diff --check` ✅｜`index.html` 三个内联 `<script>` 逐个 `node --check` ✅
>
> 行尾：`index.html`/`README.md`/`AGENT.md`/`DEV_RELEASE_NOTES.md` 纯 LF；`sort.js`/`playlist.js`/`online.js`/`webdav.ts` 保持原 CRLF；全部字节级替换，`git diff --stat` 无全文改动。
>
> 待实测：① 自定义歌单点「歌曲/歌手/最近」排序是否即时生效、刷新后顺序是否保持；② 同一按钮再点一次升/降序箭头是否翻转；③ 手动拖拽跨屏（分栏内滚动）是否跟手、松手后 `/songs/move` 是否落盘；④ 所有歌曲的排序偏好刷新后是否保留；⑤ LXMusic 歌单详情排序重进是否恢复；⑥ WebDAV 文件夹排序后重新扫库是否保持、删除文件夹后规则是否被清理；⑦ 半宽屏/宽屏下排序栏展开时列表底部是否被正确让位（不出现最后一行被截断）。
>
> 未动：封面加载架构（见上）、`manifest.json`（CI 维护）、CI 版本/tag/构建序号逻辑、`:has()` 布局规则（不引入）。
