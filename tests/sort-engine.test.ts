import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// ---------------------------------------------------------------------------
// 排序引擎回归测试（跟进上游 v1.5，按本仓库适配后）
//
// 用 node:vm 起最小 DOM 沙盒加载真实的 static/sort.js，验证：
//   ① 工具栏显隐走唯一执行者（同时维护 body.sort-bar-open）
//   ② 真实歌单「纯前端排序」：改内存顺序 + 提交 /songs/reorder + 重绘
//   ③ 「最近」排序按本仓库的 added_at（毫秒）而不是上游的 updated_at
//   ④ 虚拟歌单纯内存排序，偏好写入 iwebplayer-s.virtual_sort_prefs
//   ⑤ 切歌单时 resetStateOnPlaylistChange 的显隐判定
// ---------------------------------------------------------------------------

type Stub = {
    ctx: any;
    fetchCalls: Array<{ url: string; method?: string; body?: string }>;
    store: Map<string, string>;
    toasts: string[];
    renders: number;
    element: (id: string) => any;
};

function createSort(options: { currentPlaylist?: string } = {}): Stub {
    const elements = new Map<string, any>();
    const store = new Map<string, string>();
    const fetchCalls: Stub['fetchCalls'] = [];
    const toasts: string[] = [];
    let renders = 0;

    function element(id: string): any {
        if (elements.has(id)) return elements.get(id);
        const classes = new Set<string>();
        const node: any = {
            id,
            dataset: {},
            style: { cssText: '', display: '', opacity: '', transition: '', pointerEvents: '' },
            value: '',
            innerText: '',
            innerHTML: '',
            textContent: '',
            classList: {
                add(...names: string[]) { names.forEach(n => classes.add(n)); },
                remove(...names: string[]) { names.forEach(n => classes.delete(n)); },
                contains(n: string) { return classes.has(n); },
                toggle(n: string, force?: boolean) {
                    const on = force === undefined ? !classes.has(n) : force;
                    if (on) classes.add(n); else classes.delete(n);
                    return on;
                },
            },
            addEventListener() {}, removeEventListener() {},
            appendChild(child: any) { return child; },
            insertBefore(child: any) { return child; },
            replaceChild(child: any) { return child; },
            querySelector() { return element(id + '>q'); },
            querySelectorAll() { return []; },
            getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 60, bottom: 60 }; },
            scrollTo() {}, blur() {}, focus() {},
        };
        elements.set(id, node);
        return node;
    }

    const ctx: any = {
        console,
        document: {
            getElementById: (id: string) => element(id),
            querySelector: (sel: string) => element('sel:' + sel),
            querySelectorAll: () => [],
            createElement: (tag: string) => element('new:' + tag),
            addEventListener() {}, removeEventListener() {},
            body: { classList: element('body').classList },
        },
        localStorage: {
            getItem: (key: string) => store.get(key) ?? null,
            setItem: (key: string, value: string) => { store.set(key, String(value)); },
            removeItem: (key: string) => { store.delete(key); },
        },
        requestAnimationFrame: (fn: (...args: any[]) => void) => { setTimeout(fn, 0); return 1; },
        cancelAnimationFrame() {},
        setTimeout: (fn: (...args: any[]) => void, ms?: number) => setTimeout(fn, ms),
        clearTimeout: (id: any) => clearTimeout(id),
        scrollTo() {},
        fetch: (url: string, opts?: any) => {
            fetchCalls.push({ url: String(url), method: opts && opts.method, body: opts && opts.body });
            return Promise.resolve({ ok: true, json: async () => ({}) });
        },
        showToast: (text: string) => { toasts.push(String(text)); },
        allPlaylists: {},
        songList: [],
        playlistMeta: [{ id: 9, name: '测试歌单' }],
        currentPlaylist: options.currentPlaylist || '测试歌单',
        currentOnlineView: 'song',
        PluginManager: { currentEngineName: 'LXMusic' },
        StateManager: { getState: () => ({ view: 'song' }), setState() {} },
        webdavData: { library: {}, currentServer: '' },
        renderPlaylist: () => { renders++; },
        escapeHtml: (s: string) => String(s),
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(__dirname, '..', 'static', 'sort.js'), 'utf8'),
        ctx,
        { filename: 'sort.js' },
    );

    return { ctx, fetchCalls, store, toasts, get renders() { return renders; }, element };
}

const wait = (ms = 120) => new Promise(resolve => setTimeout(resolve, ms));

function button(type: string, order?: string): any {
    return {
        dataset: { type, ...(order ? { order } : {}) },
        classList: { contains: () => false, add() {}, remove() {} },
        querySelector: () => ({ textContent: '', innerHTML: '' }),
    };
}

describe('排序引擎（跟进上游 v1.5）', () => {
    it('① 工具栏显隐：唯一执行者同时维护 sort-bar-open', () => {
        const s = createSort();
        const toolbar = s.element('playlist-sort-toolbar');
        const body = s.element('body');

        s.ctx.SortEngine.setToolbarVisible(true);
        expect(toolbar.style.display).toBe('flex');
        expect(body.classList.contains('sort-bar-open')).toBe(true);

        s.ctx.SortEngine.setToolbarVisible(false);
        expect(toolbar.style.display).toBe('none');
        expect(body.classList.contains('sort-bar-open')).toBe(false);
    });

    it('② 真实歌单按歌曲名升序：改内存顺序 + 提交 reorder + 重绘', async () => {
        const s = createSort();
        s.ctx.allPlaylists['测试歌单'] = [
            { id: 3, title: 'ccc', artist: 'C', added_at: 1000 },
            { id: 1, title: 'aaa', artist: 'A', added_at: 3000 },
            { id: 2, title: 'bbb', artist: 'B', added_at: 2000 },
        ];

        s.ctx.SortEngine.executeClientSideSort({ id: 9, name: '测试歌单' }, 'song', button('song', 'asc'));
        await wait(250);

        expect(s.ctx.allPlaylists['测试歌单'].map((x: any) => x.title)).toEqual(['aaa', 'bbb', 'ccc']);
        const reorder = s.fetchCalls.find(c => c.url.includes('/songs/reorder'));
        expect(reorder).toBeTruthy();
        expect(reorder!.method).toBe('PUT');
        expect(JSON.parse(reorder!.body!)).toEqual({ song_ids: [1, 2, 3] });
        expect(s.renders).toBeGreaterThan(0);
    });

    it('② 降序：ccc → aaa', async () => {
        const s = createSort();
        s.ctx.allPlaylists['测试歌单'] = [
            { id: 1, title: 'aaa', artist: 'A' },
            { id: 3, title: 'ccc', artist: 'C' },
            { id: 2, title: 'bbb', artist: 'B' },
        ];

        s.ctx.SortEngine.executeClientSideSort({ id: 9, name: '测试歌单' }, 'song', button('song', 'desc'));
        await wait(250);

        expect(s.ctx.allPlaylists['测试歌单'].map((x: any) => x.id)).toEqual([3, 2, 1]);
    });

    it('③ 「最近」按本仓库的 added_at（毫秒）排序，升序/降序都对', async () => {
        const songs = [
            { id: 1, title: 'a', artist: 'A', added_at: 3000 },
            { id: 2, title: 'b', artist: 'B', added_at: 1000 },
            { id: 3, title: 'c', artist: 'C', added_at: 2000 },
        ];

        const asc = createSort();
        asc.ctx.allPlaylists['测试歌单'] = songs.map(x => ({ ...x }));
        asc.ctx.SortEngine.executeClientSideSort({ id: 9, name: '测试歌单' }, 'recent', button('recent', 'asc'));
        await wait(250);
        expect(asc.ctx.allPlaylists['测试歌单'].map((x: any) => x.id)).toEqual([2, 3, 1]);

        const desc = createSort();
        desc.ctx.allPlaylists['测试歌单'] = songs.map(x => ({ ...x }));
        desc.ctx.SortEngine.executeClientSideSort({ id: 9, name: '测试歌单' }, 'recent', button('recent', 'desc'));
        await wait(250);
        expect(desc.ctx.allPlaylists['测试歌单'].map((x: any) => x.id)).toEqual([1, 3, 2]);
    });

    it('④ 虚拟歌单纯内存排序：写偏好、不发 reorder 请求', async () => {
        const s = createSort({ currentPlaylist: '所有歌曲' });
        s.ctx.allPlaylists['所有歌曲'] = [
            { id: 1, title: 'a', artist: 'Charlie' },
            { id: 2, title: 'b', artist: 'Alpha' },
            { id: 3, title: 'c', artist: 'Bravo' },
        ];

        s.ctx.SortEngine.executeVirtualPlaylistSort('所有歌曲', 'artist', button('artist', 'asc'));
        await wait(250);

        expect(s.ctx.allPlaylists['所有歌曲'].map((x: any) => x.artist)).toEqual(['Alpha', 'Bravo', 'Charlie']);
        expect(s.fetchCalls.filter(c => c.url.includes('/songs/reorder'))).toEqual([]);

        const prefs = JSON.parse(s.store.get('iwebplayer-s.virtual_sort_prefs') || '{}');
        expect(prefs['所有歌曲']).toEqual({ type: 'artist', order: 'asc' });
    });

    it('⑤ 切到不可排序的歌单：菜单与工具栏一起收起', () => {
        const s = createSort();
        s.ctx.SortEngine.setToolbarVisible(true);

        s.ctx.SortEngine.resetStateOnPlaylistChange('我的歌单');

        expect(s.element('menu-sort-playlist').style.display).toBe('none');
        expect(s.element('playlist-sort-toolbar').style.display).toBe('none');
        expect(s.element('body').classList.contains('sort-bar-open')).toBe(false);
    });

    it('⑤ 切到自定义歌单：菜单立即可用', () => {
        const s = createSort();
        s.ctx.SortEngine.resetStateOnPlaylistChange('测试歌单');

        expect(s.element('menu-sort-playlist').style.display).toBe('flex');
    });
});
