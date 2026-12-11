# IWP 1.3.12 → 1.5.3 上游跟进评估

- 评估日期：2026-12-11
- 上游插件仓库：[songloft-org/songloft-plugin-iwebplayer](https://github.com/songloft-org/songloft-plugin-iwebplayer)
- 上游插件对比范围：`v1.3.12 (b8ddc34)` → `v1.5.0 (48f003b)` → `v1.5.1 (34708b9)` → `v1.5.2 (f1e05e4)` → `v1.5.3 (f258d83)`
- 上游插件差异规模：**10 个文件，+1,786 / −316**，其中新增 `static/sort.js` **857 行**
  `static/utils.js` 169、`static/playlist.js` 272、`static/index.html` 232、`static/online.js` 139、`static/plugins.js` 252、`static/sort.js` 857（新增）、`src/webdav.ts` 145、`src/main.ts` 26、`plugin.json` ±6、`package.json` ±4
- 本地基线：`dev` / `1.3.12-dev`（1.3.12.01）

> **结论**：
> 1. **v1.5.x 的主题只有一个：多重排序**。移植范围：排序引擎（`sort.js`）、工具栏 UI、本地歌单/虚拟歌单/在线资源（LXMusic + WebDAV）三条排序链路、后端 `POST /dav/sort` 落盘。
> 2. **按本仓库改造 6 处**：① 分栏裁切线不抄 `:has()`，改由 `body.sort-bar-open` + `--split-list-top`（遵循「布局只有一个执行者」）；② 「最近」排序改用本仓库的毫秒级 `added_at`（并兼容 `updated_at`）；③ 上游没有 `#scroll-wrapper` 对应的滚动容器，拖拽自动滚动改认 `#playlist`（分栏它自己滚）；④ 工具栏显隐收敛到 `SortEngine.setToolbarVisible()` 单一执行者；⑤ `localStorage` / 路由前缀统一为 `iwebplayer-s.`；⑥ `/dav/sort` 按我们重写过的扫描器实现（上游那份与本仓库结构不同，无法合并）。
> 3. **刻意不跟 3 项**：封面加载架构重写（删 `ScrapeManager` → `BatchCoverLoader`）、`autoResume` 默认改 `true`、LXMusic 源 URL 映射 / 插件 URL 导入。
> 4. 按约定 8，base 版本提升为 **`1.5.3-dev`**。
> 5. 实测：`tsc` ✅｜`npm test` ✅（7 文件 / **100** 用例）｜`npm run build` ✅｜`audit:breakpoints --strict` ✅｜`git diff --check` ✅｜内联脚本 `node --check` ✅。

---

## 一、逐项评估

### A. 排序引擎（v1.5.0 主体，新增 `static/sort.js`）

| # | 内容 | 判断 | 处理 |
| --- | --- | --- | --- |
| A1 | 新增 `window.SortEngine`：7 种排序（手动/名称/歌曲/歌手/最近/数字/随机）、升降序切换 | ✅ **移植** | 已移植；`localStorage` 键前缀统一为 `iwebplayer-s.` |
| A2 | 真实歌单分流：客户端排序（歌曲/歌手/最近）+ 提交 `/songs/reorder`；服务端排序（名称/数字/随机）走 `/songs/sort` | ✅ **移植** | 依赖宿主原生接口，无需插件后端 |
| A3 | 虚拟歌单（所有歌曲）：纯内存排序 + `virtual_sort_prefs` 偏好 | ✅ **移植** | 偏好键改为 `iwebplayer-s.virtual_sort_prefs` |
| A4 | 手动拖拽：手柄、占位符、自动滚动、`/songs/move` 落盘 | ✅ **移植（改造）** | 上游依赖 `#scroll-wrapper`，本仓库改认 `#playlist`（分栏内部滚动） |
| A5 | 切歌单 / 换引擎 / 搜单 / 返回时的状态复位 | ✅ **移植** | `playlist.js` 两个钩子 + `online.js` 五处联动 |

### B. 在线资源排序（v1.5.1 / v1.5.2）

| # | 内容 | 判断 | 处理 |
| --- | --- | --- | --- |
| B1 | LXMusic 歌单：排序记进搜索历史（重存继承 `sort`），重进详情自动恢复 | ✅ **移植** | `HistoryManager.save` 保留 `sort`；`performPlaylistDetail` 读取恢复 |
| B2 | WebDAV 文件夹：`POST /dav/sort` 落盘 + 扫库保留 + 中文拼音二次校准 | ✅ **移植（重写）** | 端点与 `sorts` 字段按我们重写过的 `webdav.ts` 重新实现 |
| B3 | WebDAV 视图浅拷贝隔离（随机只影响当前视图） | ✅ **移植** | `renderWebDavFolder` 用 `[...songs]` |
| B4 | `isWebDAVMode` 守卫，避免网盘分支污染 LXMusic 列表 | ✅ **移植** | 两处 |

### C. 配套改动

| # | 内容 | 判断 | 处理 |
| --- | --- | --- | --- |
| C1 | `updated_at` 透传（「最近」排序用） | ➖ **不适用** | 本仓库后端统一下发毫秒级 `added_at`，排序引擎改为优先用它 |
| C2 | `parseRequestBody`（WebDAV 请求体 UTF-8 安全解析） | ✅ **移植** | 以 `parseJsonBody` 落在 `webdav.ts`，`/dav/sort` 使用 |
| C3 | `/store` 的二进制 body 解析修复 | ➖ **已等价** | 本仓库早就用 `bytesToStr()` 处理，无需改动 |
| C4 | `lxmusic_source_urls` 广播 + 插件 URL 导入 | ⛔ **暂不跟** | 面向「小爱语音助手按 URL 取源」，我们的 MIoT 分支无消费方 |
| C5 | `autoResume` 默认 `false → true` | ⛔ **刻意不跟** | 默认 `false` 是 1.3.9 与用户确认过的取舍 |
| C6 | 设置页 GitHub / Issue 按钮、文案微调 | ➖ 不跟 | 与本仓库设置页结构无关 |
| C7 | 分栏裁切线 `:has()` 规则 | ⛔ **改设计** | 违反「布局只有一个执行者」，改为状态类 + CSS 变量 |
| C8 | 封面加载架构重写（`BatchCoverLoader` + `loadImgOrScrape`，删 `ScrapeManager`） | ⛔ **不跟** | 见二、4 |

---

## 二、按本仓库改造的六处

### 1. 分栏裁切线：不抄 `:has()`

上游把 `#scroll-wrapper` 的 `top` 按 `:has(#playlist-sort-toolbar[style*="display: flex"])` 下推。本仓库 [多端适配原则](iWP-S-多端适配原则.md) 的硬性原则是「一个判据、一个执行者」：分栏判定只走 `matchMedia`，布局量只由 `syncLayout()` / `--split-list-top` 产生，且本仓库 CSS 目前**没有任何 `:has()`**。

改法：排序栏显隐收敛到 `SortEngine.setToolbarVisible()`，它同时维护 `body.sort-bar-open`；CSS 侧只消费状态：

```css
body.sort-bar-open { --split-list-top: 88px; }
```

导航高 56px + 余量 2px + 工具栏 30px = 88px，窄屏该变量不参与布局，无副作用。

### 2. 「最近」排序：用 `added_at`

上游 `updated_at` 来自宿主 `Song.updated_at`，本仓库 `cleanSong()` 统一输出的是**毫秒时间戳** `added_at`（v1.3.7 起）。引擎里抽出 `songTimeMs()`：

```js
function songTimeMs(song) {
    const raw = (song && (song.added_at || song.updated_at)) || null;
    ...
}
```

两种字段都认，优先 `added_at`。后端 `src/main.ts` 无需改动。

### 3. 拖拽的滚动容器

上游拖拽时滚动 `#scroll-wrapper`（他们整页滚动）。本仓库分栏下 `#playlist` 自己内部滚动（`max-height` + `overflow-y`），没有 `#scroll-wrapper`。引擎新增 `getScrollContainer()`：

```js
getScrollContainer: function() {
    const list = document.getElementById('playlist');
    if (list && list.scrollHeight > list.clientHeight + 1) return list;
    return window;
}
```

拖拽的自动滚动与可视区判定都改用它；「回到顶部」也同时滚 `#playlist`。

### 4. 封面加载架构：为什么不跟

上游删掉 `ScrapeManager`，改成 `BatchCoverLoader`：渲染器给每张图挂 `data-cover-task` 与 `img._runCoverTask` 闭包，队列再按视距取 3 个执行；同时 `fetchScrape` 不再有全局上限，只配 `loadImgOrScrape` 的 2 秒死线兜底。

本仓库的四处「封面 404 连环抢救」（列表卡片、海报墙观察器）正是**靠 `ScrapeManager` 的 3 并发槽**压住的（1.3.10 实测：一次滚动曾压上十几个请求，把同域 6 条连接占满导致切歌卡）。改成闭包式批处理等于拆掉已验证的限流，并把并发控制耦合进渲染层。**保留现有架构**；`loadImgOrScrape` 的 2 秒兜底可作为后续单独议题。

### 5. `/dav/sort`：按本仓库扫描器重写

上游的 `runScanTask(version, …)` 是队列 + 3 秒心跳的单线程版本；本仓库已重写为**有界并发 4 + 游标队列 + 心跳串行化 + 同名目录防覆盖**（与上游 v1.3.12 相差 160/203 行）。因此 `sorts` 的读写按我们的结构落：

- 扫描开始读旧缓存里的 `sorts`；
- 新目录扫出时若已有规则，当场 `sortDavSongs()`；
- 心跳与收尾写入都带 `sorts`；收尾只保留仍存在的目录（自动清理已删文件夹）；
- `POST /dav/sort` 用 `parseJsonBody()` 解析字符串 / `Uint8Array`，优先按前端给的 `sortedIds` 落盘（前端做过拼音校准），最后广播曲库。

### 6. 键名与路由前缀

上游用 `iwebplayer.` 前缀与 `/api/v1/jsplugin/iwebplayer/...`；本仓库统一 `iwebplayer-s.` 与 `/api/v1/jsplugin/iwebplayer-s/...`，移植时逐处替换（`virtual_sort_prefs`、`search_history`、`dav/sort`）。

---

## 三、实测验证（本机，2026-12-11）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx tsc --noEmit` | ✅ 通过 |
| 单测 | `npm test` | ✅ 7 文件 / **100** 用例（新增 `tests/sort-engine.test.ts` 7 例 + `tests/webdav.test.ts` 增 9 例） |
| 构建 | `npm run build` | ✅ `dist/iwebplayer-s.jsplugin.zip`（版本 `1.5.3-dev`） |
| 断点审计 | `npm run audit:breakpoints -- --strict` | ✅ 未发现跨断点带缺失或不一致（新增 `--split-list-top` 定义按全局态记） |
| 行尾 / 空白 | `git -c core.whitespace=cr-at-eol diff --check` | ✅ 通过 |
| 内联脚本 | 抽取 `index.html` 3 个内联 `<script>` 逐个 `node --check` | ✅ 通过 |

---

## 四、本次动作清单

**已做**

1. `static/sort.js`（新增 887 行）：排序引擎 + 拖拽引擎；`iwebplayer-s.` 前缀、`added_at` 最近排序、`#playlist` 滚动容器、`setToolbarVisible()` 单一执行者。
2. `static/index.html`（+71）：`sort.js` 引入、「歌曲排序」菜单项与可用性判定、内联工具栏 DOM、排序/拖拽 CSS、`body.sort-bar-open` 让位、`SortEngine.init()`。
3. `static/playlist.js`（+10）：`switchPlaylistSilently` 与下拉切换处调用 `resetStateOnPlaylistChange`。
4. `static/online.js`（+132）：引擎切换联动、历史 `sort` 继承、LX 详情恢复排序、搜歌/搜单视图状态、返回收起工具栏、网盘 `sorts` 回读与拼音校准、`isWebDAVMode` 守卫、WebDAV 视图浅拷贝。
5. `src/webdav.ts`（+131）：`parseJsonBody()`、`sortDavSongs()`、扫描保留 `sorts`（心跳 + 收尾 + 清理已删目录）、`POST /dav/sort`。
6. 测试：新增 `tests/sort-engine.test.ts`（7 例）；`tests/webdav.test.ts` 增 9 例（`sortDavSongs` 4 例、`parseJsonBody` 3 例、`/dav/sort` 2 例）。
7. 版本号 `1.3.12-dev` → `1.5.3-dev`：`plugin.json`、`package.json`、`package-lock.json`(2 处)、`README.md`、`DEV_RELEASE_NOTES.md`、`AGENT.md`。
8. 新建本评估文档；新建 `docs/iWP-S-1.5.3-Dev-记录.md`（约定 11）。

**未做（及原因）**

- 不跟封面加载架构重写（见二、4）。
- 不跟 `autoResume` 默认 `true`（1.3.9 已确认的取舍）。
- 不跟 LXMusic 源 URL 映射 / 插件 URL 导入（无对应消费方，单独评估）。
- 不引入 `:has()` 布局规则（违反「布局只有一个执行者」）。
- 不改 `manifest.json`（CI 维护）；不动 CI 版本 / tag / 构建序号逻辑。
