# IWP 1.3.10 → 1.3.12 上游跟进评估

- 评估日期：2026-10-30
- 上游插件仓库：[songloft-org/songloft-plugin-iwebplayer](https://github.com/songloft-org/songloft-plugin-iwebplayer)
- 上游插件对比范围：`v1.3.10 (21ba50b)` → `v1.3.11 (ea9e3a4)` → `v1.3.12 (b8ddc34)`，共 **4 个提交**（均 `Add files via upload`）
- 上游插件差异规模：**6 个文件，+308 / −169**
  `static/miot.js` 253、`static/player.js` 197、`static/index.html` ±20、`static/playlist.js` 11、`plugin.json` ±4、`package.json` ±1
- 本地基线：`dev` / `1.3.10-dev`（1.3.10.01）

> **结论**：
> 1. **v1.3.12 全量移植（4 项）**：切小爱时本机闭嘴 + 现场备份/还原、幽灵态隔离、WS 退避重连 + HTTP 轮询兜底、断开时屏蔽 `onclose` 并清定时器。这四项都是**真缺陷**（双声 / 界面被残影劫持 / 断线冻屏 / 脏连接），且我们的 `miot.js` 与上游同源，可高保真移植。
> 2. **v1.3.11 只移植 2 项**：最近歌单「缓存 4 + 渲染剔除当前取 3」、秒表角标与播放器**统一数据源**。其余 4 项（`getPlHistory` 劫持、CSS 强制隐藏高亮行时钟、`playSong` 起始清行、续播优先级）在本仓库**不成立或已等价**。
> 3. **本分支额外补 2 项**（上游没修，但 APK/WebView 上会痛）：锁屏键按设备分流（治「双声」的另一半）、回前台主动查活（治 WebView 半死 socket）。
> 4. 按约定 8，base 版本提升为 **`1.3.12-dev`**。
> 5. 实测：`tsc` ✅｜`npm test` ✅（6 文件 / **84** 用例）｜`npm run build` ✅｜`audit:breakpoints --strict` ✅｜`git diff --check` ✅｜内联脚本 `node --check` ✅。

---

## 一、逐项评估

### A. v1.3.11（2 提交，5 文件 +123/−99）

| # | 内容 | 涉及文件 | 判断 | 处理 |
| --- | --- | --- | --- | --- |
| A1 | 劫持 `ProgressManager.getPlHistory`：普通歌单未开自动记忆 → 返回空；开启 → 只留最后一首 | `static/player.js` | ⛔ **不跟** | 本仓库无 `ProgressManager`；且我们「最后一首 → 任意曲目历史」的恢复能力**比上游强**，跟了是降级 |
| A2 | `body.is-audio-playing` + 动态注入 CSS `!important` 隐藏高亮行的时钟 | `static/player.js` | ⛔ **无对象** | 我们渲染层已有门禁：不记忆时 `timeTagHtml=''`，压根画不出幽灵时钟 |
| A3 | `playSong` 起始清空其他行时钟 | `static/player.js` | ⛔ **无对象** | `play` 监听器已按 `shouldRememberProgress` 全清（保留「失效」标签） |
| A4 | `timeupdate` 恢复「每 2 秒实时刷新角标」 | `static/player.js` | ✅ **已等价** | 我们一直保留；本次额外让图标与续播方式一致（见 B1） |
| A5 | `resumeLocal !== 'off'` 的歌单无视全局开关 | `static/player.js` | ✅ **已等价** | `shouldRememberProgress = autoResume ∨ resumeLocal∈{local,global}`，OR 语义一致 |
| A6 | 最近歌单缓存 3 → **4**；渲染时剔除「当前歌单」再取 3 | `static/playlist.js` | ✅ **移植** | 已移植（写入端 + 渲染端各 1 处） |

### B. v1.3.12（2 提交，4 文件 +191/−76，几乎全在 `miot.js`）

| # | 内容 | 判断 | 处理 |
| --- | --- | --- | --- |
| B1 | 切向小爱：本机暂停 + 备份现场（歌单/索引/进度/是否在放） | ✅ **移植** | 已移植 |
| B2 | 切回本机：还原本机播放顺序/音量/现场，并按「切走前是否在放」起播 | ✅ **移植（改造）** | 起播必须带 `{ resumeKind: 'session' }` 才能绕过 autoResume 闸门 —— 这是 1.3.9 就有的机制 |
| B3 | 幽灵态隔离（`_hasAutoJumped` 未活跃前不信后端推送） | ✅ **移植（只借语义）** | 上游靠它做「自动定位到包含该歌的歌单」；我们从未有该功能、也不引入 |
| B4 | 幽灵态下 `togglePlay` 拦截：把界面这首推过去，而非唤醒音箱旧的 | ✅ **移植** | 已移植 |
| B5 | WS 指数退避重连（1s→15s）+ 2s HTTP 轮询兜底 | ✅ **移植** | 路径同源，无需改前缀 |
| B6 | `disconnectStatusWs` 屏蔽 `onclose` + 清 `reconnectTimer`/`pollTimer` | ✅ **移植** | 我们原本只清 `pingTimer`，切回本机后旧 socket 关闭会触发重连 |
| B7 | 版本号 `1.3.11` → `1.3.12` | ✅ 按规范 | base 提升为 `1.3.12-dev` |

### C. 本分支额外补充（上游未修，但我们会痛）

| # | 现象 | 证据 | 处理 |
| --- | --- | --- | --- |
| C1 | **锁屏/耳机键仍驱动本机音频**：小爱模式下锁屏显示的是音箱那首歌（miot 分支照样 `updateMediaSession`），但 `setActionHandler` 永远 `audioEl.play()/pause()` | `static/utils.js` `setupMediaSession`、`static/player.js` miot 分支 | 按设备分流：小爱模式把 play/pause/seek 转给 `MiotManager`；上一首/下一首本来就经 `playSong` 走推送 |
| C2 | **回前台 socket 半死**：WebView 冻结/换网后对端已断、本地没收到 `close`，要等 30s ping 超时才自愈 | `static/index.html` `visibilitychange` 只处理本机续播 | 新增 `MiotManager.resumeAfterForeground()`：真断了立刻补连，活着则补拉一次 `/player/status` 校准 |

---

## 二、为什么 A1–A3 在我们这儿不成立

先看两份数据源（这是本次唯一「真丢数据」的 bug 源头）：

| 用途 | 读取方 | 写入方 |
| --- | --- | --- |
| 播放器恢复进度 | `ConfigManager` 的 `playback.positions.<歌单>.currentSong/currentTime/history` | `index.html` 的 `timeupdate`（每 2 秒） |
| 列表秒表角标 | `localStorage` 的 `iwebplayer-s.resume_history` | **只有** `playlist.js` 的「云端续播」同步块 |

于是「本地续播 / 全局自动记忆」的歌单：播放时角标由 `timeupdate` 直接画出来，但**任何一次 `renderPlaylist()`（全仓 23 处调用）或刷新页面后角标就消失**，进度却照样能恢复 —— 正是上游 v1.3.11 想治的「角标与实际不一致」。

上游的做法是给 `getPlHistory` 打补丁（未记忆返回空、开启只留最后一首）；我们没有这套 getter，等价做法是把**角标的数据源换成播放器读取的那一份**：

```js
// static/playlist.js 渲染 #time-wrap-*
const memList = window.ConfigManager.get('config', `playback.positions.${currentPlaylist}.history`) || [];
let found = memList.find(item => item.name === songName);
if (!(found && found.time > 0)) {
    // 兼容升级：老版本只把角标数据写在 localStorage 里，读一次兜底
    const history = JSON.parse(localStorage.getItem('iwebplayer-s.resume_history') || '{}');
    found = (history[currentPlaylist] || []).find(item => item.name === songName);
}
```

同时把云端续播的断点写入同一份记录（`playback.positions.<歌单>.history`，上限 5 首，与 `timeupdate` 一致），不再双写。

> 为什么不跟「只留最后一首」：我们的恢复逻辑是「先看最后一首 → 再查该曲目的历史断点」，**任意一首都能续播**。上游限制为最后一首是为了压住角标噪音，我们这边角标已经只在真会记忆时出现，无需降级。

---

## 三、为什么 B3 只借语义、不借功能

上游的 `_hasAutoJumped` 一身两用：

1. **幽灵态判定**（我们需要的）：还没见这台音箱真正活跃过 → 后端推来的歌名/进度都是残影；
2. **首次活跃时自动定位**（我们不需要的）：扫全部歌单，找到包含这首的歌单并 `switchPlaylistSilently` 跳过去。

第 2 项是**用户视野会被自动搬走**的强行为，本仓库从未移植，本次也不引入。移植后 `_hasAutoJumped` 的语义收窄为「这台音箱这次是否真的活跃过」，并在注释里写明，方便以后对齐上游时区分。

**已知代价（与上游一致，写在这里备查）**：冷启动时 `currentDevice` 是从 `localStorage` 恢复的，`_hasAutoJumped` 初始为 `false` —— 若音箱处于「暂停在 3:00」状态，幽灵态会把进度显示为 0，并且此时按播放会**把界面这首重新推过去**（从 0 开始），而不是让音箱续播自己那首。判定为可接受：冷启动时界面上本来就没有可信的「正在播放」，且用户主动点播放表达的是「播这首」。

---

## 四、实测验证（本机，2026-10-30）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx tsc --noEmit` | ✅ 通过 |
| 单测 | `npm test` | ✅ 6 文件 / **84** 用例（新增 `tests/miot-switch.test.ts` 12 例） |
| 构建 | `npm run build` | ✅ `dist/iwebplayer-s.jsplugin.zip`（版本 `1.3.12-dev`） |
| 断点审计 | `npm run audit:breakpoints -- --strict` | ✅ 未发现跨断点带缺失或不一致 |
| 行尾 / 空白 | `git -c core.whitespace=cr-at-eol diff --check` | ✅ 通过（`miot.js`/`playlist.js`/`utils.js` 纯 CRLF、`index.html` 纯 LF 均保持） |
| 内联脚本 | 抽取 `index.html` 3 个内联 `<script>` 逐个 `node --check` | ✅ 通过 |

---

## 五、本次动作清单

**已做**

1. `static/miot.js`（+164）：切设备备份/还原、幽灵态隔离、`togglePlay` 拦截、WS 退避重连 + 轮询兜底、`disconnectStatusWs` 清定时器并屏蔽 `onclose`、新增 `resumeAfterForeground()`。
2. `static/playlist.js`（±36）：最近歌单缓存 4 + 渲染剔除当前取 3；角标改读 `playback.positions.*.history`（`resume_history` 降级为兼容兜底）；云端断点写入同一份记录。
3. `static/index.html`（+11）：`visibilitychange` 回前台调用 `resumeAfterForeground()`；实时角标图标按续播方式区分云时钟/秒表。
4. `static/utils.js`（+21）：`setupMediaSession` 的 play/pause/seek 按设备分流（小爱模式转给 `MiotManager`）。
5. 新增 `tests/miot-switch.test.ts`（12 例）。
6. 版本号 `1.3.10-dev` → `1.3.12-dev`：`plugin.json`、`package.json`、`package-lock.json`(2 处)、`README.md`(badge + 2 处 zip 名 + 1 处陈旧文字)、`DEV_RELEASE_NOTES.md`(标题 + 新条目)、`AGENT.md`(版本表 6 行 + 已发生列表 + 约定 8 交叉引用 + 评估文档清单)。
7. 新建本评估文档；新建 `docs/iWP-S-1.3.12-Dev-记录.md`（约定 11）。

**未做（及原因）**

- 不跟 `getPlHistory` 劫持与「普通歌单只留最后一首」（本仓库无该模块，且会降低我们的恢复能力）。
- 不跟动态注入 CSS 隐藏高亮行时钟（渲染层已有门禁，无对象可改）。
- 不引入「首次活跃自动定位到歌单」（新行为，会搬走用户视野）。
- 不改 `manifest.json`（CI 维护）；不动 CI 版本 / tag / 构建序号逻辑。
