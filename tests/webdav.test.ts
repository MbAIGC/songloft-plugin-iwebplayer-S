import { describe, it, expect, vi } from 'vitest';
import { webdavKeyForFolder, sortDavSongs, parseJsonBody, setupWebDAVRoutes } from '../src/webdav';

// ---------------------------------------------------------------------------
// webdavKeyForFolder：同名目录防覆盖键计算
// ---------------------------------------------------------------------------
describe('webdavKeyForFolder', () => {
    it('无冲突：basename 直接作键', () => {
        const owners: Record<string, string> = {};
        expect(webdavKeyForFolder(owners, '/华语/精选')).toBe('精选');
        owners['精选'] = '华语/精选';
        expect(webdavKeyForFolder(owners, '/欧美/经典')).toBe('经典');
    });

    it('同名冲突（不同父目录）：父目录/basename 消歧', () => {
        const owners: Record<string, string> = {};
        expect(webdavKeyForFolder(owners, '/华语/精选')).toBe('精选');
        owners['精选'] = '华语/精选';
        expect(webdavKeyForFolder(owners, '/欧美/精选')).toBe('欧美/精选');
    });

    it('根级与父级同名：完整相对路径兜底 + 序号保证唯一', () => {
        const owners: Record<string, string> = {};
        // /华语/精选 先处理 → 键 '精选'
        expect(webdavKeyForFolder(owners, '/华语/精选')).toBe('精选');
        owners['精选'] = '华语/精选';
        // /精选（根级）→ '精选' 被不同目录占用，altKey='精选' 仍占用 → '精选 (2)'
        expect(webdavKeyForFolder(owners, '/精选')).toBe('精选 (2)');
    });

    it('三个目录同名均唯一', () => {
        const owners: Record<string, string> = {};
        // 模拟 runScanTask 的调用方式：每次算键后把 键→相对路径 记入 owners
        const add = (path: string) => {
            const key = webdavKeyForFolder(owners, path);
            owners[key] = path === '/' ? '' : path.replace(/^\/+/, '');
            return key;
        };
        const keys = [add('/华语/精选'), add('/欧美/精选'), add('/精选')];
        expect(new Set(keys).size).toBe(3);
    });

    it('根目录 → 根目录', () => {
        const owners: Record<string, string> = {};
        expect(webdavKeyForFolder(owners, '/')).toBe('根目录');
    });

    it('同名目录自身重复扫描返回同一键（不误判）', () => {
        const owners: Record<string, string> = {};
        const rel = '华语/精选';
        expect(webdavKeyForFolder(owners, '/华语/精选')).toBe('精选');
        owners['精选'] = rel;
        // 同一目录再算一次：owner 相同 → 仍返回 basename
        expect(webdavKeyForFolder(owners, '/华语/精选')).toBe('精选');
    });
});
// ---------------------------------------------------------------------------
// sortDavSongs：WebDAV 文件夹排序（跟进上游 v1.5）
// ---------------------------------------------------------------------------
describe('sortDavSongs', () => {
    const mk = () => [
        { id: '/m/b.mp3', title: 'b', artist: '未知歌手' },
        { id: '/m/a.mp3', title: 'a', artist: '周杰伦' },
        { id: '/m/c.mp3', title: 'c', artist: '' },
    ];

    it('按文件名升序（id 的 basename）', () => {
        const songs = mk();
        sortDavSongs(songs, { type: 'name', order: 'asc' });
        expect(songs.map(s => s.id)).toEqual(['/m/a.mp3', '/m/b.mp3', '/m/c.mp3']);
    });

    it('按文件名降序', () => {
        const songs = mk();
        sortDavSongs(songs, { type: 'name', order: 'desc' });
        expect(songs.map(s => s.id)).toEqual(['/m/c.mp3', '/m/b.mp3', '/m/a.mp3']);
    });

    it('按歌手排序：未知/空值统一沉底', () => {
        const songs = mk();
        sortDavSongs(songs, { type: 'artist', order: 'asc' });
        expect(songs[0].artist).toBe('周杰伦');
        expect(songs.slice(1).map(s => s.id).sort()).toEqual(['/m/b.mp3', '/m/c.mp3']);
    });

    it('random / 缺规则 / 单曲：一律不动', () => {
        const songs = mk();
        const before = songs.map(s => s.id);
        sortDavSongs(songs, { type: 'random' });
        sortDavSongs(songs, {});
        sortDavSongs(songs, undefined);
        expect(songs.map(s => s.id)).toEqual(before);
        expect(() => sortDavSongs([], { type: 'name' })).not.toThrow();
    });
});

// ---------------------------------------------------------------------------
// parseJsonBody：字符串 / Uint8Array（含中文）都要能解析
// ---------------------------------------------------------------------------
describe('parseJsonBody', () => {
    it('字符串请求体', () => {
        expect(parseJsonBody({ body: '{"davId":"d1"}' } as any)).toEqual({ davId: 'd1' });
    });

    it('Uint8Array 请求体（中文不乱码）', () => {
        const body = new Uint8Array(Buffer.from(JSON.stringify({ folder: '华语精选' }), 'utf-8'));
        expect(parseJsonBody({ body } as any)).toEqual({ folder: '华语精选' });
    });

    it('空体 / 非法 JSON → 空对象', () => {
        expect(parseJsonBody({ body: null } as any)).toEqual({});
        expect(parseJsonBody({ body: 'not json' } as any)).toEqual({});
    });
});

// ---------------------------------------------------------------------------
// POST /dav/sort：按前端给的 id 顺序落盘，并记住排序规则
// ---------------------------------------------------------------------------
describe('/dav/sort 路由', () => {
    it('sortedIds 落盘 + sorts 记录 + 广播', async () => {
        const cache = JSON.stringify({
            folders: 1, songs: 3, time: '-',
            library: { '华语精选': [
                { id: '/m/a.mp3', title: 'a' },
                { id: '/m/b.mp3', title: 'b' },
                { id: '/m/c.mp3', title: 'c' },
            ] },
        });
        const storage = new Map<string, string>([['webdav_lib_d1', cache]]);
        const sent: any[] = [];

        vi.stubGlobal('songloft', {
            storage: {
                get: async (k: string) => storage.get(k) ?? null,
                set: async (k: string, v: string) => { storage.set(k, String(v)); },
            },
            log: { info() {}, error() {}, warn() {} },
            comm: { send: async (...args: any[]) => { sent.push(args); } },
            plugin: { getHostUrl: async () => 'http://host', getToken: async () => 'tk' },
        });

        const routes: Record<string, (req: any) => Promise<any>> = {};
        const router = {
            post: (p: string, h: any) => { routes['POST ' + p] = h; },
            get: (p: string, h: any) => { routes['GET ' + p] = h; },
        };
        setupWebDAVRoutes(router);

        const handler = routes['POST /dav/sort'];
        expect(handler).toBeTypeOf('function');

        await handler({
            body: JSON.stringify({
                davId: 'd1', folder: '华语精选', type: 'song', order: 'asc',
                sortedIds: ['/m/c.mp3', '/m/a.mp3', '/m/b.mp3'],
            }),
        });

        const saved = JSON.parse(storage.get('webdav_lib_d1')!);
        expect(saved.sorts['华语精选']).toEqual({ type: 'song', order: 'asc' });
        expect(saved.library['华语精选'].map((s: any) => s.id)).toEqual(['/m/c.mp3', '/m/a.mp3', '/m/b.mp3']);
        expect(sent.length).toBeGreaterThan(0);
    });

    it('缺参数 / random / 无曲库 → 拒绝且不写坏缓存', async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal('songloft', {
            storage: {
                get: async (k: string) => storage.get(k) ?? null,
                set: async (k: string, v: string) => { storage.set(k, String(v)); },
            },
            log: { info() {}, error() {}, warn() {} },
            comm: { send: async () => {} },
            plugin: { getHostUrl: async () => 'http://host', getToken: async () => 'tk' },
        });

        const routes: Record<string, (req: any) => Promise<any>> = {};
        setupWebDAVRoutes({
            post: (p: string, h: any) => { routes['POST ' + p] = h; },
            get: (p: string, h: any) => { routes['GET ' + p] = h; },
        });
        const handler = routes['POST /dav/sort'];

        await handler({ body: JSON.stringify({ davId: 'd1', folder: 'x', type: 'random' }) });
        await handler({ body: JSON.stringify({ davId: 'd1', folder: 'x', type: 'song' }) });
        expect(storage.has('webdav_lib_d1')).toBe(false);
    });
});
