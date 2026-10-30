# iWP-S 1.3.12 Dev 记录

> **本文件约定**：同一大版本（`1.3.12`）内的**所有改动都记在这里**。每条用三级标题 `### <构建号>-Dev　<提交短哈希>　　<类型标签>`，
> 下面依次 `**概述**：` / `**用户需求**：` / `**改造思路**：`，末行引用式元信息（日期 ｜ 提交 ｜ 文件）。
> 类型标签：`⚙️ 功能` · `✅ 布局` · `🎨 外观` · `🐞 修复` · `🚀 性能·构建` · `🏗 重构` · `🧪 工具` · `♻️ 回退` · `📄 文档`。
> 1.3.10 及更早见 `iWP-S-1.3.10-Dev-记录.md`；上游跟进评估见 `IWP-1.3.10-1.3.12上游跟进评估.md`。

## 速查索引

| 构建 | 提交 | 概述 | 类型 |
| :--: | :--: | --- | --- |
| 1 | `59494b9` | 跟进上游 v1.3.11/v1.3.12：小爱切设备现场备份还原 + 幽灵态隔离 + WS 重连与轮询兜底；补锁屏键分流、回前台查活；秒表角标与播放器统一数据源；最近歌单留一格；base 升到 1.3.12-dev | 🐞 修复·跟进上游 |

> 共 **1** 条改动。

---

## 阶段 1 · 跟进上游 v1.3.11 / v1.3.12

### 1.3.12.01-Dev　59494b9　　🐞 修复·跟进上游

**概述**：跟进上游 v1.3.11 → v1.3.12 —— 移植**小爱音箱的设备接管**（切走时本机闭嘴并备份现场、切回落时按原样还原）、**幽灵态隔离**（空闲音箱推来的残影不许劫持界面）、**WS 指数退避重连 + HTTP 轮询兜底**；本分支另补两处 APK 专属缺口（**锁屏键按设备分流**、**回前台主动查活**）；并把列表秒表角标与播放器恢复进度**统一到同一份数据源**、最近歌单固定区多留一格；base 版本提升为 `1.3.12-dev`

**用户需求**：「上游更新了」→ 按约定 8 先查 `docs/` 既有判据（1.3.9/1.3.10 两次跟进记录、多端适配原则），再逐项对照本仓库代码，确认范围后用户答复「都做」。

**改造思路**：
- **①小爱切设备不再双声**（上游 v1.3.12，`miot.js` `selectDevice`）：
  - 切向小爱（`local → miot`）时先把本机现场备份进 `_savedLocalState`（歌单 / 索引 / 进度 / 是否在放），再 `audioEl.pause()`；
  - 切回本机时还原现场：若看小爱期间已切到别的歌单，先 `switchPlaylistSilently()` 静默切回（该函数同步设置 `songList`，所以按索引起播没有竞态），再 `playSong(index, wasPlaying, time, { resumeKind: 'session' })`；
  - **必须带 `resumeKind: 'session'`**：这是 1.3.9 引入的「会话恢复」豁免，否则 autoResume 关闭时进度会被 `restoreProgress` 归零；
  - 兜底：现场被清但播放器仍挂着 src 时直接唤醒。
- **②幽灵态隔离**（上游 v1.3.12，`syncUIWithMiotStatus`）：
  - 判定 `isGhostState = !_hasAutoJumped && !isPlaying`：刚切到空闲音箱时，后端仍会推它「上一次的残影」（旧歌名 / 旧进度）；
  - 幽灵态下：进度与总时长归零（进度条 `0%`、时长 `00:00`）、**彻底屏蔽自动跟随切歌**；
  - `_hasAutoJumped` 在 `init()` 冷启动与每次切向小爱时重置为 `false`；
  - **只借语义、不借功能**：上游靠这个标记在「首次活跃」时自动跳到包含该歌的歌单（会搬走用户视野），本仓库从未移植、本次也不引入，注释里已写明。
- **③幽灵态下按播放不再唤醒音箱的旧歌**（上游 v1.3.12，`togglePlay`）：
  - `!_hasAutoJumped && !window.isPlaying` 时，直接把 `window.currentIndex` 那首 `playSong(..., true)` 推给音箱（`playSong` 内部有 MIoT 分流，会走 `playPlaylist` / 打包虚拟列表），而不是发无脑 `toggle` 让音箱自己唤醒「脑子里那首上次的歌」。
- **④断线不再冻屏**（上游 v1.3.12，`connectStatusWs` / `disconnectStatusWs`）：
  - 新增 `startFallbackPolling()`：WS 断线期间每 2 秒拉一次 `/player/status`，任一条通就恢复；切回本机或换设备时自动停；
  - `onclose` 里按 `min(1s × 2^n, 15s)` 指数退避重连，`onopen` 清零退避并停掉轮询；
  - `disconnectStatusWs` 主动断开前把 `onclose` 置 null（否则会触发重连），并一并清 `reconnectTimer` / `pollTimer`。
- **⑤锁屏键按设备分流**（本分支补充，`utils.js` `setupMediaSession`）：
  - 以前 `play` / `pause` / `seekto` 永远驱动 `audioEl`；小爱模式下锁屏显示的是音箱那首（miot 分支照样 `updateMediaSession`），一按播放**本机开口** → 与音箱双声；
  - 现在 `isMiotDevice()` 为真时把 play/pause 转给 `MiotManager.togglePlay()`、seek 转给 `seekTo()`；上一首/下一首本来经 `playSong` 走推送，无需改动。
- **⑥回前台主动查活**（本分支补充，`miot.js` `resumeAfterForeground` + `index.html` `visibilitychange`）：
  - App 被冻结 / 换网回来时，socket 常是「对端已断、本地没收到 close」的半死状态，要等 30 秒 ping 超时才自愈；
  - 回到前台：`CLOSED/CLOSING/无 socket` → 立刻补连；`OPEN` → 补拉一次 `/player/status` 校准；`CONNECTING` → 不插队。
- **⑦秒表角标与播放器统一数据源**（上游 v1.3.11，落到我们的模型）：
  - 角标原先读 `localStorage` 的 `iwebplayer-s.resume_history`，**只有「云端续播」那条路会写**；而播放器恢复读 `playback.positions.<歌单>.history`；
  - 结果：「本地续播 / 全局自动记忆」的歌单，播放时角标由 `timeupdate` 画出来，但**任何一次 `renderPlaylist()`（全仓 23 处）或刷新后角标就消失**，进度却照样能恢复；
  - 现在渲染直接读 `playback.positions.<歌单>.history`（`resume_history` 降级为「老版本兼容」兜底），云端断点也写入同一份记录（上限 5 首，与 `timeupdate` 一致）；
  - `index.html` 的实时角标图标同步按续播方式区分（云端 = 云时钟，本地/自动记忆 = 秒表），与渲染层一致。
- **⑧最近歌单留一格**（上游 v1.3.11，`playlist.js`）：缓存 3 → 4，渲染时先剔除「当前正在看的歌单」再取前 3 —— 否则第一颗胶囊永远是当前歌单，点了等于没点。
- **不跟 / 不适用**：
  - 上游 `getPlHistory` 劫持（未记忆返回空、开启只留最后一首）：本仓库无 `ProgressManager`，且我们「最后一首 → 任意曲目历史」的恢复能力比上游强，跟了是降级；
  - 动态注入 CSS 强制隐藏高亮行时钟、`playSong` 起始清行：我们渲染层已有「真会记忆才画角标」的门禁，无对象可改；
  - `resumeLocal !== 'off'` 无视全局开关：`shouldRememberProgress` 的 OR 语义已等价。
- **测试**：新增 `tests/miot-switch.test.ts`（12 例）——切设备备份/还原（在放、暂停、歌单已变三种）、幽灵态隔离（残影不劫持 + 活跃后恢复正常同步）、幽灵态下按播放不发 toggle、WS 断线排重连与轮询、主动断开不重连、回前台三种状态（半死/存活/本机）。
- **版本号**：按约定 8 把 base 提到 `1.3.12-dev`，同步 `plugin.json`、`package.json`、`package-lock.json`(2 处)、`README.md`(badge + 2 处 zip 名 + 1 处陈旧文字)、`DEV_RELEASE_NOTES.md`(标题 + 新条目)、`AGENT.md`(版本表 6 行 + 已发生列表 + 约定 8 交叉引用 + 评估文档清单)。

> `2026-10-30` ｜ `fix(miot): follow upstream v1.3.11/v1.3.12 (device handover, ghost state, ws reconnect) + apk lockscreen/foreground; bump base to 1.3.12-dev` ｜ 文件：`static/miot.js`、`static/playlist.js`、`static/index.html`、`static/utils.js`、`tests/miot-switch.test.ts`、`plugin.json`、`package.json`、`package-lock.json`、`README.md`、`DEV_RELEASE_NOTES.md`、`AGENT.md`、`docs/IWP-1.3.10-1.3.12上游跟进评估.md`
>
> 验证：`npx tsc --noEmit` ✅｜`npm test` ✅（6 文件 / 84 用例）｜`npm run build` ✅（版本 `1.3.12-dev`，716.6 KB）｜`npm run audit:breakpoints -- --strict` ✅｜`git -c core.whitespace=cr-at-eol diff --check` ✅｜`index.html` 三个内联 `<script>` 逐个 `node --check` ✅
>
> 行尾：`index.html` 保持纯 LF、`miot.js`/`playlist.js`/`utils.js` 保持纯 CRLF（全部字节级替换，`git diff --stat` 无全文改动）。
>
> 待实测（需真机 + 小爱音箱）：① 播放中切到小爱，本机是否立刻静音、无重叠；② 切回本机是否回到原来的歌与进度，且「切走前暂停」时回来仍是暂停；③ 切到**空闲**音箱时界面是否不再显示它上次那首歌，按播放是否推的是界面这首；④ 拔网/断 WS 后进度是否还能靠轮询继续走；⑤ 小爱模式下锁屏按播放是否驱动音箱而不是本机。
