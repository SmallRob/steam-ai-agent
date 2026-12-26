/**
 * 桥契约闭环测试：宿主插件写入的 localStorage 结构，必须能被 readPluginCache 正确消费。
 *
 * 这是阶段 2 最关键的一环——两侧各自单测都过，但若结构约定不一致（比如字段名对不上），
 * 组合起来就是静默失效。这里把 FA/SGLV 的真实桥输出灌进 AI 侧的 localStorage，
 * 再走完整 ToolRegistry.execute('readPluginCache', ...) 链路，验证契约闭合。
 *
 * 用法：node steam-ai-agent/test/bridge-contract.test.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const REPO = path.join(__dirname, '../..');
const AI_SRC = path.join(REPO, 'steam-ai-agent/steam-ai-agent.user.js');
const SGLV_SRC = path.join(REPO, 'steam-game-library-viewer/steam-game-library-viewer.user.js');
const FA_SRC = path.join(REPO, 'steam-family-analysis/steam-family-game-analysis.user.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}

function makeEl(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(), nodeType: 1, children: [],
        style: {}, dataset: {}, id: '',
        classList: { _s: new Set(), add(...c) { c.forEach(x => this._s.add(x)); }, remove(...c) { c.forEach(x => this._s.delete(x)); }, toggle() {}, contains(c) { return this._s.has(c); } },
        addEventListener() {}, removeEventListener() {},
        appendChild(c) { this.children.push(c); return c; },
        removeChild(c) { return c; }, remove() {},
        setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] ?? null; },
        querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 52, height: 52 }),
        focus() {}, click() {}, textContent: '', value: '', disabled: false, _html: '', content: '',
    };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
    return el;
}

function makeLocalStorage() {
    const m = new Map();
    return {
        m,
        get length() { return m.size; },
        key(i) { return Array.from(m.keys())[i] ?? null; },
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: (k) => m.delete(k),
        clear: () => m.clear(),
    };
}

// ---- 步骤 1：用宿主真实代码生成桥数据 ----
function hostBridgePayloads() {
    const sglvSrc = fs.readFileSync(SGLV_SRC, 'utf8');
    const faSrc = fs.readFileSync(FA_SRC, 'utf8');

    const sglvCode = sglvSrc.slice(
        sglvSrc.indexOf('const SAA_BRIDGE_KEY ='),
        sglvSrc.indexOf('// 启动补调一次'));
    const faCode = faSrc.slice(
        faSrc.indexOf('var SAA_FA_BRIDGE_KEY ='),
        faSrc.indexOf('// 启动补调一次'));

    const out = {};

    {
        const ls = makeLocalStorage();
        const gm = new Map([
            ['sgis-rates', { USD: 7.12, EUR: 7.81, CNY: 1 }],
            ['sgis-rates-ts', Date.now() - 600000],
            ['sglv_game_name_cache', { 730: { name: '反恐精英 2' }, 570: { name: 'DOTA 2' }, 440: { name: '军团要塞 2' } }],
        ]);
        const f = new Function(`
            const GM_getValue = arguments[0], lsSet = arguments[1], window = arguments[2];
            const localStorage = window.localStorage, console = { log(){}, warn(){} };
            const setTimeout = arguments[3], clearTimeout = arguments[4];
            const SGLV_GAME_NAME_KEY = 'sglv_game_name_cache';
            ${sglvCode}
            ;return writeSaaBridge;`)( (k, d) => (gm.has(k) ? gm.get(k) : d),
            (k, v) => { try { ls.setItem(k, v); return true; } catch { return false; } },
            { localStorage: ls }, setTimeout, clearTimeout);
        f();
        out.sglv = ls.getItem('__saa_bridge_sglv__');
    }

    {
        const ls = makeLocalStorage();
        const gm = new Map([['faWishlistDataCache', {
            data: {
                GameList: [730, 570, 440],
                GameInfo: {
                    730: { appid: 730, name: 'CS2', wishers: ['76561198000000001', '76561198000000002'], finalPrice: 0, originalPrice: 0, discountPct: 0, onSale: false, releaseDate: '2018-09-17', priority: 1 },
                    570: { appid: 570, name: 'Dota 2', wishers: ['76561198000000001'], finalPrice: 4800, originalPrice: 9600, discountPct: 50, onSale: true, releaseDate: '2013-07-09', priority: 2 },
                },
            },
            updatedAt: Date.now() - 1800000,
            gid: 'FG-CONTRACT',
        }]]);
        const f = new Function(`
            const GM_getValue = arguments[0], window = arguments[1];
            const localStorage = window.localStorage, console = { log(){}, warn(){} };
            const setTimeout = arguments[2], clearTimeout = arguments[3];
            var FA_WL_DATA_KEY = 'faWishlistDataCache';
            ${faCode}
            ;return writeSaaFaBridge;`)( (k) => gm.get(k), { localStorage: ls }, setTimeout, clearTimeout);
        f();
        out.fa = ls.getItem('__saa_bridge_fa__');
    }
    return out;
}

// ---- 步骤 2：把桥数据灌进 AI 沙箱，走真实 readPluginCache ----
function loadAgent(localStorageImpl) {
    const src = fs.readFileSync(AI_SRC, 'utf8');
    const store = new Map();
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
        Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error,
        Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
        URL, URLSearchParams,
        MutationObserver: class { observe() {} disconnect() {} },
        navigator: { userAgent: 'node' },
        location: { href: 'https://store.steampowered.com/', hostname: 'store.steampowered.com', pathname: '/' },
        GM_info: { script: { version: '1.12.0' } },
        GM_addStyle() {},
        GM_setValue(k, v) { store.set(k, v); },
        GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
        GM_deleteValue(k) { store.delete(k); },
        GM_xmlhttpRequest() { return { abort() {} }; },
        localStorage: localStorageImpl,
        __SAA_TEST_ENABLE__: true,
        g_steamID: '76561198142011559',
    };
    const bodyEl = makeEl('body');
    sandbox.document = {
        readyState: 'complete', title: '', cookie: '',
        addEventListener() {}, removeEventListener() {},
        createElement: (t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: t }),
        querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
        contains: () => false, body: bodyEl, documentElement: makeEl('html'), head: makeEl('head'),
    };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox;
    sandbox.globalThis = sandbox; sandbox.unsafeWindow = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox, { filename: 'steam-ai-agent.user.js' });
    return sandbox.__SAA_TEST__;
}

(async () => {
    const payloads = hostBridgePayloads();
    check('contract: host wrote __saa_bridge_sglv__', !!payloads.sglv, String(payloads.sglv).slice(0, 120));
    check('contract: host wrote __saa_bridge_fa__', !!payloads.fa, String(payloads.fa).slice(0, 120));

    // 原样灌入（不手工拼装，确保测的是两侧真实约定）
    const ls = makeLocalStorage();
    ls.setItem('__saa_bridge_sglv__', payloads.sglv);
    ls.setItem('__saa_bridge_fa__', payloads.fa);

    const api = loadAgent(ls);
    check('contract: agent api loaded', !!api && !!api.ToolRegistry);

    // ---- SGLV 桥 → AI ----
    const sglvRes = await api.ToolRegistry.execute('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_sglv__' });
    check('contract: AI reads SGLV bridge without drift', sglvRes.success === true && !sglvRes.data.drifted,
        JSON.stringify(sglvRes).slice(0, 200));
    check('contract: rates readable by AI', sglvRes.data.rates.map.USD === 7.12 && sglvRes.data.rates.map.EUR === 7.81,
        JSON.stringify(sglvRes.data.rates));
    const cn730 = sglvRes.data.names.entries.find(e => e.appid === '730');
    check('contract: Chinese game name readable by AI', cn730 && cn730.name === '反恐精英 2', JSON.stringify(sglvRes.data.names));
    check('contract: bridge top-level updatedAt is the bridge write time (fresh)',
        typeof sglvRes.data.cacheAgeMinutes === 'number' && sglvRes.data.cacheAgeMinutes <= 2,
        'age=' + sglvRes.data.cacheAgeMinutes);
    check('contract: true underlying data age exposed via ratesAgeMinutes',
        sglvRes.data.rates.ratesAgeMinutes >= 9 && sglvRes.data.rates.ratesAgeMinutes <= 12
        && sglvRes.data.rates.ratesStale === false,
        'ratesAge=' + sglvRes.data.rates.ratesAgeMinutes);

    // 按 appid 精确取中文名（模型实际会这么做）
    const one = await api.ToolRegistry.execute('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_sglv__', fields: '730' });
    check('contract: AI can query one appid Chinese name',
        one.data.names.entries.length === 1 && one.data.names.entries[0].name === '反恐精英 2',
        JSON.stringify(one.data.names));

    // ---- FA 桥 → AI ----
    const faRes = await api.ToolRegistry.execute('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_fa__' });
    check('contract: AI reads FA bridge without drift', faRes.success === true && !faRes.data.drifted,
        JSON.stringify(faRes).slice(0, 200));
    check('contract: familyGroupId readable', faRes.data.familyGroupId === 'FG-CONTRACT', String(faRes.data.familyGroupId));
    check('contract: wishlist total readable', faRes.data.wishlist.totalGames === 3, JSON.stringify(faRes.data.wishlist).slice(0, 160));
    const cs2 = faRes.data.wishlist.games.find(g => g.appid === 730);
    check('contract: wishlist wishers readable (who wants what)', cs2 && cs2.wishers.length === 2, JSON.stringify(cs2));
    const dota = faRes.data.wishlist.games.find(g => g.appid === 570);
    check('contract: wishlist discount/readable', dota && dota.discountPct === 50 && dota.onSale === true, JSON.stringify(dota));

    // ---- list 模式应能发现宿主写入的两个桥键 ----
    const listRes = await api.ToolRegistry.execute('readPluginCache', { plugin: 'bridge', mode: 'list' });
    check('contract: bridge list reports both keys present',
        listRes.success === true && listRes.data.declaredKeys.filter(k => k.present).length === 2,
        JSON.stringify(listRes.data.declaredKeys.map(k => [k.key, k.present])));

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
