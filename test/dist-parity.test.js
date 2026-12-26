/* =====================================================================
 * 分发副本一致性测试（防「被测的≠发货的」漂移）
 * =====================================================================
 * 背景：私有主仓 SmallRob/steam-userscripts 是**源码**（带单测），
 *      公开仓 SmallRob/steam-namespace 是**分发副本**（供 @require 走 CDN）。
 *      历史上出现过「源码已修、分发副本还是旧的」——线上跑的和测过的不是同一个文件。
 *      本测试直接加载**分发副本**跑断言，确保发出去的就是对的。
 *
 * 分发仓不在本机时**跳过**（不误报失败）——可用环境变量 STEAM_NAMESPACE_DIR 指定。
 * ===================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const NS_DIR = path.resolve(process.env.STEAM_NAMESPACE_DIR || path.join(ROOT, '..', '..', 'steam-namespace'));

let pass = 0, fail = 0, skip = 0;
function ok(cond, name) {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`FAIL  ${name}`); }
}
function skipTest(name) { skip++; console.log(`  --  ${name}（跳过：分发仓不在本机）`); }

const LIBS = [
    { name: 'saa-search.lib.js', src: 'libs/saa-search.lib.js', dist: 'libs/saa-search.lib.js' },
    { name: 'saa-game-news.lib.js', src: 'libs/saa-game-news.lib.js', dist: 'libs/saa-game-news.lib.js' },
];

function makeEl() {
    const el = {
        children: [], style: {}, dataset: {}, id: '',
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        appendChild(c) { this.children.push(c); return c; }, removeChild(c) { return c; }, remove() {},
        addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
        setAttribute() {}, getAttribute() { return null; },
        querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
        focus() {}, click() {}, scrollTop: 0, scrollHeight: 0, clientWidth: 400, clientHeight: 600,
        textContent: '', value: '', disabled: false, _html: '', innerHTML: '',
    };
    return el;
}

function loadInSandbox(file) {
    const sandbox = {
        window: null, globalThis: null,
        document: {
            head: makeEl(), body: makeEl(), documentElement: makeEl(), readyState: 'complete',
            createElement: () => makeEl(), addEventListener() {}, removeEventListener() {},
            contains: () => false, querySelector: () => null, querySelectorAll: () => [],
        },
        setTimeout, clearTimeout, setInterval, clearInterval,
        console, Promise, Date, Math, JSON, RegExp, String, Number, Boolean, Array, Object, Set, Map, Error,
        parseInt, parseFloat, isFinite, isNaN, URL, URLSearchParams, TextEncoder, TextDecoder, Buffer,
        btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
        atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
        MutationObserver: class { observe() {} disconnect() {} },
        navigator: { userAgent: 'node-test' },
        location: { href: 'https://store.steampowered.com/', hostname: 'store.steampowered.com', pathname: '/' },
        GM_info: { script: { version: 'test' } },
        GM_addStyle() {},
        GM_setValue(k, v) { store.set(k, v); },
        GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
        GM_deleteValue(k) { store.delete(k); },
        GM_xmlhttpRequest() { return { abort() {} }; },
    };
    const store = new Map();
    sandbox.window = sandbox; sandbox.globalThis = sandbox;
    sandbox.self = sandbox; sandbox.top = sandbox; sandbox.unsafeWindow = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
    return sandbox;
}

const strip = (s) => s.replace(/\r\n/g, '\n');

(async () => {
    if (!fs.existsSync(NS_DIR) || !fs.existsSync(path.join(NS_DIR, 'libs'))) {
        console.log(`分发仓未找到：${NS_DIR}`);
        LIBS.forEach(l => skipTest(`${l.name} 分发副本一致性`));
        console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
        process.exit(0);
    }

    /* ============ saa-search.lib.js（v1.1.0：note 契约） ============ */
    {
        const L = LIBS[0];
        const srcPath = path.join(ROOT, L.src);
        const distPath = path.join(NS_DIR, L.dist);
        if (!fs.existsSync(distPath)) { skipTest(`${L.name} 未上架`); }
        else {
            const src = strip(fs.readFileSync(srcPath, 'utf8'));
            const dist = strip(fs.readFileSync(distPath, 'utf8'));
            ok(src === dist, `${L.name}：分发副本内容与源一致（strip CR）`);

            const sb = loadInSandbox(distPath);
            const S = sb.SAASearch;
            ok(!!S, `${L.name}：分发副本可加载`);
            ok(S && S.VERSION === '1.1.0', `${L.name}：分发副本版本 1.1.0（实际 ${S && S.VERSION}）`);
            ok(S && typeof S.setProviders === 'function', `${L.name}：分发副本导出 setProviders`);

            if (S) {
                // 新契约 { games, note }
                S.setProviders({
                    getLibrary: async () => ({ games: [{ appid: 1, name: '博德之门3', playtime_forever: 120 }], note: '跨域镜像 · 快照 2 天前' }),
                    getNews: async () => [{ title: '新闻甲', url: 'https://a.com/1' }],
                });
                const r = await S.search('博德');
                ok(r.library.items.length === 1, `${L.name}：分发副本支持 {games,note} 契约`);
                ok(/跨域镜像/.test(r.library.note || ''), `${L.name}：分发副本把 note 透传到分组`);
                ok(/sa-search-note/.test(S.CSS), `${L.name}：分发副本含 note 样式`);

                // 旧契约（纯数组）仍兼容
                S.setProviders({ getLibrary: async () => [{ appid: 2, name: '艾尔登法环' }], getNews: async () => [] });
                const r2 = await S.search('艾尔登');
                ok(r2.library.items.length === 1 && r2.library.note === '', `${L.name}：分发副本向后兼容旧数组契约`);
            }
        }
    }

    /* ============ saa-game-news.lib.js（v1.3.0：标题栏增强搜索） ============ */
    {
        const L = LIBS[1];
        const srcPath = path.join(ROOT, L.src);
        const distPath = path.join(NS_DIR, L.dist);
        if (!fs.existsSync(distPath)) { skipTest(`${L.name} 未上架`); }
        else {
            const src = strip(fs.readFileSync(srcPath, 'utf8'));
            const dist = strip(fs.readFileSync(distPath, 'utf8'));
            ok(src === dist, `${L.name}：分发副本内容与源一致（strip CR）`);

            const sb = loadInSandbox(distPath);
            const G = sb.SAAGameNews;
            ok(!!G, `${L.name}：分发副本可加载`);
            ok(G && G.VERSION === '1.3.0', `${L.name}：分发副本版本 1.3.0（实际 ${G && G.VERSION}）`);
            ok(G && typeof G.setSearchProviders === 'function', `${L.name}：分发副本导出 setSearchProviders`);
            ok(G && /\.sa-news-hs\{position:relative/.test(G.CSS), `${L.name}：分发副本含标题栏搜索框 CSS`);

            if (G) {
                G.setSearchProviders({
                    webSearch: async () => ({ ok: true, items: [{ title: '网页新闻标题', url: 'https://n.com/1', site: '站', date: '2026-10-20', summary: '摘要' }] }),
                    chat: async () => ({ ok: true, text: '{"answer":"速览","items":[]}' }),
                });
                const r = await G.search('游戏');
                ok(r.groups.length === 2 && r.groups[0].key === 'web' && r.groups[1].key === 'ai',
                    `${L.name}：分发副本增强搜索产出「网页检索 + AI 速览」`);
            }
        }
    }

    console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error('测试异常：', e);
    process.exit(1);
});
