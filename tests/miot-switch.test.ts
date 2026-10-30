import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// ---------------------------------------------------------------------------
// 小爱音箱设备切换回归测试（跟进上游 v1.3.12 + 本仓库补充的 WebView / 锁屏适配）
//
// 用 node:vm 起一个最小 DOM 沙盒加载真实的 static/miot.js，验证：
//   ① 切向小爱：本机立刻闭嘴 + 现场备份（治「双声」）
//   ② 切回本机：按「切走前是否在放」还原现场（含歌单已变的情况）
//   ③ 幽灵态：刚切到空闲音箱时，后端推来的残影不许改歌、不许改进度
//   ④ 幽灵态下按播放：把界面这首推给音箱，而不是发无脑 toggle
//   ⑤ WS 断线：排重连 + 开轮询兜底；切回本机要把定时器清干净
//   ⑥ 回前台：socket 半死时主动补连，活着时补拉一次状态
// ---------------------------------------------------------------------------

type Stub = {
    ctx: any;
    audio: any;
    ws: any[];
    fetchCalls: string[];
    playSong: any[];
    switches: string[];
    ui: boolean[];
    timeouts: Map<number, (...args: any[]) => void>;
    intervals: Map<number, (...args: any[]) => void>;
    element: (id: string) => any;
};

function createMiot(): Stub {
    const elements = new Map<string, any>();
    const ws: any[] = [];
    const fetchCalls: string[] = [];
    const playSong: any[] = [];
    const switches: string[] = [];
    const ui: boolean[] = [];
    const timeouts = new Map<number, (...args: any[]) => void>();
    const intervals = new Map<number, (...args: any[]) => void>();
    const storage = new Map<string, string>();
    let timerId = 0;

    function element(id: string): any {
        if (elements.has(id)) return elements.get(id);
        const classes = new Set<string>();
        const node: any = {
            id,
            dataset: {},
            style: { cssText: '', width: '', setProperty() {}, removeProperty() {} },
            value: '100',
            innerText: '',
            innerHTML: '',
            textContent: '',
            children: [] as any[],
            classList: {
                add(...names: string[]) { names.forEach(n => classes.add(n)); },
                remove(...names: string[]) { names.forEach(n => classes.delete(n)); },
                contains(n: string) { return classes.has(n); },
                toggle(n: string) { if (classes.has(n)) classes.delete(n); else classes.add(n); },
            },
            setAttribute() {}, removeAttribute() {},
            appendChild(child: any) { node.children.push(child); return child; },
            addEventListener() {}, removeEventListener() {},
            querySelector() { return element(id + '-child'); },
            querySelectorAll() { return []; },
            getBoundingClientRect() { return { left: 0, width: 300 }; },
        };
        elements.set(id, node);
        return node;
    }

    const audio = element('audio');
    Object.assign(audio, {
        currentTime: 0,
        duration: 0,
        paused: true,
        volume: 1,
        pauseCalls: 0,
        playCalls: 0,
        play() { this.paused = false; this.playCalls++; return Promise.resolve(); },
        pause() { this.paused = true; this.pauseCalls++; },
    });

    class StubWebSocket {
        static OPEN = 1;
        static CLOSED = 3;
        url: string;
        readyState = 0;
        sent: string[] = [];
        onopen: (() => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onmessage: ((ev: any) => void) | null = null;
        constructor(url: string) { this.url = url; ws.push(this); }
        send(msg: string) { this.sent.push(msg); }
        close() { this.readyState = 3; if (this.onclose) this.onclose(); }
    }

    const ctx: any = {
        console,
        navigator: {},
        location: { protocol: 'https:', host: 'test.invalid', href: 'https://test.invalid/plugin/' },
        performance: { now: () => 1000 },
        document: {
            getElementById: (id: string) => element(id),
            querySelector: (sel: string) => element(sel),
            querySelectorAll: () => [],
            createElement: (tag: string) => element('created-' + tag),
            addEventListener() {},
            body: { classList: element('body').classList, style: {} },
            head: { appendChild() {} },
        },
        localStorage: {
            getItem: (key: string) => storage.get(key) ?? null,
            setItem: (key: string, value: string) => storage.set(key, String(value)),
            removeItem: (key: string) => storage.delete(key),
        },
        WebSocket: StubWebSocket,
        fetch: (url: string) => {
            fetchCalls.push(String(url));
            return Promise.resolve({ ok: true, json: async () => ({ success: true, data: {} }) });
        },
        setTimeout(fn: (...args: any[]) => void) { const id = ++timerId; timeouts.set(id, fn); return id; },
        clearTimeout(id: number) { timeouts.delete(id); },
        setInterval(fn: (...args: any[]) => void) { const id = ++timerId; intervals.set(id, fn); return id; },
        clearInterval(id: number) { intervals.delete(id); },
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {},
        matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'static', 'miot.js'), 'utf8'),
        ctx,
        { filename: 'miot.js' },
    );

    Object.assign(ctx, {
        songList: [
            { id: 1, title: '真歌', artist: '本机歌手' },
            { id: 2, title: '第二首', artist: '本机歌手' },
            { id: 3, title: '第三首', artist: '本机歌手' },
        ],
        currentPlaylist: 'P1',
        currentIndex: 0,
        currentSongName: '真歌 - 本机歌手',
        favoriteList: [],
        deadSongIndexes: {},
        playMode: 1,
        isPlaying: false,
        defaultCover: '/default.jpg',
        getAccessToken: () => 'token',
        getSongNameObj: (item: any) => `${item.title} - ${item.artist}`,
        formatTime: (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`,
        showToast: () => {},
        updatePlayButtonUI: (playing: boolean) => { ui.push(playing); ctx.isPlaying = playing; },
        updateVolumeIcon: () => {},
        updateVolumeBtnUI: () => {},
        updatePlayModeUI: () => {},
        updateFpSpeedUI: () => {},
        updateMediaSession: () => {},
        getPreferences: () => ({}),
        getPlaylistConfig: () => ({ resumeLocal: 'off' }),
        playSong: (...args: any[]) => { playSong.push(args); },
        switchPlaylistSilently: (name: string) => { switches.push(name); ctx.currentPlaylist = name; },
        LyricsEngine: { sync() {} },
    });

    return {
        ctx, audio, ws, fetchCalls, playSong, switches, ui, timeouts, intervals, element,
    };
}

const mm = (s: Stub) => s.ctx.MiotManager;

describe('小爱音箱设备切换（跟进上游 v1.3.12）', () => {
    it('① 切向小爱：本机立刻暂停并备份现场', () => {
        const s = createMiot();
        s.ctx.currentPlaylist = 'P1';
        s.ctx.currentIndex = 3;
        s.audio.currentTime = 42;
        s.audio.paused = false;

        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');

        expect(s.audio.pauseCalls).toBe(1);
        expect(mm(s)._savedLocalState).toEqual({ playlist: 'P1', index: 3, time: 42, wasPlaying: true });
        expect(s.ctx.document.body.classList.contains('miot-mode')).toBe(true);
        expect(s.ws.length).toBe(1);
    });

    it('② 切回本机：切走前在放 → 还原并继续播（带 session 豁免）', () => {
        const s = createMiot();
        s.ctx.currentIndex = 3;
        s.audio.currentTime = 42;
        s.audio.paused = false;

        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        mm(s).selectDevice('local', 'local', '', '本机');

        expect(s.playSong.length).toBe(1);
        const [index, autoPlay, time, options] = s.playSong[0];
        expect([index, autoPlay, time]).toEqual([3, true, 42]);
        expect(options).toEqual({ resumeKind: 'session' });
        expect(mm(s)._savedLocalState).toBe(null);
    });

    it('② 切回本机：切走前是暂停 → 还原进度但不起播', () => {
        const s = createMiot();
        s.ctx.currentIndex = 1;
        s.audio.currentTime = 88;
        s.audio.paused = true;

        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        mm(s).selectDevice('local', 'local', '', '本机');

        const [index, autoPlay, time] = s.playSong[0];
        expect([index, autoPlay, time]).toEqual([1, false, 88]);
    });

    it('② 切回本机：期间换过歌单 → 先静默切回原歌单再起播', () => {
        const s = createMiot();
        s.ctx.currentPlaylist = 'P1';
        s.ctx.currentIndex = 2;

        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        s.ctx.currentPlaylist = 'P2'; // 在小爱模式里浏览了别的歌单
        mm(s).selectDevice('local', 'local', '', '本机');

        expect(s.switches).toEqual(['P1']);
        expect(s.playSong[0][0]).toBe(2);
    });
});

describe('小爱幽灵态隔离（跟进上游 v1.3.12）', () => {
    it('③ 刚切到的空闲音箱推残影：不跟随切歌、不进残余进度', () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');

        mm(s).syncUIWithMiotStatus({
            state: 'paused',
            position: 120,
            duration: 200,
            current_song: { title: '残影', artist: '上一个人' },
        });

        expect(s.playSong.length).toBe(0);
        expect(mm(s).lastWsPos).toBe(0);
        expect(s.element('time-duration').innerText).toBe('00:00');
        expect(s.element('progress-bar').style.width).toBe('0%');
    });

    it('③ 音箱真的开始播：立刻跳出幽灵态，之后正常同步（含暂停定格）', () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');

        mm(s).syncUIWithMiotStatus({
            state: 'playing',
            position: 30,
            duration: 200,
            current_song: { title: '真歌', artist: '本机歌手' },
        });
        expect(mm(s)._hasAutoJumped).toBe(true);
        expect(mm(s).lastWsPos).toBe(30);

        mm(s).syncUIWithMiotStatus({ state: 'paused', position: 35, duration: 200 });
        expect(mm(s).lastWsPos).toBe(35);
        expect(s.element('time-current').innerText).toBe('00:35');
    });

    it('④ 幽灵态下按播放：把界面这首推给音箱，不发无脑 toggle', async () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        s.ctx.currentIndex = 2;
        s.ctx.isPlaying = false;

        await mm(s).togglePlay();

        expect(s.playSong.length).toBe(1);
        expect(s.playSong[0][0]).toBe(2);
        expect(s.playSong[0][1]).toBe(true);
        expect(s.fetchCalls.filter((u: string) => u.includes('/player/toggle'))).toEqual([]);
    });
});

describe('小爱连接（跟进上游 v1.3.12：重连 / 轮询 / 回前台）', () => {
    it('⑤ WS 断了：排重连 + 开 HTTP 轮询兜底；切回本机后清干净', () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');

        const ws = s.ws[0];
        ws.readyState = 1;
        ws.onopen();
        expect(s.intervals.size).toBe(1); // 30s ping

        ws.readyState = 3;
        ws.onclose();

        expect(s.timeouts.size).toBe(1); // 指数退避重连
        expect(s.intervals.size).toBe(1); // 2s 状态轮询

        mm(s).selectDevice('local', 'local', '', '本机');
        expect(s.timeouts.size).toBe(0);
        expect(s.intervals.size).toBe(0);
    });

    it('⑤ 主动断开不会被 onclose 拽回来重连', () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        const ws = s.ws[0];
        ws.readyState = 1;
        ws.onopen();

        mm(s).disconnectStatusWs();

        expect(ws.onclose).toBe(null);
        expect(s.timeouts.size).toBe(0);
        expect(s.intervals.size).toBe(0);
    });

    it('⑥ 回前台：socket 半死时立刻补连', () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        s.ws[0].readyState = 3; // 对端已断、本地没收到 close

        mm(s).resumeAfterForeground();

        expect(s.ws.length).toBe(2);
    });

    it('⑥ 回前台：socket 还活着时补拉一次状态校准', () => {
        const s = createMiot();
        mm(s).selectDevice('d1', 'miot', 'acc', '小爱音箱');
        const ws = s.ws[0];
        ws.readyState = 1;
        ws.onopen();

        mm(s).resumeAfterForeground();

        expect(s.fetchCalls.some((u: string) => u.includes('/player/status'))).toBe(true);
        expect(s.ws.length).toBe(1);
    });

    it('⑥ 回前台：本机模式下什么都不做', () => {
        const s = createMiot();
        mm(s).selectDevice('local', 'local', '', '本机');
        const before = s.ws.length;

        mm(s).resumeAfterForeground();

        expect(s.ws.length).toBe(before);
    });
});
