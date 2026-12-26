/* =====================================================================
 * 跨域镜像测试（v1.36.0：社区域也能搜「我的游戏库」）
 * =====================================================================
 * 复现的问题：SGLV 游戏库缓存写在 store 域的 IndexedDB（按源隔离），
 *            在 steamcommunity.com 上那个库不存在 → 搜索浮窗的「我的游戏库」组直接报错。
 *
 * 验证的关键前提：**GM 存储是同一脚本跨域共享的，IndexedDB 不是**。
 * 本测试用「同一个沙箱 + 切换 location.hostname + 按域隔离的假 IDB」来精确模拟这一点。
 * ===================================================================== */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const mainSrc = fs.readFileSync(path.join(ROOT, 'steam-ai-agent.user.js'), 'utf8');
const newsLibSrc = fs.readFileSync(path.join(ROOT, 'libs', 'saa-game-news.lib.js'), 'utf8');
const searchLibSrc = fs.readFileSync(path.join(ROOT, 'libs', 'saa-search.lib.js'), 'utf8');
const authLibSrc = fs.readFileSync(path.join(ROOT, 'libs', 'saa-auth.lib.js'), 'utf8');
const hostLibSrc = fs.readFileSync(path.join(ROOT, 'libs', 'sglv-plugin-host.lib.js'), 'utf8');

let pass = 0, fail = 0;
function ok(cond, name) {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`FAIL  ${name}`); }
}

function makeEl(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(), nodeType: 1, children: [],
        style: {}, dataset: {}, id: '',
        classList: {
            _s: new Set(),
            add(...c) { c.forEach(x => this._s.add(x)); },
            remove(...c) { c.forEach(x => this._s.delete(x)); },
            toggle(n, on) { (on === undefined ? !this._s.has(n) : on) ? this._s.add(n) : this._s.delete(n); },
            contains(c) { return this._s.has(c); },
        },
        addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
        appendChild(c) { this.children.push(c); return c; }, removeChild(c) { return c; }, remove() {},
        setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] || null; },
        querySelector() { return null; }, querySelectorAll() { return []; },
        closest() { return null; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 52, height: 52 }; },
        focus() {}, click() {},
        scrollTop: 0, scrollHeight: 0, clientWidth: 400, clientHeight: 600,
        textContent: '', value: '', disabled: false, _html: '', content: '',
    };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
    return el;
}

/* ---- GM 存储（同一脚本跨域共享 —— 这里就是「跨域镜像」的落点） ---- */
const gmStore = new Map();

/* ---- 假 IndexedDB：**按 origin 隔离**（这正是问题根因） ---- */
const DOMAIN_DBS = {
    'store.steampowered.com': {
        sglv_kv: { kv: { sglv_cached_games: [
            { appid: 1086940, name: '博德之门3', playtime_forever: 1234 },
            { appid: 1245620, name: '艾尔登法环', playtime_forever: 600 },
            { appid: 413150, name: ' Stardew Valley 测试条目', playtime_forever: 0 },
        ] } },
    },
    'steamcommunity.com': {},   // 社区域：源隔离 → 什么都没有
};

let currentHost = '';   // 由 setHost() 统一设置（假 IDB 与 location 必须同步，否则测的不是「换域」）

function makeIdb() {
    return {
        open(dbName) {
            const req = { onsuccess: null, onerror: null, result: null };
            setTimeout(() => {
                const domain = DOMAIN_DBS[currentHost] || {};
                const stores = domain[dbName] ? Object.keys(domain[dbName]) : [];
                req.result = {
                    objectStoreNames: { contains: (s) => stores.includes(s) },
                    transaction(st, mode) {
                        const store = (domain[dbName] && domain[dbName][st]) || {};
                        return {
                            objectStore() {
                                return {
                                    get(key) {
                                        const r = { onsuccess: null, onerror: null, result: undefined };
                                        setTimeout(() => { r.result = store[key]; r.onsuccess && r.onsuccess(); }, 0);
                                        return r;
                                    },
                                    put(value, key) {
                                        const r = { onsuccess: null, onerror: null, result: undefined };
                                        setTimeout(() => { r.result = key; r.onsuccess && r.onsuccess(); }, 0);
                                        return r;
                                    },
                                    add(value, key) {
                                        const r = { onsuccess: null, onerror: null, result: undefined };
                                        setTimeout(() => { r.result = key; r.onsuccess && r.onsuccess(); }, 0);
                                        return r;
                                    },
                                    getAll() {
                                        const r = { onsuccess: null, onerror: null, result: [] };
                                        setTimeout(() => { r.result = Object.values(store); r.onsuccess && r.onsuccess(); }, 0);
                                        return r;
                                    },
                                    getAllKeys() {
                                        const r = { onsuccess: null, onerror: null, result: [] };
                                        setTimeout(() => { r.result = Object.keys(store); r.onsuccess && r.onsuccess(); }, 0);
                                        return r;
                                    },
                                };
                            },
                        };
                    },
                    close() {},
                };
                req.onsuccess && req.onsuccess();
            }, 0);
            return req;
        },
    };
}

const documentMock = {
    head: makeEl('head'), body: makeEl('body'), documentElement: makeEl('html'),
    readyState: 'complete',
    createElement: (t) => makeEl(t),
    addEventListener() {}, removeEventListener() {},
    contains() { return false; },
    querySelector() { return null; }, querySelectorAll() { return []; },
};

const sandbox = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, Date, Math, JSON, RegExp, String, Number, Boolean, Array, Object, Set, Map, Error,
    parseInt, parseFloat, isFinite, isNaN,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    Buffer,
    crypto: require('crypto').webcrypto,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { userAgent: 'node-test' },
    location: {
        href: 'https://steamcommunity.com/app/1086940',
        hostname: 'steamcommunity.com',
        pathname: '/app/1086940',
        protocol: 'https:',
    },
    document: documentMock,
    indexedDB: makeIdb(),
    GM_info: { script: { version: '1.36.0' } },
    GM_addStyle() {},
    GM_setValue(k, v) { gmStore.set(k, v); },
    GM_getValue(k, d) { return gmStore.has(k) ? gmStore.get(k) : d; },
    GM_deleteValue(k) { gmStore.delete(k); },
    GM_getResourceText() { return null; },
    GM_xmlhttpRequest(opts) {
        // HLTB 索引等外网请求一律失败（hltbReady=false 时静默留空，不阻断搜索）
        setTimeout(() => { opts.onerror && opts.onerror(); }, 2);
        return { abort() {} };
    },
    __SAA_TEST_ENABLE__: true,
    g_steamID: '76561198000000001',
};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox;
sandbox.globalThis = sandbox; sandbox.unsafeWindow = sandbox;

/** 切换「当前源」：location 与假 IDB 必须同步 —— 这才等价于真实浏览器里换域 */
function setHost(h) {
    currentHost = h;
    sandbox.location.hostname = h;
    sandbox.location.href = 'https://' + h + '/';
}
setHost('steamcommunity.com');   // 初始停在社区域（避免 init 自动建镜像干扰断言）

vm.createContext(sandbox);
vm.runInContext(hostLibSrc, sandbox, { filename: 'sglv-plugin-host.lib.js' });
vm.runInContext(newsLibSrc, sandbox, { filename: 'saa-game-news.lib.js' });
vm.runInContext(searchLibSrc, sandbox, { filename: 'saa-search.lib.js' });
vm.runInContext(authLibSrc, sandbox, { filename: 'saa-auth.lib.js' });
vm.runInContext(mainSrc, sandbox, { filename: 'steam-ai-agent.user.js' });

const API = sandbox.__SAA_TEST__;
const Search = sandbox.SAASearch;

(async () => {
    ok(!!API, '主脚本加载并暴露测试 API');
    ok(API && typeof API.pcReadLibraryMirror === 'function', '导出 pcReadLibraryMirror');
    ok(API && typeof API.pcWriteLibraryMirror === 'function', '导出 pcWriteLibraryMirror');
    ok(API && typeof API.pcLibraryMirrorFallback === 'function', '导出 pcLibraryMirrorFallback');

    const MIRROR_KEY = API.PC_LIB_MIRROR_KEY;
    ok(MIRROR_KEY === 'sa_sglv_library_mirror_v1', '镜像 GM 键名固定（同一脚本跨域共享的落点）');

    /* ================= ① 人话化年龄 ================= */
    ok(API.pcHumanAge(30 * 60 * 1000) === '30 分钟前', 'pcHumanAge：分钟');
    ok(API.pcHumanAge(3 * 3600 * 1000) === '3 小时前', 'pcHumanAge：小时');
    ok(API.pcHumanAge(50 * 3600 * 1000) === '2 天前', 'pcHumanAge：天');

    /* ================= ② 社区域：本域无库 + 无镜像 → 可执行的引导 ================= */
    setHost('steamcommunity.com');
    gmStore.delete(MIRROR_KEY);

    let lib = await API.pcReadSglvLibrary();
    ok(lib.ok === false, '社区域：本域读不到游戏库（IDB 按源隔离）');
    ok(/store\.steampowered\.com/.test(lib.error || ''), '错误信息引导回商店域');
    ok(/建立镜像/.test(lib.error || ''), '错误信息说明「打开一次面板即可建立镜像」');

    /* ================= ③ 商店域：读本域权威库并写镜像 ================= */
    setHost('store.steampowered.com');
    lib = await API.pcReadSglvLibrary();
    ok(lib.ok === true, '商店域：本域 IndexedDB 读到游戏库');
    ok(lib.viaMirror === false, '商店域数据来自本域权威缓存（非镜像）');
    ok(lib.games.length === 3, '读到 3 款游戏');

    const rawMirror = gmStore.get(MIRROR_KEY);
    ok(!!rawMirror, '商店域读取后自动写入跨域镜像');
    ok(rawMirror && rawMirror.v === 1 && Array.isArray(rawMirror.games), '镜像结构合法');
    ok(rawMirror && rawMirror.games.length === 3, '镜像含全部 3 款');
    ok(rawMirror && Array.isArray(rawMirror.games[0]) && rawMirror.games[0].length === 3,
        '镜像是紧凑元组 [appid,name,playtime]（不是原始大对象）');
    const mirrorBytes = JSON.stringify(rawMirror).length;
    ok(mirrorBytes < 5000, `镜像体积可控（${mirrorBytes} 字节，远小于原始 0.5~2MB 缓存）`);

    /* ================= ④ 社区域：同脚本 GM 存储跨域读到镜像 ================= */
    setHost('steamcommunity.com');
    const mir = API.pcReadLibraryMirror();
    ok(mir.ok === true, '社区域能读到商店域写的镜像（GM 存储跨域共享）');
    ok(mir.games.length === 3, '镜像内容完整');

    lib = await API.pcReadSglvLibrary();
    ok(lib.ok === true, '社区域：回退镜像后游戏库可用（原来直接报错）');
    ok(lib.viaMirror === true, '社区域明确标注数据来自跨域镜像');
    ok(typeof lib.ageMs === 'number' && lib.ageMs >= 0, '返回镜像年龄（供新鲜度声明）');
    ok(lib.games.length === 3, '镜像回退拿到全部 3 款游戏');

    /* ================= ⑤ 搜索浮窗：社区域不再报错 ================= */
    const raw = await Search.providers.getLibrary();
    ok(raw && Array.isArray(raw.games), '搜索浮窗数据源返回 { games:[...] }');
    ok(raw.games.length === 3, '社区域搜索浮窗能拿到游戏库');
    ok(/跨域镜像/.test(raw.note || ''), '搜索浮窗带 note 声明数据来自跨域镜像');
    ok(/快照/.test(raw.note || ''), 'note 里带快照时间');

    // 浮窗库把这批数据渲染成可搜索条目
    const res = await Search.search('博德');
    ok(res.library.items.length === 1, '社区域搜索「博德」命中游戏库条目');
    ok(res.library.error === '', '社区域搜索不再报红错（原来是一律失败）');
    ok(/跨域镜像/.test(res.library.note || ''), '库层把 note 透传到分组');
    ok(res.library.items[0].title === '博德之门3', '条目标题正确');

    /* ================= ⑥ 商店域：note 不应出现（走本域权威数据） ================= */
    setHost('store.steampowered.com');
    const rawStore = await Search.providers.getLibrary();
    ok(Array.isArray(rawStore), '商店域仍返回纯数组（向后兼容旧契约）');
    ok(rawStore.length === 3, '商店域游戏库正常');

    /* ================= ⑦ 镜像过期 → 视为无效，给引导 ================= */
    setHost('steamcommunity.com');
    const old = gmStore.get(MIRROR_KEY);
    gmStore.set(MIRROR_KEY, Object.assign({}, old, { ts: Date.now() - 8 * 864e5 }));
    const expiredMir = API.pcReadLibraryMirror();
    ok(expiredMir.expired === true, '超过 7 天的镜像标记为过期');
    lib = await API.pcReadSglvLibrary();
    ok(lib.ok === false, '过期镜像不再当作有效数据返回');
    ok(/过期/.test(lib.error || ''), '过期时说明镜像已过期');
    gmStore.set(MIRROR_KEY, old);

    /* ================= ⑧ 无镜像时的兜底不抛异常 ================= */
    gmStore.delete(MIRROR_KEY);
    lib = await API.pcReadSglvLibrary();
    ok(lib.ok === false && typeof lib.error === 'string', '无镜像时安全失败（不抛异常）');

    /* ================= ⑨ 自动建镜像（商店域 init 时跑） ================= */
    gmStore.delete(MIRROR_KEY);
    setHost('store.steampowered.com');
    await API.pcAutoMirrorLibrary();
    ok(!!gmStore.get(MIRROR_KEY), '商店域自动建立跨域镜像（社区页开箱即用）');

    setHost('steamcommunity.com');
    gmStore.delete(MIRROR_KEY);
    await API.pcAutoMirrorLibrary();
    ok(!gmStore.get(MIRROR_KEY), '社区域不建镜像（本域没有权威数据）');

    /* ================= ⑩ 工具层同步打通 ================= */
    const main = fs.readFileSync(path.join(ROOT, 'steam-ai-agent.user.js'), 'utf8');
    ok(main.includes("source: lib.viaMirror ? 'cross-domain-mirror' : 'local-indexeddb'"),
        'getStoryData 库模式返回数据来源');
    ok(main.includes("source: 'cross-domain-mirror'"), 'readPluginCache 跨域时标注镜像来源');
    ok(!main.includes('游戏库缓存属于 Steam 商店页，请在 store.steampowered.com 打开'),
        '搜索浮窗不再硬拦商店域');
    ok(!main.includes('我的游戏库缓存属于 Steam 商店页（store 域），请在 store.steampowered.com 打开后重试'),
        'getStoryData 不再硬拦商店域');
    ok(main.includes('@version      1.39.0'), '主脚本版本 1.39.0');
    const desc = (main.match(/@description\s+(.+)/) || [])[1] || '';
    ok(desc.includes('社区页也能搜'), '发布描述说明社区页可搜游戏库');

    /* 搜索浮窗库：note 契约 */
    const searchLib = fs.readFileSync(path.join(ROOT, 'libs', 'saa-search.lib.js'), 'utf8');
    ok(searchLib.includes("const VERSION = '1.1.0'"), '搜索浮窗库版本 1.1.0');
    ok(searchLib.includes('sa-search-note'), '搜索浮窗库含 note 样式');
    ok(searchLib.includes('${lib.note ?'), '搜索浮窗库渲染游戏库分组 note');
    ok(searchLib.includes('${news.note ?'), '搜索浮窗库渲染新闻分组 note');

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error('测试异常：', e);
    process.exit(1);
});
