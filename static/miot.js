// static/miot.js
(function(window) {
    'use strict';

    function getPushPlaylistSignature(currentList) {
        return (Array.isArray(currentList) ? currentList : []).map(song => {
            let source = song && song.source_data;
            if (source && typeof source === 'object') {
                try { source = JSON.stringify(source); } catch (e) { source = ''; }
            }
            return [
                song && song.id || '',
                song && song.plugin_entry_path || '',
                source || '',
                song && song.name || ''
            ].join('|');
        }).join('||');
    }

    // 🌟 MIoT 智能音箱全局管理器
    window.MiotManager = {
        devices: [],
        hasMiotPlugin: true, // 🌟 新增：标记是否安装了插件
        currentDevice: {
            id: localStorage.getItem('iwebplayer-s.target_device') || 'local',
            type: localStorage.getItem('iwebplayer-s.target_device_type') || 'local',
            accountId: localStorage.getItem('iwebplayer-s.target_account') || '',
            name: '本机'
        },
        wsStatus: null,
        pingTimer: null,
        reconnectTimer: null, // 🌟 跟进上游 v1.3.12：WS 断线的退避重连定时器
        pollTimer: null,      // 🌟 跟进上游 v1.3.12：WS 断线期间的 HTTP 轮询兜底

        // 🌟 虚拟时钟引擎参数
        virtualClockId: null,
        lastWsPos: 0,
        lastWsDuration: 0,
        lastWsTime: 0,
        lastWsSpeed: 1,
        isWsPlaying: false,
        _stateLockTime: 0,
        _seekLockTime: 0,
        _maxEstPos: 0,
        // 🌟 跟进上游 v1.3.12
        //    _savedLocalState：切向小爱时备份的本机现场（歌单/索引/进度/是否在放）
        //    _hasAutoJumped：这台音箱这次是否真的活跃过。false = 幽灵态，后端推来的都是残影
        _savedLocalState: null,
        _hasAutoJumped: false,
        _pushPlaylistSignature: '',
        _pushPlaylistId: null,

        // 初始化入口
        init: async function() {
            await this.loadDevices();

            // 🌟 推送歌单旧名迁移：等歌单元数据加载完，静默尝试一次改名（幂等，只在发现旧名时才发请求）。
            //    不去猴补丁 reloadGlobalData，避免侵入别处逻辑；推送前还会再试一次。
            setTimeout(() => { this.migrateLegacyPushPlaylist().catch(() => {}); }, 6000);

            // 🌟 新增：读取偏好设置，决定默认启动设备
            const prefs = typeof window.getPreferences === 'function' ? window.getPreferences() : {};
            const defDevSetting = prefs.defaultDevice || 'last';

            if (defDevSetting === 'local') {
                this.currentDevice = { id: 'local', type: 'local', accountId: '', name: '本机' };
            } else if (defDevSetting.startsWith('miot:')) {
                const targetDevId = defDevSetting.replace('miot:', '');
                const foundDev = this.devices.find(d => d.deviceID === targetDevId);
                if (foundDev) {
                    this.currentDevice = {
                        id: foundDev.deviceID,
                        type: 'miot',
                        accountId: foundDev.account_id,
                        name: foundDev.name
                    };
                } else {
                    // 如果设定的音箱下线或被删，回退至“本机”
                    this.currentDevice = { id: 'local', type: 'local', accountId: '', name: '本机' };
                }
            }

            this.renderDeviceList();
            this.bindEvents();
            // ...

            if (this.currentDevice && this.currentDevice.type === 'miot') {
                document.body.classList.add('miot-mode');
                this._hasAutoJumped = false; // 冷启动连上音箱，同样从幽灵态开始
                this.connectStatusWs(this.currentDevice.accountId, this.currentDevice.id);
                this.startVirtualClock();
            }
        },

        // 从后端探测并拉取设备列表
        loadDevices: async function() {
            try {
                const res = await fetch('/api/v1/jsplugin/miot/mina/devices');
                // 🌟 如果报 404/403，说明没装插件或者没启用
                if (!res.ok) {
                    this.hasMiotPlugin = false;
                    return;
                }

                const resJson = await res.json();
                if (!resJson.success || !resJson.data) {
                    this.hasMiotPlugin = false;
                    return;
                }

                this.hasMiotPlugin = true;
                this.devices = [];
                resJson.data.forEach(account => {
                    if (account.devices && account.devices.length > 0) {
                        account.devices.forEach(dev => {
                            // 🌟 默认附加一个 is_playing = false 属性
                            this.devices.push({ ...dev, account_id: account.account_id, is_playing: false });
                        });
                    }
                });

                // 🌟 核心突破：不阻塞主流程，异步并发查询所有在线设备的播放状态
                const statusPromises = this.devices.map(async (dev) => {
                    if (dev.presence === 'online') {
                        try {
                            const statusRes = await fetch(`/api/v1/jsplugin/miot/player/status?account_id=${dev.account_id}&device_id=${dev.deviceID}`);
                            if (statusRes.ok) {
                                const statusJson = await statusRes.json();
                                if (statusJson.success && statusJson.data && statusJson.data.state === 'playing') {
                                    dev.is_playing = true; // 查到正在播放，打上标记！
                                }
                            }
                        } catch(e) {}
                    }
                });

                // 🌟 状态全部查完后，静默触发一次 UI 重绘（用户感知：瞬间出列表，半秒后有个图标变成了跳动波浪）
                Promise.all(statusPromises).then(() => {
                    this.renderDeviceList();
                });

            } catch (e) {
                this.hasMiotPlugin = false;
                console.warn("[MIoT] 设备拉取失败或未安装插件", e);
            }
        },

        // 渲染设备下拉框 HTML
        renderDeviceList: function() {
            const deviceOpts = document.getElementById('device-opts');
            const deviceVal = document.getElementById('device-val');
            if (!deviceOpts || !deviceVal) return;

            const isMobile = window.isIOS || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
            const localIcon = isMobile
                ? `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; flex-shrink: 0;"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>`
                : `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; flex-shrink: 0;"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>`;

            let html = `
                <li class="select-option ${this.currentDevice.id === 'local' ? 'active' : ''}" data-value="local" data-type="local" data-name="本机">
                    <div style="display: flex; align-items: center; width: 100%;">
                        ${localIcon}
                        <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">本机</span>
                    </div>
                </li>
            `;

            if (!this.hasMiotPlugin || this.devices.length === 0) {
                const tipText = !this.hasMiotPlugin ? '小爱音箱 <span style="font-size: 11px; opacity: 0.6;">(未启用插件)</span>' : '小爱音箱 <span style="font-size: 11px; opacity: 0.6;">(未发现设备)</span>';
                html += `
                <li class="select-option disabled-text" data-type="disabled">
                    <div style="display: flex; align-items: center; width: 100%;">
                        <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; flex-shrink: 0;">
                            <rect x="4" y="2" width="16" height="20" rx="4" ry="4"></rect>
                            <line x1="12" y1="18" x2="12.01" y2="18" stroke-width="3"></line>
                        </svg>
                        <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${tipText}</span>
                    </div>
                </li>`;
            } else {
                this.devices.forEach(dev => {
                    const isOnline = dev.presence === 'online';
                    const dotColor = isOnline ? '#10b981' : 'var(--text-sub)';
                    const isActive = this.currentDevice.id === dev.deviceID;

                    if (isActive) this.currentDevice.name = dev.name;

                    // 🌟 动态计算 SVG：如果正在播放，显示粉红色跳动波浪！
                    let iconHtml = '';
                    if (dev.is_playing) {
                        iconHtml = `
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="var(--primary)" style="margin-right: 4px; flex-shrink: 0;">
                                <rect x="5" y="10" width="3" height="10" class="eq-bar eq-bar-1"></rect>
                                <rect x="10.5" y="5" width="3" height="15" class="eq-bar eq-bar-2"></rect>
                                <rect x="16" y="12" width="3" height="8" class="eq-bar eq-bar-3"></rect>
                            </svg>
                        `;
                    } else {
                        iconHtml = `
                            <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 4px; flex-shrink: 0;">
                                <rect x="4" y="2" width="16" height="20" rx="4" ry="4"></rect>
                                <circle cx="12" cy="14" r="3" fill="${dotColor}" stroke="none"></circle>
                                <line x1="12" y1="6" x2="12" y2="6.01" stroke-width="3"></line>
                            </svg>
                        `;
                    }

                    // 💡 如果在播放，连带字体也会变成粉红色粗体以示高亮
                    const textStyle = dev.is_playing ? 'color: var(--primary); font-weight: bold;' : '';

                    html += `
                    <li class="select-option ${isActive ? 'active' : ''}" data-value="${window.escapeHtml(dev.deviceID)}" data-account="${window.escapeHtml(dev.account_id)}" data-type="miot" data-name="${window.escapeHtml(dev.name)}" ${!isOnline ? 'style="opacity: 0.6;"' : ''}>
                        <div style="display: flex; align-items: center; width: 100%;">
                            ${iconHtml}
                            <span style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ${textStyle}">${window.escapeHtml(dev.name)}</span>
                        </div>
                    </li>`;
                });
            }

            deviceOpts.innerHTML = html;
            deviceVal.innerText = this.currentDevice.name;
            deviceVal.dataset.value = this.currentDevice.id;
        },

        // 绑定下拉框点击事件
        bindEvents: function() {
            const deviceOpts = document.getElementById('device-opts');
            if (!deviceOpts) return;

            deviceOpts.addEventListener('click', (e) => {
                const li = e.target.closest('.select-option');
                if (!li) return;
                e.stopPropagation();

                // 🌟 拦截：点击占位提示项时，弹出引导，不进行设备切换
                if (li.dataset.type === 'disabled') {
                    deviceOpts.classList.remove('show');
                    if (!this.hasMiotPlugin) {
                        if (window.showToast) window.showToast('💡 请先在 SongLoft 主程序中安装并配置 "智能音箱" 插件');
                    } else {
                        if (window.showToast) window.showToast("💡 插件已启用，但您的账号下暂未发现智能音箱");
                    }
                    return;
                }

                const id = li.dataset.value;
                const type = li.dataset.type || 'local';
                const accountId = li.dataset.account || '';
                const name = li.dataset.name || '本机';

                deviceOpts.querySelectorAll('.select-option').forEach(el => el.classList.remove('active'));
                li.classList.add('active');

                this.selectDevice(id, type, accountId, name);
                deviceOpts.classList.remove('show');
            });
        },

        // 核心切换逻辑
        selectDevice: function(id, type, accountId, name) {
            // 🌟 跟进上游 v1.3.12：切向小爱时本机必须立刻闭嘴（否则音箱 + 本机双声），
            //    并把本机现场原样备份下来，切回来时照着还原。
            const prevType = this.currentDevice.type;
            const audioEl = document.getElementById('audio');

            if (prevType === 'local' && type === 'miot') {
                this._savedLocalState = {
                    playlist: window.currentPlaylist,
                    index: window.currentIndex,
                    time: audioEl ? audioEl.currentTime : 0,
                    wasPlaying: !!(audioEl && !audioEl.paused)
                };
                if (audioEl && !audioEl.paused) audioEl.pause();
            }

            this.currentDevice = { id, type, accountId, name };
            const deviceVal = document.getElementById('device-val');
            if (deviceVal) {
                deviceVal.innerText = name;
                deviceVal.dataset.value = id;
            }
            localStorage.setItem('iwebplayer-s.target_device', id);
            localStorage.setItem('iwebplayer-s.target_device_type', type);
            localStorage.setItem('iwebplayer-s.target_account', accountId);

            if (window.showToast) window.showToast(`✅ 已切换至：${name}`);

            // 🌟 新增：动态切换 body 的隐身披风
            if (type === 'miot') {
                document.body.classList.add('miot-mode');
            } else {
                document.body.classList.remove('miot-mode');
            }

            if (type === 'miot') {
                // 每次切向小爱都重新进入幽灵态，等它真的开始播放再采信它推来的歌
                this._hasAutoJumped = false;
                this.connectStatusWs(accountId, id);
                this.startVirtualClock();
            } else {
                this.disconnectStatusWs();
                this.stopVirtualClock();

                // 恢复本机的独立音量数值
                const localVol = localStorage.getItem('iwebplayer-s.player_volume') || 100;
                const volSlider = document.getElementById('volume-slider');
                const volText = document.getElementById('volume-text');
                const audioEl = document.getElementById('audio');

                if (volSlider) volSlider.value = localVol;
                if (volText) volText.innerText = localVol + '%';
                if (window.updateVolumeIcon) window.updateVolumeIcon(localVol);
                if (audioEl) audioEl.volume = localVol / 100;

                // 🌟 核心新增：切回本机时，强行把本机的独立播放顺序从缓存里恢复回来！
                const storedMode = parseInt(localStorage.getItem('iwebplayer-s.local_play_mode'));
                window.playMode = isNaN(storedMode) ? 1 : storedMode;
                if (window.updatePlayModeUI) window.updatePlayModeUI();

                // 🌟 跟进上游 v1.3.12：还原本机现场。
                //    严格按「切走前是否在放」决定起不起播——切走前是暂停，切回来也得是暂停。
                if (this._savedLocalState && typeof window.playSong === 'function') {
                    const { playlist, index, time, wasPlaying } = this._savedLocalState;
                    if (index !== -1) {
                        // 看小爱期间用户可能已切到别的歌单，先静默切回来，避免点错列表
                        if (playlist && window.currentPlaylist !== playlist && typeof window.switchPlaylistSilently === 'function') {
                            window.switchPlaylistSilently(playlist);
                        }
                        window.playSong(index, !!wasPlaying, time, { resumeKind: 'session' });
                    }
                    this._savedLocalState = null;
                } else if (audioEl && audioEl.src && audioEl.src !== window.location.href) {
                    // 兜底：现场被清掉了但播放器还挂着上一首，直接唤醒
                    audioEl.play().catch(() => {});
                    if (window.updatePlayButtonUI) window.updatePlayButtonUI(true);
                }
            }

            // 强行刷新一次底部按钮，防止切回来后图标错乱
            if (window.updatePlayButtonUI) window.updatePlayButtonUI(window.isPlaying);
            if (window.updateVolumeBtnUI) window.updateVolumeBtnUI(); // 🌟 新增：切设备时刷新音量图标
        },

        // 向小爱音箱下发播放指令
        playPlaylist: async function(playlistId, startIndex) {
            // 🌟 动态映射当前播放模式
            const modeMap = { 0: 'order', 1: 'loop', 2: 'random', 3: 'single' };
            const currentModeStr = modeMap[window.playMode] || 'order';

            const payload = {
                account_id: this.currentDevice.accountId,
                device_id: this.currentDevice.id,
                playlist_id: playlistId,
                start_index: startIndex,
                play_mode: currentModeStr
            };

            if (window.showToast) window.showToast("🎵 正在呼叫音箱播放...");

            // 🌟 1. 乐观更新：立刻让图标变成“暂停(播放中)”形状，不等待网络返回
            if (window.updatePlayButtonUI) window.updatePlayButtonUI(true);
            this.isWsPlaying = true;
            this.lastWsPos = 0;       // 🌟 强行清空上一首歌的进度缓存
            this.lastWsDuration = 0;  // 🌟 归零总时长，挂起虚拟时钟，静静等待 WebSocket 的真实推送唤醒！
            this._maxEstPos = 0;      // 🌟 新增：强制清空虚拟时钟的最高水位线，避免上一首歌的进度污染新歌

            // 🌟 同步让下拉框里的设备图标变成跳动波浪！
            const targetDev = this.devices.find(d => d.deviceID === this.currentDevice.id);
            if (targetDev && !targetDev.is_playing) {
                targetDev.is_playing = true;
                this.renderDeviceList();
            }

            try {
                const res = await fetch('/api/v1/jsplugin/miot/player/play', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                const data = await res.json();
                if (!data.success) {
                    if (window.showToast) window.showToast("❌ 音箱拒绝播放: " + (data.msg || ""));
                    if (window.updatePlayButtonUI) window.updatePlayButtonUI(false);
                }
            } catch (e) {
                if (window.showToast) window.showToast("❌ 推送指令发送失败");
                if (window.updatePlayButtonUI) window.updatePlayButtonUI(false);
            }
        },

        // 向小爱音箱下发 暂停/继续 指令
        togglePlay: async function() {
            if (this.currentDevice.type !== 'miot') return;

            // 🌟 跟进上游 v1.3.12：幽灵态下的无脑 toggle 拦截。
            //    刚切到一台空闲音箱时发 toggle，音箱会自己唤醒「脑子里那首上次的歌」，
            //    和界面高亮的完全对不上。此时应当把界面这首当作新歌推过去。
            if (!this._hasAutoJumped && !window.isPlaying) {
                if (window.currentIndex !== -1 && typeof window.playSong === 'function') {
                    window.playSong(window.currentIndex, true);
                    return;
                }
            }

            // 🌟 1. 明确我们期望的目标状态 (想播放设为 true，想暂停设为 false)
            const targetState = !window.isPlaying;

            // 🌟 2. 乐观更新：立刻翻转图标，并加锁 4000 毫秒（拒绝听信滞后的 WebSocket 推送）
            this._stateLockTime = Date.now() + 4000;
            this.isWsPlaying = targetState;
            // 🌟 恢复播放时把物理时间锚点拉到此刻，避免暂停期间的时间差被计入进度
            if (targetState) this.lastWsTime = performance.now();
            if (window.updatePlayButtonUI) window.updatePlayButtonUI(targetState);

            // 🌟 同步更新下拉框里的图标
            const targetDev = this.devices.find(d => d.deviceID === this.currentDevice.id);
            if (targetDev && targetDev.is_playing !== targetState) {
                targetDev.is_playing = targetState;
                this.renderDeviceList();
            }

            try {
                // 发送无脑翻转的 toggle 指令
                const res = await fetch(`/api/v1/jsplugin/miot/player/toggle?account_id=${this.currentDevice.accountId}&device_id=${this.currentDevice.id}`, {
                    method: 'POST'
                });

                const data = await res.json();

                // 🌟 3. 终极纠偏黑科技：检查后端的翻转结果是不是我们想要的！
                if (data && data.success && data.data && data.data.state) {
                    const actualBackendState = data.data.state === 'playing';

                    // 如果后端因为缓存错乱，翻转成了相反的状态，我们毫秒级自动帮用户“再补一枪”！
                    if (actualBackendState !== targetState) {
                        console.warn(`[MIoT] 智能纠偏：后端无脑翻转导致状态(${data.data.state})与目标相反，自动补发纠正指令！`);
                        await fetch(`/api/v1/jsplugin/miot/player/toggle?account_id=${this.currentDevice.accountId}&device_id=${this.currentDevice.id}`, {
                            method: 'POST'
                        });
                    }
                }
            } catch (e) {
                // 网络异常，解锁并撤销状态
                this._stateLockTime = 0;
                this.isWsPlaying = !targetState;
                if (window.updatePlayButtonUI) window.updatePlayButtonUI(!targetState);
            }
        },

        // 🌟 推送歌单命名：v1.3.5 起为 iWP-S推送；旧名 iWebPlayer-S推送 会自动改名迁移
        PUSH_PLAYLIST_NAME: 'iWP-S推送',
        LEGACY_PUSH_PLAYLIST_NAMES: ['iWebPlayer-S推送'],

        // 🌟 旧推送歌单自动改名：宿主支持 PUT /api/v1/playlists/{id} { name }
        //    （App 的「重命名歌单」用的就是它），因此直接改名即可 —— 不删歌单、不打断音箱当前播放。
        // 🔍 推送歌单查找：先查内存 meta，查不到再直接问宿主（自动创建的歌单可能不在 meta 里）
        fetchPushPlaylistsFromHost: async function() {
            const match = (list) => (list || []).filter(p => p && (p.name === this.PUSH_PLAYLIST_NAME
                || this.LEGACY_PUSH_PLAYLIST_NAMES.indexOf(p.name) !== -1));
            const fromMeta = match(window.playlistMeta);
            if (fromMeta.length > 0) return fromMeta;
            const urls = [];
            if (window.API && window.API.list) urls.push(`${window.API.list}?action=meta_bulk`);
            urls.push('/api/v1/playlists');
            for (const url of urls) {
                try {
                    const res = await fetch(url);
                    if (!res.ok) continue;
                    const data = await res.json();
                    const list = Array.isArray(data) ? data : (data._playlist_meta || data.playlists || data.data || []);
                    const found = match(list);
                    if (found.length > 0) return found;
                } catch (e) {}
            }
            return [];
        },

        migrateLegacyPushPlaylist: async function() {
            try {
                const all = await this.fetchPushPlaylistsFromHost();
                const legacy = all.filter(p => this.LEGACY_PUSH_PLAYLIST_NAMES.indexOf(p.name) !== -1);
                if (legacy.length === 0) return false;
                if (all.some(p => p.name === this.PUSH_PLAYLIST_NAME)) return false; // 已有新名歌单，避免重名冲突
                const target = legacy[0];
                const res = await fetch(`/api/v1/playlists/${target.id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: this.PUSH_PLAYLIST_NAME })
                });
                if (res.ok) {
                    // 🌟 改名成功后同步内存：歌单键名、元数据、当前歌单，并重绘下拉，
                    //    否则界面仍会显示旧名（要等下一次整库刷新才变）。
                    const oldName = target.name;
                    target.name = this.PUSH_PLAYLIST_NAME;
                    if (window.allPlaylists && window.allPlaylists[oldName] !== undefined) {
                        window.allPlaylists[this.PUSH_PLAYLIST_NAME] = window.allPlaylists[oldName];
                        delete window.allPlaylists[oldName];
                    }
                    if (window.currentPlaylist === oldName) window.currentPlaylist = this.PUSH_PLAYLIST_NAME;
                    if (typeof window.initPlaylistDropdown === 'function') window.initPlaylistDropdown();
                    console.log('[MIoT] 推送歌单已改名:', oldName, '→', this.PUSH_PLAYLIST_NAME);
                    return true;
                }
                console.warn('[MIoT] 推送歌单改名失败(状态码', res.status, ')，将由下次推送时重建为新名');
            } catch (e) {
                console.warn('[MIoT] 推送歌单改名异常:', e);
            }
            return false;
        },

        // 🌟 新增：将前端的虚拟列表，动态打包注入到专属推送歌单中！
        syncListToPushPlaylist: async function(currentList) {
            try {
                const PUSH_PLAYLIST_NAME = this.PUSH_PLAYLIST_NAME;
                const LEGACY_PUSH_PLAYLIST_NAMES = this.LEGACY_PUSH_PLAYLIST_NAMES;
                const isPushPlaylist = (pl) => !!pl
                    && (pl.name === PUSH_PLAYLIST_NAME || LEGACY_PUSH_PLAYLIST_NAMES.indexOf(pl.name) !== -1);

                // 🌟 0. 先做旧名迁移：直接改名（宿主支持），而不是等重建时删了再建
                await this.migrateLegacyPushPlaylist();
                const currentSignature = getPushPlaylistSignature(currentList);
                const knownPushPlaylist = Array.isArray(window.playlistMeta)
                    ? window.playlistMeta.find(isPushPlaylist)
                    : null;
                const cachedPlaylistStillExists = !Array.isArray(window.playlistMeta)
                    || Boolean(knownPushPlaylist && knownPushPlaylist.id === this._pushPlaylistId);
                if (this._pushPlaylistId
                    && this._pushPlaylistSignature === currentSignature
                    && cachedPlaylistStillExists) {
                    return this._pushPlaylistId;
                }

                // 1. 只在虚拟列表内容变化或服务端歌单失效时重建推送歌单
                // 🌟 用宿主侧查找（meta 可能不含自动歌单）：新旧名一并清理，保证只剩一个推送歌单
                const pushPls = await this.fetchPushPlaylistsFromHost();
                const pushPl = pushPls.find(p => p.name === PUSH_PLAYLIST_NAME) || pushPls[0] || null;
                if (!pushPl && this._pushPlaylistId) this._pushPlaylistId = null;
                for (const pl of pushPls) {
                    const delRes = await fetch(`/api/v1/playlists/${pl.id}`, { method: 'DELETE' });
                    if (!delRes.ok) console.warn('[MIoT] 旧推送歌单删除失败:', pl.name, delRes.status);
                }

                // 2. 瞬间重生一个新的同名歌单，拿到它热乎的 playlist_id
                const createRes = await fetch('/api/v1/playlists', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ name: PUSH_PLAYLIST_NAME, type: 'normal' })
                });
                const newData = await createRes.json();
                const plId = newData.id;

                if (!plId) throw new Error("歌单创建失败，未返回 ID");

                // 3. 将前端列表精准分流
                const localSongIds = currentList.filter(s => !s._isOnlineObj).map(s => s.id).filter(Boolean);
                const davSongs = currentList.filter(s => s._isOnlineObj && s.plugin_entry_path === 'dav');
                const lxSongs = currentList.filter(s => s._isOnlineObj && s.plugin_entry_path !== 'dav').map(s => {
                    const payload = { ...s.source_data };
                    payload.quality = window.getBestLxQuality ? window.getBestLxQuality(payload, window.getLxQuality()) : '320k';
                    return payload;
                });

                // 4. 并行火力全开，分通道强行灌库
                const tasks = [];
                if (localSongIds.length > 0) {
                    tasks.push(fetch(`/api/v1/playlists/${plId}/songs`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ song_ids: localSongIds })
                    }));
                }

                if (davSongs.length > 0) {
                    tasks.push((async () => {
                        // WebDAV 必须先向主程序注册 Remote
                        const regRes = await fetch('/api/v1/songs/remote', {
                            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(davSongs)
                        });
                        const regData = await regRes.json();
                        if (regData && regData.songs && regData.songs.length > 0) {
                            const newIds = regData.songs.map(s => s.id);
                            await fetch(`/api/v1/playlists/${plId}/songs`, {
                                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ song_ids: newIds })
                            });
                        }
                    })());
                }

                if (lxSongs.length > 0) {
                    tasks.push(fetch('/api/v1/jsplugin/lxmusic/api/songs/import', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ songs: lxSongs, playlist_id: String(plId), new_playlist_name: "" })
                    }));
                }

                // 阻塞等待灌库完成（非常快，因为是批量接口）
                await Promise.all(tasks);

                // 5. 静默重载全局数据，让前端的内存状态和后端一致 (不加 await！绝不阻塞播放)
                if (typeof window.reloadGlobalData === 'function') {
                    window.reloadGlobalData().catch(e => console.warn(e));
                }

                this._pushPlaylistId = plId;
                this._pushPlaylistSignature = currentSignature;
                return plId; // 立刻返回全新的 ID 给播放器用
            } catch (e) {
                console.error("[MIoT] 打包推送失败", e);
                return null;
            }
        },

        // 🌟 新增：向小爱音箱下发设置音量指令
        setVolume: async function(vol) {
            if (this.currentDevice.type !== 'miot') return;
            try {
                await fetch('/api/v1/jsplugin/miot/mina/volume', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        account_id: this.currentDevice.accountId,
                        device_id: this.currentDevice.id,
                        volume: parseInt(vol)
                    })
                });
            } catch (e) { console.warn("[MIoT] 音量调节失败", e); }
        },

        // 🌟 向小爱音箱下发设置播放速度指令
        setSpeed: async function(speed) {
            if (this.currentDevice.type !== 'miot') return;
            try {
                await fetch('/api/v1/jsplugin/miot/player/speed', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        account_id: this.currentDevice.accountId,
                        device_id: this.currentDevice.id,
                        speed: parseFloat(speed)
                    })
                });
            } catch (e) { console.warn("[MIoT] 速度调节失败", e); }
        },

        // 🌟 向小爱音箱下发调整进度指令
        seekTo: async function(position) {
            if (this.currentDevice.type !== 'miot') return;

            // 1. 乐观更新：立刻拨动本地虚拟时钟，并上锁 3 秒（防网络延迟弹回）
            this.lastWsPos = position;
            this.lastWsTime = performance.now();
            this._maxEstPos = position;
            this._seekLockTime = Date.now() + 3000;

            // 2. 瞬间更新 UI（时间与歌词）
            const timeCurrentEl = document.getElementById('time-current');
            if (timeCurrentEl) timeCurrentEl.innerText = window.formatTime(position);
            if (window.LyricsEngine) window.LyricsEngine.sync(position);

            try {
                await fetch('/api/v1/jsplugin/miot/player/seek', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        account_id: this.currentDevice.accountId,
                        device_id: this.currentDevice.id,
                        position: Math.floor(position) // 保险起见，给音箱传整数
                    })
                });
            } catch (e) { console.warn("[MIoT] 进度跳转失败", e); }
        },

        // 🌟 新增：向小爱音箱下发设置播放模式指令
        setPlayMode: async function(modeIndex) {
            if (this.currentDevice.type !== 'miot') return;
            const modeMap = { 0: 'order', 1: 'loop', 2: 'random', 3: 'single' };
            const targetMode = modeMap[modeIndex] || 'order';
            try {
                await fetch(`/api/v1/jsplugin/miot/player/mode?account_id=${this.currentDevice.accountId}&device_id=${this.currentDevice.id}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ play_mode: targetMode })
                });
            } catch (e) { console.warn("[MIoT] 模式切换失败", e); }
        },

        // 断开 WebSocket
        disconnectStatusWs: function() {
            if (this.wsStatus) {
                this.wsStatus.onclose = null; // 🌟 主动断开时屏蔽 onclose，否则会触发自动重连
                this.wsStatus.close();
                this.wsStatus = null;
            }
            if (this.pingTimer) {
                clearInterval(this.pingTimer);
                this.pingTimer = null;
            }
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            if (this.pollTimer) {
                clearInterval(this.pollTimer);
                this.pollTimer = null;
            }
        },

        // 连接播放状态 WebSocket（带指数退避重连 + HTTP 轮询兜底）
        connectStatusWs: function(accountId, deviceId, retryCount = 0) {
            this.disconnectStatusWs();

            const token = typeof window.getAccessToken === 'function' ? window.getAccessToken() : '';
            if (!token) return;

            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            const wsUrl = `${protocol}//${window.location.host}/api/v1/jsplugin/miot/status/ws?account_id=${accountId}&device_id=${deviceId}&access_token=${token}`;

            // 🌟 跟进上游 v1.3.12：WS 断线时每 2 秒拉一次状态，保证进度/歌名不会冻在断线那一刻
            const startFallbackPolling = () => {
                if (this.pollTimer) return;
                this.pollTimer = setInterval(async () => {
                    // 已经切回本机或换了设备，立刻停止轮询
                    if (this.currentDevice.type !== 'miot' || this.currentDevice.id !== deviceId) {
                        clearInterval(this.pollTimer);
                        this.pollTimer = null;
                        return;
                    }
                    try {
                        const res = await fetch(`/api/v1/jsplugin/miot/player/status?account_id=${accountId}&device_id=${deviceId}`);
                        const data = await res.json();
                        if (data.success && data.data) this.syncUIWithMiotStatus(data.data);
                    } catch (e) {}
                }, 2000);
            };

            try {
                this.wsStatus = new WebSocket(wsUrl);

                this.wsStatus.onopen = () => {
                    retryCount = 0; // 连接成功，重置退避
                    if (this.pollTimer) {
                        clearInterval(this.pollTimer); // WS 活了，立刻停掉 HTTP 兜底
                        this.pollTimer = null;
                    }
                    this.pingTimer = setInterval(() => {
                        if (this.wsStatus && this.wsStatus.readyState === WebSocket.OPEN) {
                            this.wsStatus.send(JSON.stringify({ type: 'ping' }));
                        }
                    }, 30000);
                };

                this.wsStatus.onmessage = (event) => {
                    try {
                        const msg = JSON.parse(event.data);
                        if (msg && msg.type === 'status' && msg.data) {
                            this.syncUIWithMiotStatus(msg.data);
                        }
                    } catch (e) {}
                };

                this.wsStatus.onerror = () => {
                    // onerror 之后浏览器还会触发 onclose，重连统一交给 onclose 处理
                };

                this.wsStatus.onclose = () => {
                    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
                    this.wsStatus = null;

                    // 用户还在这台音箱上才自救：先开轮询稳住 UI，再指数退避重连（1s / 2s / 4s… 上限 15s）
                    if (this.currentDevice.type === 'miot' && this.currentDevice.id === deviceId) {
                        startFallbackPolling();
                        const delay = Math.min(1000 * Math.pow(2, retryCount), 15000);
                        this.reconnectTimer = setTimeout(() => {
                            this.connectStatusWs(accountId, deviceId, retryCount + 1);
                        }, delay);
                    }
                };

            } catch (e) {
                startFallbackPolling();
            }
        },

        // 🌟 回前台唤醒（上游只做了断线重连，没管「半死 socket」这个 WebView 专属坑）：
        //    App 被系统冻结或换了网络后回来，socket 经常是对端已断、本地却没收到 close，
        //    要等 30 秒的 ping 超时才会自愈。这里主动查活：真断了立刻重连，还活着就补拉一次状态校准。
        resumeAfterForeground: function() {
            if (this.currentDevice.type !== 'miot') return;
            const ws = this.wsStatus;
            // CONNECTING(0) 时别插队打架；CLOSING(2)/CLOSED(3) 或压根没有 → 立刻补连
            if (!ws || ws.readyState === 2 || ws.readyState === 3) {
                this.connectStatusWs(this.currentDevice.accountId, this.currentDevice.id);
                return;
            }
            if (ws.readyState !== 1) return;

            fetch(`/api/v1/jsplugin/miot/player/status?account_id=${this.currentDevice.accountId}&device_id=${this.currentDevice.id}`)
                .then(r => r.json())
                .then(data => {
                    if (data && data.success && data.data && this.currentDevice.type === 'miot') {
                        this.syncUIWithMiotStatus(data.data);
                    }
                })
                .catch(() => {});
        },

        // 🌟 3. 神级虚拟时钟：推演真实秒数，实现 60FPS 丝滑滚动
        startVirtualClock: function() {
            if (this.virtualClockId) return;
            const tick = () => {
                // 只有在小爱播放模式、且确实在播放、且获取到了总时长的情况下，才自己推算进度
                if (this.currentDevice.type === 'miot' && this.isWsPlaying && this.lastWsDuration > 0) {
                    const now = performance.now();
                    // 🌟 推算时间必须乘上音箱的真实倍速，否则倍速播放时进度/歌词会越跑越慢
                    let estPos = this.lastWsPos + ((now - this.lastWsTime) / 1000) * (this.lastWsSpeed || 1);
                    if (estPos > this.lastWsDuration) estPos = this.lastWsDuration;

                    // 🌟 防回滚水位线：抹平网络延迟带来的进度倒退
                    if (this._maxEstPos === undefined) this._maxEstPos = 0;
                    if (estPos < this._maxEstPos) {
                        // 倒退在 2 秒以内判定为推送滞后，稳住不动
                        if (this._maxEstPos - estPos < 2) estPos = this._maxEstPos;
                        else this._maxEstPos = estPos; // 倒退很多（拖进度/切歌）才允许重置
                    } else {
                        this._maxEstPos = estPos;
                    }

                    // 🌟 用户正在拖拽进度条时，虚拟时钟绝不覆写界面
                    if (!window.isDragging) {
                        // 平滑更新时间文本
                        const timeCurrentEl = document.getElementById('time-current');
                        if (timeCurrentEl) {
                            const newText = window.formatTime(estPos);
                            if (timeCurrentEl.innerText !== newText) timeCurrentEl.innerText = newText;
                        }

                        // 平滑更新进度条
                        const progressBar = document.getElementById('progress-bar');
                        if (progressBar) {
                            progressBar.style.width = (estPos / this.lastWsDuration * 100) + '%';
                        }

                        // 平滑滚动歌词
                        if (window.LyricsEngine) window.LyricsEngine.sync(estPos);
                    }
                }
                this.virtualClockId = requestAnimationFrame(tick);
            };
            this.virtualClockId = requestAnimationFrame(tick);
        },

        stopVirtualClock: function() {
            if (this.virtualClockId) {
                cancelAnimationFrame(this.virtualClockId);
                this.virtualClockId = null;
            }
        },

        // 接收到后端的真实数据后，修正虚拟时钟的基准线
        syncUIWithMiotStatus: function(data) {
            if (this.currentDevice.type !== 'miot') return;

            let isPlaying = data.state === 'playing';

            // 🌟 状态保护锁：刚点击播放/暂停（4 秒内）时，维持用户的目标状态，忽略滞后的推送
            if (this._stateLockTime && Date.now() < this._stateLockTime) {
                isPlaying = this.isWsPlaying;
            }

            // 🌟 跟进上游 v1.3.12：幽灵态隔离墙。
            //    刚切到一台空闲音箱时，后端仍会推送它「上一次的残影」（旧歌名 / 旧进度），
            //    照单全收会把界面拽去显示一首根本没在放的歌。判定：还没见它活跃过 + 现在没在放 = 幽灵态。
            const isGhostState = !this._hasAutoJumped && !isPlaying;
            if (!isGhostState) this._hasAutoJumped = true;

            let position = isGhostState ? 0 : (parseFloat(data.position) || 0);
            let duration = isGhostState ? 0 : (parseFloat(data.duration) || 0);

            // 🌟 进度保护锁：刚拖拽过进度条（3 秒内）时，拒收服务器传来的落后进度
            if (this._seekLockTime && Date.now() < this._seekLockTime) {
                position = this.lastWsPos;
            }

            // 🌟 2. 不马上粗暴刷新时间！只把数据喂给虚拟时钟
            this.lastWsPos = position;
            this.lastWsDuration = duration;
            this.lastWsTime = performance.now(); // 记录此刻的物理时间锚点
            this.isWsPlaying = isPlaying;
            this.lastWsSpeed = data.speed || 1;  // 🌟 记录音箱的真实倍速（未上报时按 1x）

            // ① 更新不会高频变动的总时长
            const timeDurationEl = document.getElementById('time-duration');
            if (timeDurationEl && duration > 0) {
                const durText = window.formatTime(duration);
                if (timeDurationEl.innerText !== durText) timeDurationEl.innerText = durText;
            } else if (isGhostState && timeDurationEl) {
                timeDurationEl.innerText = '00:00';
            }

            // ② 状态兜底与纠偏（如果乐观更新出错，WS推来的真实状态会纠正图标）
            if (window.isPlaying !== isPlaying) {
                if (window.updatePlayButtonUI) window.updatePlayButtonUI(isPlaying);
            }

            // 🌟 监听真实物理状态，随时纠偏下拉框里的波浪图标！
            const targetDev = this.devices.find(d => d.deviceID === this.currentDevice.id);
            if (targetDev && targetDev.is_playing !== isPlaying) {
                targetDev.is_playing = isPlaying;
                this.renderDeviceList(); // 重新渲染下拉框（因为菜单通常是收起的，所以静默重绘毫无性能损耗）
            }

            // ③ 如果是暂停状态，直接定格界面（拖拽中不覆写）
            if (!isPlaying && !window.isDragging) {
                const timeCurrentEl = document.getElementById('time-current');
                if (timeCurrentEl) timeCurrentEl.innerText = window.formatTime(position);
                const progressBar = document.getElementById('progress-bar');
                if (progressBar) {
                    progressBar.style.width = duration > 0 ? (position / duration * 100) + '%' : '0%';
                }
            }

            // ④ 🤖 自动感知切歌（利用前端原生逻辑更新 UI 并抓取封面歌词）
            if (data.current_song && data.current_song.title) {
                const newSongName = data.current_song.artist ? `${data.current_song.title} - ${data.current_song.artist}` : data.current_song.title;

                // 🌟 幽灵态下这条线绝对不允许跨过：否则每次心跳都会把界面跳去放残影那首歌
                if (!isGhostState && window.currentSongName !== newSongName && window.songList) {
                    this._maxEstPos = 0; // 🌟 音箱自己切歌了，强制重置最高水位线
                    const targetIdx = window.songList.findIndex(item => window.getSongNameObj(item) === newSongName);
                    if (targetIdx !== -1) {
                        // 发现音箱切歌了，通知前端假装“点”了这首歌，但不发送 play 指令
                        if (typeof window.playSong === 'function') {
                            window.playSong(targetIdx, false);
                        }
                    }
                }
            }
            // ⑥ 🤖 同步音量 (避免拖拽时冲突，只判断数值)
            if (data.volume !== undefined) {
                const volSlider = document.getElementById('volume-slider');
                const volText = document.getElementById('volume-text');
                if (volSlider && parseInt(volSlider.value) !== data.volume) {
                    volSlider.value = data.volume;
                    if (volText) volText.innerText = data.volume + '%';
                    if (window.updateVolumeIcon) window.updateVolumeIcon(data.volume);
                }
            }

            // ⑦ 🤖 同步播放模式
            if (data.play_mode) {
                const modeMap = { 'order': 0, 'loop': 1, 'random': 2, 'single': 3, 'single-once': 3 };
                const newMode = modeMap[data.play_mode];
                if (newMode !== undefined && window.playMode !== newMode) {
                    window.playMode = newMode;
                    // 🌟 彻底掐断这里的本地缓存写入，防止音箱的状态污染本机的档案！
                    if (window.updatePlayModeUI) window.updatePlayModeUI();
                }
            }

            // ⑧ 🤖 同步倍速 UI（正在操作倍速面板/配置弹窗时不接受后端覆盖）
            if (data.speed !== undefined && typeof window.updateFpSpeedUI === 'function') {
                const speedPopup = document.getElementById('fp-speed-popup');
                const configModal = document.getElementById('config-modal-backdrop');
                const isOperating = (speedPopup && speedPopup.classList.contains('show')) ||
                                    (configModal && configModal.classList.contains('show'));
                if (!isOperating) {
                    const speedSlider = document.getElementById('fp-speed-slider');
                    const currentUI = speedSlider ? (parseFloat(speedSlider.value) || 1) : null;
                    if (currentUI !== data.speed) window.updateFpSpeedUI(data.speed);
                }
            }
        }
    }; // MiotManager 结束

})(window);