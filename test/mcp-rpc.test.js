'use strict';
/**
 * v2.2.0 MCP 本地桥离线回归测试。
 * 用法：node steam-ai-agent/test/mcp-rpc.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const SRC = fs.readFileSync(path.join(__dirname, '../steam-ai-agent.user.js'), 'utf8');
const NEWS_LIB_SRC = fs.readFileSync(path.join(__dirname, '../libs/saa-game-news.lib.js'), 'utf8');
const TEST_TOKEN = 'mcp_test_token_1234567890abcdefgh';

function makeEl(tag) {
    const el = {
        tagName: String(tag || 'div').toUpperCase(), nodeType: 1, children: [], style: {}, dataset: {}, id: '',
        classList: { _s: new Set(), add(...c) { c.forEach((x) => this._s.add(x)); }, remove(...c) { c.forEach((x) => this._s.delete(x)); }, toggle() {}, contains(c) { return this._s.has(c); } },
        addEventListener() {}, removeEventListener() {},
        appendChild(c) { this.children.push(c); return c; }, removeChild(c) { return c; }, remove() {},
        setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] ?? null; },
        querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 40, height: 40 }),
        focus() {}, click() {}, textContent: '', value: '', disabled: false, _html: '', content: '',
    };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
    return el;
}

function loadAgent({ token = TEST_TOKEN, source = SRC } = {}) {
    const store = new Map();
    if (typeof token === 'string') store.set('sa_mcp_token', token);
    const listeners = new Map();
    const windowPosts = [];

    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
        Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error,
        Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN,
        encodeURIComponent, decodeURIComponent, URL, URLSearchParams, AbortController,
        crypto: crypto.webcrypto, TextEncoder, TextDecoder,
        Uint8Array,
        MutationObserver: class { observe() {} disconnect() {} },
        navigator: { userAgent: 'node-test' },
        location: {
            href: 'https://store.steampowered.com/app/730/',
            origin: 'https://store.steampowered.com',
            hostname: 'store.steampowered.com',
            pathname: '/app/730/',
        },
        GM_info: { script: { version: '2.2.0' } },
        GM_addStyle() {},
        GM_setValue(k, v) { store.set(k, v); },
        GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
        GM_deleteValue(k) { store.delete(k); },
        GM_getResourceText() { return null; },
        GM_xmlhttpRequest(opts) {
            setTimeout(() => {
                if (String(opts.url).includes('/api/storesearch')) {
                    opts.onload({
                        status: 200,
                        responseText: JSON.stringify({ items: [{ id: 730, name: 'Counter-Strike 2', price: { final: 0, discount_percent: 0 } }] }),
                    });
                    return;
                }
                opts.onerror && opts.onerror(new Error('offline mock'));
            }, 0);
            return { abort() {} };
        },
        localStorage: {
            get length() { return 0; }, key() { return null; }, getItem() { return null; }, setItem() {}, removeItem() {},
        },
        indexedDB: { async databases() { return []; } },
        addEventListener(type, cb) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(cb);
        },
        removeEventListener(type, cb) {
            if (listeners.has(type)) listeners.get(type).delete(cb);
        },
        postMessage(data, targetOrigin) {
            windowPosts.push({ data, targetOrigin });
            setTimeout(() => emitWindow('message', {
                source: sandbox, origin: 'https://store.steampowered.com', data,
            }), 0);
        },
        __SAA_TEST_ENABLE__: true,
    };
    sandbox.document = {
        readyState: 'complete', title: '', cookie: '',
        addEventListener() {}, removeEventListener() {},
        createElement: (t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: t }),
        querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
        contains: () => false, body: makeEl('body'), documentElement: makeEl('html'), head: makeEl('head'),
    };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox;
    sandbox.globalThis = sandbox; sandbox.unsafeWindow = sandbox;

    function emitWindow(type, event) {
        for (const cb of Array.from(listeners.get(type) || [])) cb(event);
    }

    vm.createContext(sandbox);
    vm.runInContext(NEWS_LIB_SRC, sandbox, { filename: 'saa-game-news.lib.js' });
    vm.runInContext(source, sandbox, { filename: 'steam-ai-agent.user.js' });

    function sendPageMessage(data, { origin = 'https://store.steampowered.com', source: eventSource = sandbox, timeoutMs = 300 } = {}) {
        const requestId = (data && data.requestId) || `req_${Math.random().toString(36).slice(2)}`;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                sandbox.removeEventListener('message', onMessage);
                reject(new Error('page bridge timeout'));
            }, timeoutMs);
            const onMessage = (ev) => {
                if (ev.data && ev.data.source === 'SAA_MCP_RESPONSE' && ev.data.requestId === requestId) {
                    clearTimeout(timer);
                    sandbox.removeEventListener('message', onMessage);
                    resolve(ev.data);
                }
            };
            sandbox.addEventListener('message', onMessage);
            setTimeout(() => emitWindow('message', {
                source: eventSource, origin, data: { ...data, requestId },
            }), 0);
        });
    }

    function expectNoPageResponse(data, options) {
        return new Promise((resolve, reject) => {
            let responded = false;
            const onMessage = (ev) => {
                if (ev.data && ev.data.source === 'SAA_MCP_RESPONSE' && ev.data.requestId === data.requestId) responded = true;
            };
            sandbox.addEventListener('message', onMessage);
            emitWindow('message', { source: sandbox, origin: 'https://store.steampowered.com', ...options, data });
            setTimeout(() => {
                sandbox.removeEventListener('message', onMessage);
                try { assert.equal(responded, false, '不应返回响应'); resolve(true); } catch (e) { reject(e); }
            }, 50);
        });
    }

    return { sandbox, store, api: sandbox.__SAA_TEST__, sendPageMessage, expectNoPageResponse, windowPosts, evalVm: (code) => vm.runInContext(code, sandbox) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function envelope(method, params, overrides = {}) {
    return {
        source: 'SAA_MCP_REQUEST',
        v: 1,
        requestId: `r_${Math.random().toString(36).slice(2)}`,
        token: TEST_TOKEN,
        method,
        params: params || {},
        ...overrides,
    };
}

(async () => {
    let pass = 0;
    const check = async (name, fn) => {
        await fn();
        pass++;
        console.log(`PASS ${name}`);
    };

    await check('脚本头部升级到 2.2.0', () => {
        assert.match(SRC, /@version\s+2\.2\.0/);
    });

    const h = loadAgent();
    await sleep(250);

    await check('启动自动生成合法随机令牌并持久化', async () => {
        const fresh = loadAgent({ token: null });
        await sleep(200);
        const token = fresh.store.get('sa_mcp_token');
        assert.ok(fresh.api.isValidMcpToken(token));
        assert.equal(token.length, 64);
        assert.equal(fresh.api.getMcpToken(), token);
    });

    await check('错误令牌被 UNAUTHORIZED 拒绝且不泄露真实令牌', async () => {
        const res = await h.api.dispatchMcpRpc(envelope('health', {}, { token: 'wrong_token_12345678901234567890' }));
        assert.equal(res.ok, false);
        assert.equal(res.error.code, 'UNAUTHORIZED');
        assert.ok(!JSON.stringify(res).includes(TEST_TOKEN));
    });

    await check('health 返回版本和能力但不包含令牌或 API Key', async () => {
        const res = await h.api.dispatchMcpRpc(envelope('health'));
        assert.equal(res.ok, true);
        assert.equal(res.result.version, '2.2.0');
        assert.equal(res.result.toolCount, 19);
        assert.deepEqual(JSON.parse(JSON.stringify(res.result.capabilities)), { tools: true, jobs: false, ask: false, steamWrite: false });
        assert.ok(!JSON.stringify(res.result).includes(TEST_TOKEN));
        assert.ok(!JSON.stringify(res.result).includes('sa_ai_api_key'));
    });

    await check('tools.list 输出可序列化 JSON Schema', async () => {
        const res = await h.api.dispatchMcpRpc(envelope('tools.list'));
        assert.equal(res.ok, true);
        assert.equal(res.result.tools.length, 19);
        assert.ok(res.result.tools.some((t) => t.name === 'searchGames' && t.inputSchema.required.includes('query')));
        assert.ok(!('execute' in res.result.tools[0]));
    });

    await check('tools.call 执行真实 ToolRegistry 工具', async () => {
        const res = await h.api.dispatchMcpRpc(envelope('tools.call', { name: 'searchGames', arguments: { query: 'cs2' } }));
        assert.equal(res.ok, true);
        assert.equal(res.result.success, true);
        assert.equal(res.result.data[0].appid, 730);
    });

    await check('未知工具、坏参数、超 64KB 参数均被拒绝', async () => {
        const unknown = await h.api.dispatchMcpRpc(envelope('tools.call', { name: 'noSuchTool', arguments: {} }));
        assert.equal(unknown.error.code, 'TOOL_NOT_FOUND');
        const badArgs = await h.api.dispatchMcpRpc(envelope('tools.call', { name: 'searchGames', arguments: [] }));
        assert.equal(badArgs.error.code, 'INVALID_ARGS');
        const huge = await h.api.dispatchMcpRpc(envelope('tools.call', { name: 'searchGames', arguments: { query: 'x'.repeat(66000) } }));
        assert.equal(huge.error.code, 'INVALID_ARGS');
        const badMethod = await h.api.dispatchMcpRpc(envelope('eval', {}));
        assert.equal(badMethod.error.code, 'METHOD_NOT_FOUND');
    });

    await check('禁用工具不暴露给默认列表且不可调用', async () => {
        h.api.ToolRegistry.register({ name: 'mcpDisabledProbe', description: 'test', enabled: () => false, parameters: { type: 'object', properties: {} }, async execute() { return { success: true }; } });
        try {
            const listed = await h.api.dispatchMcpRpc(envelope('tools.list'));
            assert.ok(!listed.result.tools.some((t) => t.name === 'mcpDisabledProbe'));
            const called = await h.api.dispatchMcpRpc(envelope('tools.call', { name: 'mcpDisabledProbe', arguments: {} }));
            assert.equal(called.error.code, 'TOOL_DISABLED');
        } finally {
            h.api.ToolRegistry._tools.delete('mcpDisabledProbe');
        }
    });

    await check('init 自动挂载 window message 桥并按 requestId 返回响应', async () => {
        const id = 'roundtrip_001';
        const res = await h.sendPageMessage(envelope('tools.call', { name: 'searchGames', arguments: { query: 'cs' } }, { requestId: id }));
        assert.equal(res.requestId, id);
        assert.equal(res.ok, true);
        assert.equal(res.result.data[0].name, 'Counter-Strike 2');
    });

    await check('跨 origin 和非请求 source 的消息被忽略', async () => {
        await h.expectNoPageResponse(envelope('health', {}, { requestId: 'wrong_origin' }), { origin: 'https://evil.example' });
        await h.expectNoPageResponse({ source: 'OTHER_SCRIPT', requestId: 'wrong_kind', token: TEST_TOKEN });
    });

    await check('并发上限保护（第 9 个并发调用被拒绝）', async () => {
        h.api.ToolRegistry.register({
            name: 'mcpSlowProbe', description: 'test', parameters: { type: 'object', properties: {} },
            async execute() { await sleep(80); return { success: true }; },
        });
        try {
            const calls = Array.from({ length: 9 }, () => h.api.dispatchMcpRpc(envelope('tools.call', { name: 'mcpSlowProbe', arguments: {} })));
            const results = await Promise.all(calls);
            assert.equal(results.filter((r) => r.ok === true).length, 8);
            assert.equal(results.filter((r) => !r.ok && r.error.code === 'TOO_MANY_REQUESTS').length, 1);
        } finally {
            h.api.ToolRegistry._tools.delete('mcpSlowProbe');
        }
    });

    await check('变异自检：移除令牌比较后错误令牌会被放行', async () => {
        const needle = "typeof message.token !== 'string' || message.token !== expectedToken";
        assert.ok(SRC.includes(needle), '令牌比较代码应存在');
        const mutated = SRC.replace(needle, "typeof message.token !== 'string'");
        assert.notEqual(mutated, SRC);
        const mh = loadAgent({ source: mutated });
        await sleep(200);
        const baseline = await h.api.dispatchMcpRpc(envelope('health', {}, { token: 'wrong_token_12345678901234567890' }));
        const bypassed = await mh.api.dispatchMcpRpc(envelope('health', {}, { token: 'wrong_token_12345678901234567890' }));
        assert.equal(baseline.ok, false);
        assert.equal(bypassed.ok, true, '变异后越权被测试捕获（证明用例非恒绿）');
    });

    await check('变异自检：移除 origin 校验后跨源消息会被处理', async () => {
        const needle = 'if (!expectedOrigin || event.origin !== expectedOrigin) return;';
        assert.ok(SRC.includes(needle), 'origin 校验代码应存在');
        const mutated = SRC.replace(needle, 'if (!expectedOrigin) return;');
        const mh = loadAgent({ source: mutated });
        await sleep(200);
        // 通过 mh 暴露的 roundtrip 接口发伪造 origin
        const resp = await mh.sendPageMessage(envelope('health', {}, { requestId: 'mutation_origin' }), { origin: 'https://evil.example' });
        const crossOriginResponded = resp && resp.ok === true;
        assert.equal(crossOriginResponded, true, '变异后跨源请求被执行，测试能捕获该违规');
    });

    console.log(`\nMCP RPC 测试通过：${pass} 项（含 2 项变异自检）`);
})().catch((e) => {
    console.error('FAIL', e);
    process.exitCode = 1;
});
