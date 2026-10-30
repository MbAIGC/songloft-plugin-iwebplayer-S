// static/utils.js

(function(window) {
    'use strict';

    // ==========================================
    // 🔐 XSS 防护：HTML/属性双上下文转义
    // 只用于"纯文本"插入 innerHTML 或属性值；
    // 业务文本优先 textContent / createElement。
    // ==========================================
    window.escapeHtml = function(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    };

    // ==========================================
    // 🏛️ 极简纯净版四象限沙盒存储引擎 (ConfigManager)
    // ==========================================
    const defaultConfig = {
        config: {
            preferences: { lockLyric: true, ambientBg: true, highPerf: true, autoResume: false, defaultDevice: 'last' },
            player_state: { volume: 100, playMode: 1, splitMode: true },
            playlist_configs: {},
            playback: { last_active: {}, positions: {}, recent_playlists: [] }
        },
        lxmusic: {
            settings: { quality: '320k', platform_sort: ['wy', 'tx', 'kw', 'kg', 'mg'] },
            search_history: []
        },
        webdav: {
            settings: { mode: 'proxy', default_server: '' },
            roots: {},
            search_history: []
        }
    };

    const cachePool = {};

    window.ConfigManager = {
        getKeyName(ns) {
            return 'iwebplayer-s.' + ns;
        },

        load(ns) {
            if (cachePool[ns]) return cachePool[ns];
            try {
                const stored = localStorage.getItem(this.getKeyName(ns));
                cachePool[ns] = stored ? JSON.parse(stored) : JSON.parse(JSON.stringify(defaultConfig[ns]));
            } catch (e) {
                cachePool[ns] = JSON.parse(JSON.stringify(defaultConfig[ns]));
            }
            return cachePool[ns];
        },

        save(ns) {
            if (cachePool[ns]) {
                localStorage.setItem(this.getKeyName(ns), JSON.stringify(cachePool[ns]));
            }
        },

        get(ns, path) {
            const data = this.load(ns);
            if (!path) return data;
            return path.split('.').reduce((acc, part) => (acc && acc[part] !== undefined) ? acc[part] : undefined, data);
        },

        set(ns, path, value) {
            const data = this.load(ns);
            const parts = path.split('.');
            const last = parts.pop();
            let curr = data;
            parts.forEach(part => {
                if (!curr[part] || typeof curr[part] !== 'object') curr[part] = {};
                curr = curr[part];
            });
            curr[last] = value;
            this.save(ns);
        }
    };


    // ==========================================
    // 🌟 全局工具函数对接新 ConfigManager
    // ==========================================

    window.getPreferences = function() {
        return window.ConfigManager.get('config', 'preferences');
    };

    window.savePreferences = function(newPrefs) {
        const current = window.getPreferences();
        const updated = { ...current, ...newPrefs };
        window.ConfigManager.set('config', 'preferences', updated);
        window.dispatchEvent(new CustomEvent('preferencesUpdated', { detail: updated }));
    };

    window.LX_QUALITY_ORDER = ['master', 'flac24bit', 'flac', '320k', '128k'];

    window.getLxQuality = function() {
        return window.ConfigManager.get('lxmusic', 'settings.quality') || '320k';
    };

    window.getBestLxQuality = function(sourceData, prefQuality) {
        if (!sourceData || !Array.isArray(sourceData.types) || sourceData.types.length === 0) return prefQuality || '320k';
        const availableTypes = sourceData.types.map(t => t.type);
        const prefIdx = window.LX_QUALITY_ORDER.indexOf(prefQuality);
        for (let i = prefIdx; i < window.LX_QUALITY_ORDER.length; i++) {
            if (availableTypes.includes(window.LX_QUALITY_ORDER[i])) return window.LX_QUALITY_ORDER[i];
        }
        return availableTypes[availableTypes.length - 1] || '128k';
    };

    // 🌟 新增：严谨的语义化版本号比对工具 (例如 3.10.1 > 3.7.8)
    // 采用 parseInt 容忍 '3.7.8-beta' 这类带后缀的版本号，避免 Number() 产生 NaN 导致比较失效
    window.compareVersion = function(v1, v2) {
        const p1 = String(v1).split('.').map(x => parseInt(x, 10) || 0);
        const p2 = String(v2).split('.').map(x => parseInt(x, 10) || 0);
        const len = Math.max(p1.length, p2.length);
        for (let i = 0; i < len; i++) {
            const n1 = p1[i] || 0;
            const n2 = p2[i] || 0;
            if (n1 > n2) return 1;
            if (n1 < n2) return -1;
        }
        return 0;
    };

    window._lxPluginInfoCache = null;
    window.getLxPluginInfo = async function() {
        if (window._lxPluginInfoCache) return window._lxPluginInfoCache;
        try {
            const res = await fetch('/api/v1/jsplugins');
            const data = await res.json();
            const plugin = data.plugins.find(p => p.name.includes('洛雪') || p.entry_path === 'lxmusic');
            if (plugin) {
                let type = 1;
                if (plugin.version.startsWith('2026.')) type = 1;
                else if (plugin.version.startsWith('2.')) type = 2;
                else if (plugin.version.startsWith('3.')) type = 3;

                window._lxPluginInfoCache = { type, version: plugin.version };
                return window._lxPluginInfoCache;
            }
        } catch(e) {}
        return { type: 1, version: 'unknown' };
    };

    window.fetchLxMusicUrl = async function(sd, quality) {
        const pInfo = await window.getLxPluginInfo();
        if (pInfo.type === 2) {
            try {
                await fetch('/api/v1/jsplugin/lxmusic/api/settings', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        enableImportQuality: false, importQuality: "320k",
                        enablePlayQuality: true, playQuality: quality,
                        enableDownloadQuality: false, downloadQuality: "320k",
                        probeTimeout: 5, playTimeout: 30, enableHoloLog: false, enableLogTruncation: false
                    })
                });
            } catch (e) { console.warn("改写音质配置失败", e); }
        }
        const urlRes = await fetch('/api/v1/jsplugin/lxmusic/api/music/url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source_data: { platform: sd.source, quality: quality, songInfo: sd }, quality: quality })
        });
        return await urlRes.json();
    };

    window.getPlaylistConfig = function(plName) {
        const configs = window.ConfigManager.get('config', 'playlist_configs') || {};
        let conf = configs[plName] || {};
        if (conf.speedLocal === undefined) conf.speedLocal = 1.0;
        if (conf.speedXiaoai === undefined) conf.speedXiaoai = 1.0;
        if (conf.resumeLocal === undefined) conf.resumeLocal = 'off';
        if (conf.resumeXiaoai === undefined) conf.resumeXiaoai = 'off';
        return conf;
    };

    window.savePlaylistConfig = function(plName, config) {
        const configs = window.ConfigManager.get('config', 'playlist_configs') || {};
        configs[plName] = config;
        window.ConfigManager.set('config', 'playlist_configs', configs);
    };

    // 🌟 跟进上游 v1.3.8：是否记忆/恢复播放进度
    //    全局「自动记忆播放进度」总开关 ∨ 歌单级续播设置（local/global）
    window.shouldRememberProgress = function(plName) {
        const prefs = window.getPreferences() || {};
        if (prefs.autoResume === true) return true;
        const conf = window.getPlaylistConfig ? window.getPlaylistConfig(plName) : {};
        return conf.resumeLocal === 'local' || conf.resumeLocal === 'global';
    };

    window.showToast = function(msg, persist = false) {
        let toast = document.getElementById('global-toast');
        if (!toast) {
          toast = document.createElement('div');
          toast.id = 'global-toast';
          toast.className = 'toast-message';
          document.body.appendChild(toast);
        }
        toast.textContent = msg;
        toast.classList.remove('show');
        void toast.offsetWidth;
        toast.classList.add('show');
        if (toast.timer) clearTimeout(toast.timer);
        if (!persist) toast.timer = setTimeout(() => toast.classList.remove('show'), 2000);
    };

    window.formatTime = function(seconds) {
        if (isNaN(seconds) || !isFinite(seconds)) return "00:00";
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
    };

    window.formatSpeed = function(val) {
        const num = parseFloat(val);
        if (num === 1 || num === 2 || num === 3) return num + 'x';
        return num.toFixed(1) + 'x';
    };

    // 🌟 锁屏键按设备分流：小爱模式下，锁屏/耳机键必须驱动音箱。
    //    否则锁屏显示的是音箱那首歌，按「播放」却在**本机**开口 —— 与音箱双声
    //    （这是上游 v1.3.12 治「双声」的另一半：他们只治了切换设备，没管媒体键）。
    const isMiotDevice = () => !!(window.MiotManager && window.MiotManager.currentDevice &&
                                  window.MiotManager.currentDevice.type === 'miot');

    window.setupMediaSession = function(audioEl, btnPrev, btnNext) {
        if ('mediaSession' in navigator) {
          try { navigator.mediaSession.setActionHandler('seekbackward', null); navigator.mediaSession.setActionHandler('seekforward', null); } catch (e) {}
          navigator.mediaSession.setActionHandler('play', () => {
            if (isMiotDevice()) { if (!window.isPlaying) window.MiotManager.togglePlay(); return; }
            audioEl.play().catch(e => {});
          });
          navigator.mediaSession.setActionHandler('pause', () => {
            if (isMiotDevice()) { if (window.isPlaying) window.MiotManager.togglePlay(); return; }
            audioEl.pause();
          });
          navigator.mediaSession.setActionHandler('previoustrack', () => btnPrev.click());
          navigator.mediaSession.setActionHandler('nexttrack', () => btnNext.click());
          try { navigator.mediaSession.setActionHandler('seekto', (details) => {
            if (isMiotDevice()) { window.MiotManager.seekTo(details.seekTime); return; }
            if (audioEl.duration) audioEl.currentTime = details.seekTime;
          }); } catch(e) {}
        }
    };

    window._lastMediaSessionParams = null;
    window._currentLockScreenLyric = null;

    window.updateMediaSession = function(songName, coverUrl, favoriteList, appLogo) {
        if ('mediaSession' in navigator) {
          window._lastMediaSessionParams = { songName, coverUrl, favoriteList, appLogo };
          let displayTitle = favoriteList.includes(songName) ? `${songName} ♡︎` : songName;
          let displayArtist = 'iWebPlayer-S';
          if (window._currentLockScreenLyric) { displayArtist = displayTitle; displayTitle = window._currentLockScreenLyric; }
          navigator.mediaSession.metadata = new MediaMetadata({ title: displayTitle, artist: displayArtist, album: '我的曲库', artwork: [ { src: coverUrl || appLogo || '/static/favicon.ico' } ] });
        }
    };

    window.updateMediaSessionLyric = function(lyricText) {
        const prefs = window.getPreferences();
        if (!prefs.lockLyric) window._currentLockScreenLyric = null; else window._currentLockScreenLyric = lyricText;
        if (window._lastMediaSessionParams) {
            const { songName, coverUrl, favoriteList, appLogo } = window._lastMediaSessionParams;
            window.updateMediaSession(songName, coverUrl, favoriteList, appLogo);
        }
    };

    window.initStandalonePatch = function(audioEl, updatePlayButtonUICb) {
        const isStandaloneMode = window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
        if (isStandaloneMode && audioEl) {
            audioEl.addEventListener('pause', () => {
                if (window.isPageBtnPause) return;
                if (audioEl.src && !audioEl.ended) {
                    const currentTime = audioEl.currentTime;
                    audioEl.src = "";
                    audioEl.load();
                    if (typeof updatePlayButtonUICb === 'function') updatePlayButtonUICb(false);
                    window.ConfigManager.set('config', 'playback.last_active.standaloneTime', currentTime);
                }
            });
        }
    };

    window.defaultCover = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Cdefs%3E%3ClinearGradient id='grad' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%23ec4899' /%3E%3Cstop offset='100%25' stop-color='%238b5cf6' /%3E%3C/linearGradient%3E%3C/defs%3E%3Ccircle cx='50' cy='50' r='50' fill='%231f2937' /%3E%3Ccircle cx='50' cy='50' r='40' fill='none' stroke='%23374151' stroke-width='1' /%3E%3Ccircle cx='50' cy='50' r='30' fill='none' stroke='%23374151' stroke-width='1' /%3E%3Ccircle cx='50' cy='50' r='20' fill='url(%23grad)' /%3E%3Ccircle cx='50' cy='50' r='5' fill='%23111827' /%3E%3Cpath d='M50 15 A35 35 0 0 1 85 50' fill='none' stroke='%23ffffff' stroke-width='2' stroke-linecap='round' opacity='0.3' /%3E%3C/svg%3E";
    window.modeNames = ["顺序播放", "列表循环", "随机播放", "单曲循环"];

    window.setHeadIcon = function(rel, href, extra = {}) {
      let link = document.querySelector(`link[rel="${rel}"]`);
      if (!link) { link = document.createElement('link'); link.rel = rel; document.head.appendChild(link); }
      if (href) link.href = href;
      Object.assign(link, extra);
    };

    window.formatPlaylistText = function(name, count) {
      let icon = window.SVG_ICONS?.folder || ''; let displayName = name;
      if (name === '我的歌单') { icon = window.SVG_ICONS?.list || ''; count = window.playlistMeta ? window.playlistMeta.filter(pl => pl.name !== '电台收藏').length : 0; }
      else if (name === '所有歌曲') icon = window.SVG_ICONS?.music || '';
      else if (name === '所有电台') icon = window.SVG_ICONS?.radio || '';
      else if (name === '在线资源') icon = window.SVG_ICONS?.online || '';
      else if (name === '收藏') icon = window.SVG_ICONS?.heart || '';
      else if (name === '曲库搜索') icon = window.SVG_ICONS?.search || '';
      else if (window.customPlaylistNames && window.customPlaylistNames.includes(name)) { icon = window.SVG_ICONS?.disc || ''; displayName = name; }
      else if (name === 'cache_songs') {
          icon = `<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg>`;
          displayName = '缓存歌曲';
      }
      return `<span style="display:inline-flex; align-items:center; margin-right:6px; opacity:0.8; flex-shrink: 0;">${icon}</span><span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 1; min-width: 0;">${window.escapeHtml(displayName)}</span><span style="flex-shrink: 0; margin-left: 4px; opacity: 0.7; font-size: 14px;">(${count})</span>`;
    };

    window.formatPlaylistTextWithTags = function(name, count) {
        let baseHtml = window.formatPlaylistText(name, count);
        const conf = window.getPlaylistConfig(name); let tagsHtml = '';
        if (conf.speedLocal !== 1.0) tagsHtml += `<span class="pl-status-tag" style="color:var(--primary);">${window.formatSpeed(conf.speedLocal)}</span>`;
        if (conf.resumeLocal !== 'off') tagsHtml += `<span class="pl-status-tag" style="color:var(--primary);">续播</span>`;
        return `<div style="display: flex; align-items: center; justify-content: flex-start; width: 100%; min-width: 0;">${baseHtml}${tagsHtml ? `<div style="display: flex; align-items: center; flex-shrink: 0; ">${tagsHtml}</div>` : ''}</div>`;
    };

    window.updatePlayModeUI = function() {
      for (let i = 0; i <= 3; i++) {
          const icon = document.getElementById('icon-mode-' + i);
          if (icon) icon.style.display = window.playMode === i ? 'block' : 'none';
      }
      const btnMode = document.getElementById('btn-mode');
      if (btnMode) btnMode.title = window.modeNames[window.playMode];
      const modePopup = document.getElementById('mode-popup');
      if (modePopup) {
          modePopup.querySelectorAll('.mode-item').forEach(item => {
              item.classList.remove('active');
              if (parseInt(item.dataset.mode) === window.playMode) item.classList.add('active');
          });
      }
    };

    window.updateVolumeIcon = function(vol) {
      const iconVolNormal = document.getElementById('icon-vol-normal');
      const iconVolMute = document.getElementById('icon-vol-mute');
      if (!iconVolNormal || !iconVolMute) return;
      if (parseInt(vol) === 0) { iconVolNormal.style.display = 'none'; iconVolMute.style.display = 'block'; }
      else { iconVolNormal.style.display = 'block'; iconVolMute.style.display = 'none'; }
    };

    window.updateVolumeBtnUI = function() {
        const btnVolume = document.getElementById('btn-volume');
        if (!btnVolume) return;
        const isMiot = window.MiotManager && window.MiotManager.currentDevice.type === 'miot';
        if (window.isIOS && !isMiot) { btnVolume.style.opacity = '0.3'; btnVolume.style.color = 'var(--text-sub)'; }
        else { btnVolume.style.opacity = ''; btnVolume.style.color = ''; }
    };

    window.updatePlayButtonUI = function(playing) {
          window.isPlaying = playing;
          const miniCover = document.getElementById('mini-cover');
          const iconPlay = document.getElementById('icon-play');
          const iconPause = document.getElementById('icon-pause');
          const iconMiotPlay = document.getElementById('icon-miot-play');
          const iconMiotPause = document.getElementById('icon-miot-pause');
          const isMiot = window.MiotManager && window.MiotManager.currentDevice.type === 'miot';

          if (iconPlay) iconPlay.style.display = 'none';
          if (iconPause) iconPause.style.display = 'none';
          if (iconMiotPlay) iconMiotPlay.style.display = 'none';
          if (iconMiotPause) iconMiotPause.style.display = 'none';

          if (playing) {
            if (isMiot && iconMiotPause) iconMiotPause.style.display = 'block';
            else if (iconPause) iconPause.style.display = 'block';
            if (miniCover) miniCover.classList.add('spinning');
          } else {
            if (isMiot && iconMiotPlay) iconMiotPlay.style.display = 'block';
            else if (iconPlay) iconPlay.style.display = 'block';
            if (miniCover) miniCover.classList.remove('spinning');
          }
    };

    window.getSongNameObj = function(rawItem) {
        if (!rawItem) return "未知歌曲";
        let title = String(rawItem.title || rawItem.name || "").trim();
        let artist = String(rawItem.artist || rawItem.singer || "").trim();
        if (!title && rawItem.file_path) { title = String(rawItem.file_path).split('/').pop().replace(/\.[^/.]+$/, ""); }
        if (title && artist && artist !== "未知" && artist !== "未知歌手") {
            if (title.startsWith(artist + " - ")) title = title.substring(artist.length + 3).trim();
            else if (title.startsWith(artist + "-")) title = title.substring(artist.length + 1).trim();
            else if (title.endsWith(" - " + artist)) title = title.substring(0, title.length - artist.length - 3).trim();
            else if (title.endsWith("-" + artist)) title = title.substring(0, title.length - artist.length - 1).trim();
            return `${title} - ${artist}`;
        }
        return title || artist || "未知歌曲";
    };

    // 🔐 统一歌曲归一化（#15）：行为等价于各处手写内联块，消除重复。
    // opts.online=true → LXMusic/在线对象形态（id 取 songmid||musicId、带 _scrapedCover/_isOnlineObj/source_data）
    window.normalizeSong = function(rawItem, opts) {
        opts = opts || {};
        const src = (rawItem && typeof rawItem === 'object') ? rawItem : {};
        const song = {
            id: src.id != null ? src.id : (src.songmid || src.musicId),
            title: src.title || src.name || "未知歌曲",
            artist: src.artist || src.singer || "未知歌手",
            album: src.album || "",
            duration: Number(src.duration) || 0,
            cover_url: src.cover_url || src.img || null,
            plugin_entry_path: src.plugin_entry_path || "",
            dedup_key: src.dedup_key || ""
        };
        if (opts.online) {
            song._scrapedCover = src.img || src.cover_url || null;
            song._isOnlineObj = true;
            song.source_data = src;
        }
        return song;
    };

    // 🔐 统一「所有歌曲」排序（#5）：与后端同键 (added_at DESC, id DESC)。
    // added_at（毫秒，后端已归一化）优先；_addedAt 兜底兼容旧缓存/旧路径；
    // 同秒分组用 id 次级确定；缺时间戳排末尾。
    window.sortSongsByAddedAt = function(songs) {
        return (Array.isArray(songs) ? songs : []).slice().sort((a, b) => {
            const ta = (a && (a.added_at || a._addedAt)) || 0;
            const tb = (b && (b.added_at || b._addedAt)) || 0;
            const t = tb - ta;
            return t !== 0 ? t : (((b && b.id) || 0) - ((a && a.id) || 0));
        });
    };

    // ==========================================
    // 🚦 刮削并发控制器（跟进上游 v1.3.10）
    //    浏览器对同一域名只有 6 条连接；封面 404 抢救会连环发请求，
    //    这里限制最多 3 个并发，永远给音频 / 接口请求留出车道。
    // ==========================================
    window.ScrapeManager = {
        queue: [],
        active: 0,
        max: 3,
        add: function(task) {
            return new Promise(resolve => {
                this.queue.push({ task, resolve });
                this.run();
            });
        },
        run: async function() {
            if (this.active >= this.max || this.queue.length === 0) return;
            this.active++;
            const { task, resolve } = this.queue.shift();
            try {
                resolve(await task());
            } catch (e) {
                resolve(null);
            } finally {
                this.active--;
                this.run(); // 当前任务完成，放行下一个
            }
        }
    };

    window.fetchScrape = async function(rawItem, type, currentSongName = null) {
        // 真正的网络请求塞进队列，避免批量刮削把音频请求挤掉
        return window.ScrapeManager.add(async () => {
            if (!rawItem) return null;
            let filename = '';
            const nameObj = window.getSongNameObj ? window.getSongNameObj(rawItem) : (currentSongName || '');
            if (nameObj) { filename = nameObj.replace(/\.(mp3|flac|wav|m4a|aac|ogg|ape|wma|alac)(.*)$/i, '').replace(/#.*$/, ''); }
            else if (rawItem.file_path) { filename = String(rawItem.file_path).split('/').pop().replace(/\.[^/.]+$/, ""); }

            let title = rawItem.title || rawItem.name || '';
            let artist = rawItem.artist || rawItem.singer || '';
            if (filename && filename.includes(' - ')) {
                const parts = filename.split(' - ');
                title = parts[0].trim();
                artist = parts.slice(1).join(' - ').trim();
            }
            const url = `/api/v1/jsplugin/iwebplayer-s/scrape?type=${type}&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}&filename=${encodeURIComponent(filename)}`;
            try {
                const res = await fetch(url);
                if (res.ok) {
                    const data = await res.json();
                    return type === 'cover' ? data.cover : data.lyric;
                }
            } catch(e) {}
            return null;
        });
    };

})(window);