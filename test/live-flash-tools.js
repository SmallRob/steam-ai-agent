/**
 * 真实 DeepSeek Flash 工具调用测试。
 * 不把密钥写进仓库：DS_KEY=sk-... node test/live-flash-tools.js
 * 模型默认 deepseek-flash（服务端列出的 id；deepseek-v4-flash 会被归一化成它）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const KEY = process.env.DS_KEY || '';
const MODEL = process.env.DS_MODEL || 'deepseek-flash';
if (!KEY) {
    console.log('SKIP 未设置 DS_KEY');
    process.exit(0);
}

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'steam-ai-agent.user.js'), 'utf8');
const newsLibSrc = fs.readFileSync(path.join(root, 'libs', 'saa-game-news.lib.js'), 'utf8');
const searchLibSrc = fs.readFileSync(path.join(root, 'libs', 'saa-search.lib.js'), 'utf8');
const authLibSrc = fs.readFileSync(path.join(root, 'libs', 'saa-auth.lib.js'), 'utf8');
const hostLibSrc = fs.readFileSync(path.join(root, 'libs', 'sglv-plugin-host.lib.js'), 'utf8');

const store = new Map([
    ['sa_ai_api_key', KEY],
    ['sa_ai_api_url', 'https://api.deepseek.com/v1/chat/completions'],
    ['sa_ai_model', MODEL],
    ['sa_settings', JSON.stringify({ maxIterations: 4 })],
]);

const idbData = new Map();
const idbStores = new Map();
function idbEnsure(dbName) {
    if (!idbData.has(dbName)) idbData.set(dbName, new Map());
    if (!idbStores.has(dbName)) idbStores.set(dbName, new Set());
}
function idbSeed(dbName, storeName, key, value) {
    idbEnsure(dbName);
    if (!idbData.get(dbName).has(storeName)) idbData.get(dbName).set(storeName, new Map());
    idbStores.get(dbName).add(storeName);
    idbData.get(dbName).get(storeName).set(key, value);
}

const now = Date.now();
idbSeed('sglv_kv', 'kv', 'sglv_cached_games', [
    { appid: 730, name: 'Counter-Strike 2', playtime_forever: 14430 },
    { appid: 1245620, name: 'ELDEN RING', playtime_forever: 3200 },
    { appid: 570, name: 'Dota 2', playtime_forever: 800 },
]);
function regRow(id, name, family, version) {
    return {
        key: 'shared:plugin:' + id,
        value: { id, name, family, version, versionSource: 'GM_info', ts: now },
        updatedAt: now,
        ownerPluginId: id,
    };
}
idbSeed('sglv_plugin_host_storage', 'kv', 'shared:plugin:sglv', regRow('sglv', 'Steam 游戏库展示', 'core', '2.30.0'));
idbSeed('sglv_plugin_host_storage', 'kv', 'shared:plugin:ai-agent', regRow('ai-agent', 'Steam AI Agent 对话智能体', 'ai', '1.36.0'));
idbSeed('sglv_plugin_host_storage', 'kv', 'shared:plugin:sfd', regRow('sfd', 'Steam 好友管理器', 'social', '1.5.3'));

function makeEl(tag) {
    const el = {
        tagName: String(tag || 'div').toUpperCase(), nodeType: 1, children: [],
        style: {}, dataset: {}, id: '', className: '',
        classList: {
            _s: new Set(),
            add(...c) { c.forEach((x) => this._s.add(x)); },
            remove(...c) { c.forEach((x) => this._s.delete(x)); },
            toggle(name, on) { if (on) this._s.add(name); else this._s.delete(name); },
            contains(c) { return this._s.has(c); },
        },
        addEventListener() {}, removeEventListener() {},
        appendChild(c) { this.children.push(c); return c; },
        removeChild(c) { return c; }, remove() {},
        setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] || null; },
        querySelector() { return null; }, querySelectorAll() { return []; },
        closest() { return null; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 52, height: 52 }; },
        focus() {}, click() {},
        textContent: '', value: '', disabled: false, _html: '',
    };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
    return el;
}

const localMap = new Map();
localMap.set('sme_inv_prices_v1', JSON.stringify({ prices: { 730: 12.5 }, ts: now }));
localMap.set('sme_inv_76561198000000001', JSON.stringify({ 730: { data: [{ name: 'AK' }], ts: now } }));

async function realXhr(opts) {
    const url = opts.url || '';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 120000);
    const headers = Object.assign({}, opts.headers || {});
    let body = opts.data;
    try {
        const res = await fetch(url, { method: opts.method || 'GET', headers, body, signal: ctrl.signal });
        const text = await res.text();
        const payload = { status: res.status, responseText: text, finalUrl: res.url };
        if (opts.onprogress) opts.onprogress(payload);
        if (opts.onload) opts.onload(payload);
    } catch (e) {
        if (e && e.name === 'AbortError') { if (opts.ontimeout) opts.ontimeout(); }
        else if (opts.onerror) opts.onerror();
    } finally {
        clearTimeout(timer);
    }
    return { abort() { ctrl.abort(); } };
}

const bodyEl = makeEl('body');
const sandbox = {
    console, setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
    Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error,
    Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    URL, URLSearchParams, TextEncoder, TextDecoder,
    crypto: require('crypto').webcrypto,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(fn) { return setTimeout(fn, 16); },
    cancelAnimationFrame(id) { clearTimeout(id); },
    navigator: { userAgent: 'node-live', clipboard: { writeText: async () => {} } },
    location: { href: 'https://store.steampowered.com/', hostname: 'store.steampowered.com', pathname: '/', origin: 'https://store.steampowered.com' },
    GM_info: { script: { version: '1.36.0' } },
    GM_addStyle() {},
    GM_setValue(k, v) { store.set(k, v); },
    GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
    GM_deleteValue(k) { store.delete(k); },
    GM_getResourceText() { return null; },
    GM_xmlhttpRequest: realXhr,
    __SAA_TEST_ENABLE__: true,
    g_steamID: '76561198000000001',
    indexedDB: {
        open(dbName) {
            const req = { onsuccess: null, onerror: null, onupgradeneeded: null };
            setTimeout(() => {
                idbEnsure(dbName);
                const stores = idbStores.get(dbName);
                const data = idbData.get(dbName);
                req.result = {
                    name: dbName,
                    objectStoreNames: { contains: (n) => stores.has(n) },
                    transaction(storeName) {
                        if (!stores.has(storeName)) throw new Error('NotFoundError: ' + storeName);
                        const bucket = data.get(storeName);
                        return {
                            objectStore() {
                                return {
                                    get(key) {
                                        const r = { onsuccess: null, onerror: null, result: bucket.has(key) ? bucket.get(key) : undefined };
                                        setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                        return r;
                                    },
                                    getAllKeys() {
                                        const r = { onsuccess: null, result: Array.from(bucket.keys()) };
                                        setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                        return r;
                                    },
                                    getAll() {
                                        const r = {
                                            onsuccess: null,
                                            result: Array.from(bucket.entries()).map(([k, v]) => (
                                                v && typeof v === 'object' && !Array.isArray(v) && v.key ? v : { key: k, value: v }
                                            )),
                                        };
                                        setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                        return r;
                                    },
                                    put() { const r = { onsuccess: null }; setTimeout(() => r.onsuccess && r.onsuccess(), 0); return r; },
                                };
                            },
                        };
                    },
                    close() {},
                };
                if (req.onsuccess) req.onsuccess();
            }, 0);
            return req;
        },
    },
    localStorage: {
        get length() { return localMap.size; },
        key(i) { return Array.from(localMap.keys())[i] ?? null; },
        getItem(k) { return localMap.has(k) ? localMap.get(k) : null; },
        setItem(k, v) { localMap.set(k, String(v)); },
        removeItem(k) { localMap.delete(k); },
    },
};
sandbox.document = {
    readyState: 'complete', title: 'Steam', cookie: '', visibilityState: 'visible',
    addEventListener() {}, removeEventListener() {},
    createElement: (t) => makeEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    contains: () => false,
    body: bodyEl, documentElement: makeEl('html'), head: makeEl('head'),
};
sandbox.window = sandbox;
sandbox.open = () => ({ closed: true, close() {}, focus() {} });
sandbox.self = sandbox;
sandbox.top = sandbox;
sandbox.globalThis = sandbox;
sandbox.unsafeWindow = sandbox;

vm.createContext(sandbox);
vm.runInContext(hostLibSrc, sandbox, { filename: 'sglv-plugin-host.lib.js' });
vm.runInContext(newsLibSrc, sandbox, { filename: 'saa-game-news.lib.js' });
vm.runInContext(searchLibSrc, sandbox, { filename: 'saa-search.lib.js' });
vm.runInContext(authLibSrc, sandbox, { filename: 'saa-auth.lib.js' });
vm.runInContext(src, sandbox, { filename: 'steam-ai-agent.user.js' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function brief(obj, n = 500) {
    let s;
    try { s = typeof obj === 'string' ? obj : JSON.stringify(obj); } catch { s = String(obj); }
    return s.length > n ? s.slice(0, n) + '…(' + s.length + ')' : s;
}

(async () => {
    await sleep(250);
    const api = sandbox.__SAA_TEST__;
    if (!api) { console.log('FAIL 脚本未导出测试接口'); process.exit(1); }
    const tools = api.ToolRegistry.toOpenAITools();
    console.log('TOOLS', tools.length, tools.map((t) => t.function.name).join(','));
    const schemaBytes = JSON.stringify(tools).length;
    console.log('SCHEMA_CHARS', schemaBytes);

    const cache = await api.ToolRegistry.execute('readPluginCache', {
        plugin: 'sglv', mode: 'query', key: 'sglv_cached_games', topN: 3,
    });
    console.log('DIRECT_CACHE', cache.success, brief(cache.summary || cache.error), brief(cache.data && cache.data.topGames, 240));

    sandbox.location.hostname = 'steamcommunity.com';
    const prefixHit = await api.ToolRegistry.execute('readPluginCache', {
        plugin: 'sme', mode: 'query', key: 'sme_inv_prices_v1',
    });
    sandbox.location.hostname = 'store.steampowered.com';
    const prefixKind = prefixHit.data && prefixHit.data.kind;
    console.log('PREFIX_COLLISION', prefixHit.success, 'kind=' + prefixKind, brief(prefixHit.error || prefixHit.summary));
    if (prefixKind === 'inventory') {
        console.log('FAIL exact cache key still swallowed by prefix');
        process.exit(2);
    }

    console.log('\n--- MODEL', MODEL, 'runAgentLoop ---');
    const t0 = Date.now();
    const result = await api.runAgentLoop(
        '请用工具回答，不要凭记忆编造：我的游戏库里玩得最多的前三款是什么、各玩了多少小时？游戏库请读本地插件缓存。',
        [],
        'agent_steam_general',
        () => {},
        (name, args, phase) => {
            if (phase === 'start') console.log('CALL', name, brief(args, 180));
        },
    );
    console.log('LOOP_MS', Date.now() - t0);
    console.log('ITER', result.iterations, 'completed', result.completed, 'error', result.error || '');
    console.log('TOOL_LOG', (result.toolCalls || []).map((t) => t.name + (t.result && t.result.success === false ? ':FAIL' : ':ok')).join(' | ') || '(none)');
    console.log('ANSWER', brief(result.response, 1200));
    const names = new Set((result.toolCalls || []).map((t) => t.name));
    const ok = names.has('readPluginCache') && result.completed && !result.error;
    console.log(ok ? 'PASS live tool routing' : 'FAIL live tool routing');
    process.exit(ok ? 0 : 2);
})().catch((e) => {
    console.error('FATAL', e && e.stack || e);
    process.exit(1);
});
