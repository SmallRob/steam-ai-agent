/**
 * 远程调用服务 + AI Agent 工具加载 · 真实链路测试（真实 DeepSeek deepseek-flash）
 *
 * 覆盖面：
 *   A. 工具加载面（离线确定性断言）
 *      - ToolRegistry 注册完整性、OpenAI tools schema 合法性
 *      - 智能体工具子集授权（pickTools 过滤 + 未知名回退）
 *      - enabled 可用性门（未配置远程数据中枢时 searchLocalDb 不进工具面）
 *      - 条件注册优雅降级（无 GameNews 库时 getGameNewsDigest 不注册）
 *   B. 远程调用服务（真实 api.deepseek.com）
 *      - ModelManager 旧键迁移（provider 识别）
 *      - callAiChat 非流式 / SSE 流式（onChunk 增量）
 *      - 原生 tool_calls：tools 参数下发 → 增量 SSE 拼装 → normalize 解析
 *      - HTTP 错误透传（坏 Key → HTTP 401 文案）
 *      - usage token 记账
 *   C. 全链路 runAgentLoop（真实模型决策 → 工具执行 → 结果回灌 → 中文回答）
 *      - 含智能体工具子集授权的执行期二次校验
 *   D. 环境软检查（不影响退出码）：webSearch 联网检索服务、getGameDetail 真实 Steam
 *
 * 用法：
 *   $env:DS_KEY='sk-xxx'; node test/remote-call-live.test.js
 * 可选：DS_MODEL（默认 deepseek-flash）、DS_URL（默认 https://api.deepseek.com/v1/chat/completions）
 *
 * 不设 DS_KEY 时打印用法并跳过（exit 0），不硬编码任何密钥。
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const DS_KEY = process.env.DS_KEY || '';
const DS_MODEL = process.env.DS_MODEL || 'deepseek-flash';
const DS_URL = process.env.DS_URL || 'https://api.deepseek.com/v1/chat/completions';

if (!DS_KEY) {
    console.log('SKIP: 需要环境变量 DS_KEY（真实 DeepSeek API Key）');
    console.log('示例: $env:DS_KEY="sk-xxx"; node test/remote-call-live.test.js');
    process.exit(0);
}

const src = fs.readFileSync(path.join(__dirname, '../steam-ai-agent.user.js'), 'utf8');

function makeEl(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(), nodeType: 1, children: [],
        style: {}, dataset: {}, id: '',
        classList: {
            _s: new Set(),
            add(...c) { c.forEach(x => this._s.add(x)); },
            remove(...c) { c.forEach(x => this._s.delete(x)); },
            toggle(n, on) { on ? this._s.add(n) : this._s.delete(n); },
            contains(c) { return this._s.has(c); },
        },
        addEventListener() {}, removeEventListener() {},
        appendChild(c) { this.children.push(c); return c; },
        removeChild(c) { return c; }, remove() {},
        setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k] ?? null; },
        querySelector() { return null; }, querySelectorAll() { return []; },
        closest() { return null; },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 52, height: 52 }),
        focus() {}, click() {},
        textContent: '', value: '', disabled: false, _html: '', content: '',
    };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
    return el;
}

const store = new Map([
    ['sa_ai_api_key', DS_KEY],
    ['sa_ai_api_url', DS_URL],
    ['sa_ai_model', DS_MODEL],
]);

// 真实网络：GM_xmlhttpRequest → fetch（onprogress 以累积 responseText 模拟流式回调）
function gmRequest(opts) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 120000);
    const headers = opts.headers || {};
    const stream = !!(opts.data && String(opts.data).includes('"stream":true'));
    fetch(opts.url, {
        method: opts.method || 'GET',
        headers,
        body: opts.data,
        signal: ctrl.signal,
    }).then(async (r) => {
        clearTimeout(timer);
        if (stream && opts.onprogress && r.body && typeof r.body.getReader === 'function') {
            // 模拟 GM_xmlhttpRequest 流式语义：responseText 为“累积全文”，分片触发 onprogress
            const reader = r.body.getReader();
            const dec = new TextDecoder();
            let acc = '';
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                acc += dec.decode(value, { stream: true });
                opts.onprogress({ responseText: acc });
            }
            acc += dec.decode();
            opts.onload && opts.onload({ status: r.status, responseText: acc });
            return;
        }
        const responseText = await r.text();
        if (stream && opts.onprogress && responseText) opts.onprogress({ responseText });
        opts.onload && opts.onload({ status: r.status, responseText });
    }).catch((e) => {
        clearTimeout(timer);
        if (e.name === 'AbortError') opts.ontimeout && opts.ontimeout();
        else opts.onerror && opts.onerror();
    });
    return { abort() { try { ctrl.abort(); } catch {} } };
}

const sandbox = {
    console, setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
    Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error, TypeError,
    Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    URL, URLSearchParams, fetch, AbortController,
    indexedDB: { open() { const req = {}; setTimeout(() => req.onerror && req.onerror(), 0); return req; } },
    localStorage: (() => {
        const m = new Map();
        return {
            get length() { return m.size; },
            key(i) { return Array.from(m.keys())[i] ?? null; },
            getItem: (k) => (m.has(k) ? m.get(k) : null),
            setItem: (k, v) => m.set(k, String(v)),
            removeItem: (k) => m.delete(k),
            clear: () => m.clear(),
        };
    })(),
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { userAgent: 'node-live-test' },
    location: { href: 'https://store.steampowered.com/', hostname: 'store.steampowered.com', pathname: '/' },
    GM_info: { script: { version: 'live-test' } },
    GM_addStyle() {},
    GM_setValue(k, v) { store.set(k, v); },
    GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
    GM_deleteValue(k) { store.delete(k); },
    GM_xmlhttpRequest: gmRequest,
    __SAA_TEST_ENABLE__: true,
};
const bodyEl = makeEl('body');
sandbox.document = {
    readyState: 'complete', title: '', cookie: '',
    addEventListener() {}, removeEventListener() {},
    createElement: (t) => makeEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    contains: () => false,
    body: bodyEl, documentElement: makeEl('html'), head: makeEl('head'),
};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox;
sandbox.globalThis = sandbox; sandbox.unsafeWindow = sandbox;

vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'steam-ai-agent.user.js' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}
function soft(name, info) { console.log('SOFT ' + name + (info ? ' | ' + info : '')); }
const J = (o) => { try { return JSON.stringify(o); } catch { return String(o); } };

(async () => {
    await sleep(300);
    const api = sandbox.__SAA_TEST__;
    check('harness: __SAA_TEST__ 已导出', !!api && typeof api.callAiChat === 'function');

    // ================= A. 工具加载面 =================
    console.log('\n---- A. AI Agent 工具加载 ----');
    const TR = api.ToolRegistry;
    const allTools = TR.getAll();
    check('A1 工具注册数量 >= 20', allTools.length >= 20, 'got ' + allTools.length + ': ' + allTools.map(t => t.name).join(','));
    check('A2 核心工具已注册', ['getGameDetail', 'getOwnedGames', 'readPluginCache', 'webSearch', 'webFetch'].every(n => !!TR.get(n)));

    const openaiTools = TR.toOpenAITools();
    const schemaBad = openaiTools.filter(t =>
        t.type !== 'function'
        || !t.function
        || !/^[A-Za-z0-9_]{1,64}$/.test(t.function.name || '')
        || !t.function.description
        || !t.function.parameters
        || t.function.parameters.type !== 'object');
    check('A3 OpenAI tools schema 全量合法', schemaBad.length === 0, J(schemaBad.map(t => t.function?.name)));

    const names = new Set(openaiTools.map(t => t.function.name));
    check('A4 工具面无重复名', names.size === openaiTools.length);

    const subset = TR.toOpenAITools(['getGameDetail']);
    check('A5 智能体工具子集过滤生效', subset.length === 1 && subset[0].function.name === 'getGameDetail');
    check('A6 未知工具名回退全量（配置异常保护）', TR.toOpenAITools(['nope_tool_x']).length === openaiTools.length);

    const desc = TR.getToolsDescription(['getGameDetail']);
    check('A7 getToolsDescription 含工具名与参数', desc.includes('【getGameDetail】') && desc.includes('参数'));

    check('A8 v2.0.0: data-hub 工具已移除（searchLocalDb 不在工具面）', !names.has('searchLocalDb'));
    sandbox.GM_setValue('sa_hub_config_v2', J({ baseUrl: 'https://hub.invalid.test' }));
    check('A9 v2.0.0: 旧 hub 配置不会让 searchLocalDb 重新出现',
        !TR.toOpenAITools().some(t => t.function.name === 'searchLocalDb'));
    sandbox.GM_deleteValue('sa_hub_config_v2');

    check('A11 条件注册降级：无 GameNews 库时 getGameNewsDigest 不注册', !TR.get('getGameNewsDigest'));

    // ================= B. 远程调用服务 =================
    console.log('\n---- B. 远程调用服务（真实 DeepSeek ' + DS_MODEL + '）----');
    api.ModelManager.init();
    const modelsRaw = String(sandbox.GM_getValue('sa_model_configs', ''));
    check('B1 ModelManager 旧键迁移：识别 DeepSeek 并建档', modelsRaw.includes(DS_MODEL) && modelsRaw.includes('"deepseek"'), modelsRaw.slice(0, 160));

    // B2 非流式
    const t1 = Date.now();
    const r1 = await api.callAiChat('请只回复两个大写字母：OK', { isolated: true, temperature: 0 });
    check('B2 非流式调用返回正文', /OK/i.test(r1.content), 'content=' + J(r1.content).slice(0, 120) + ' streamed=' + r1.streamed);
    console.log(`      → 非流式耗时 ${((Date.now() - t1) / 1000).toFixed(1)}s`);

    // B3 流式（SSE 增量 + onChunk）
    const chunks = [];
    const t2 = Date.now();
    const r2 = await api.callAiChat('请用一句中文介绍你自己（不超过 30 字）。', {
        isolated: true, onChunk: (full) => chunks.push(full),
    });
    const zh = /[\u4e00-\u9fa5]/.test(r2.content);
    check('B3 流式调用：onChunk 增量 + 最终正文', chunks.length >= 1 && zh && r2.content.length > 5,
        'chunks=' + chunks.length + ' content=' + J(r2.content).slice(0, 100));
    check('B3b 流式增量是前缀累积（全量快照语义）',
        chunks.every((c, i) => i === 0 || c.length >= chunks[i - 1].length));
    console.log(`      → 流式耗时 ${((Date.now() - t2) / 1000).toFixed(1)}s，onChunk ${chunks.length} 帧`);

    // B4 原生 tool_calls：tools 下发 + SSE 增量拼装 + 解析
    const toolsForCall = TR.toOpenAITools(['getGameDetail']);
    const t3 = Date.now();
    const r3 = await api.callAiChat('请调用 getGameDetail 工具查询 appid 1245620 的信息。只调用工具，不要直接回答问题。', {
        isolated: true, tools: toolsForCall, temperature: 0,
    });
    const tc0 = r3.toolCalls[0];
    let argsObj = null;
    try { argsObj = typeof tc0?.arguments === 'string' ? JSON.parse(tc0.arguments) : tc0?.arguments; } catch {}
    check('B4 原生 tool_calls 返回', r3.toolCalls.length >= 1, 'calls=' + J(r3.toolCalls.map(c => c.name)));
    check('B4b tool_calls 解析出 name + 合法 JSON arguments',
        tc0 && tc0.name === 'getGameDetail' && argsObj && typeof argsObj === 'object'
        && String(argsObj.appid) === '1245620',
        'name=' + tc0?.name + ' args=' + J(tc0?.arguments).slice(0, 120));
    console.log(`      → tool_calls 耗时 ${((Date.now() - t3) / 1000).toFixed(1)}s`);

    // B5 HTTP 错误透传（坏 Key → 401 文案）
    // 注意：callAiChat 走 ModelManager 内存缓存（getAiConfig → getConfig），
    // 直接改 GM 键 sa_model_configs 不生效，必须 updateModel 改模型对象（见 2026-10-19 经验）
    const activeId = api.ModelManager.getActiveModelId();
    try {
        api.ModelManager.updateModel(activeId, { apiKey: 'sk-invalid-key-for-error-path-test' });
        let err5 = '';
        try { await api.callAiChat('你好', { isolated: true }); } catch (e) { err5 = e.message; }
        check('B5 坏 Key 报 HTTP 401 并透传错误文案', /HTTP 401/.test(err5), err5.slice(0, 160));
    } finally {
        api.ModelManager.updateModel(activeId, { apiKey: DS_KEY });
    }

    // B6 usage token 记账
    const statsRaw = sandbox.GM_getValue('sa_token_stats_v1', '');
    let stats = {};
    try { stats = JSON.parse(statsRaw || '{}'); } catch {}
    check('B6 usage/token 记账（真实 usage 优先）', (stats.requestCount || 0) >= 2 && (stats.totalPromptTokens || 0) > 0, J(stats));

    // ================= C. 全链路 runAgentLoop =================
    console.log('\n---- C. runAgentLoop 全链路（真实模型 + 真实工具执行）----');
    const ask = '必须使用 readPluginCache 工具（plugin=sglv，mode=list）查看 sglv 插件声明了哪些缓存键，然后把结果用中文告诉我。';
    const c1Chunks = [];
    const t4 = Date.now();
    const loop1 = await api.runAgentLoop(ask, [], 'agent_steam_general', (t) => c1Chunks.push(t), () => {});
    const secs = ((Date.now() - t4) / 1000).toFixed(1);
    console.log(`      → 迭代 ${loop1.iterations} 次 | 工具 ${loop1.toolCalls.map(t => t.name + '(' + (t.result?.success ? 'ok' : 'fail') + ')').join(', ') || '(无)'} | 耗时 ${secs}s`);
    console.log('      → 最终回答:\n' + String(loop1.response).split('\n').slice(0, 10).map(l => '        ' + l).join('\n') + '\n');
    check('C1 agent 循环正常收尾', loop1.completed === true, J({ error: loop1.error }));
    check('C2 模型真实发起了工具调用', loop1.toolCalls.length > 0, 'tools=' + J(loop1.toolCalls.map(t => t.name)));
    check('C3 目标工具被执行且执行成功',
        loop1.toolCalls.some(t => t.name === 'readPluginCache' && t.result?.success === true),
        J(loop1.toolCalls.map(t => [t.name, t.result?.success])));
    check('C4 最终回答为非空中文', /[\u4e00-\u9fa5]/.test(String(loop1.response)) && String(loop1.response).length > 15,
        String(loop1.response).slice(0, 120));

    // C5 工具子集授权 + 执行期二次校验
    const agent = api.AgentManager.createAgent({
        name: '子集授权测试',
        systemPrompt: '你是测试助手，只使用被授权的工具完成任务，回答用中文。',
        tools: ['readPluginCache'],
    });
    check('C5 自定义智能体工具子集已写入', Array.isArray(agent.tools) && agent.tools.length === 1 && agent.tools[0] === 'readPluginCache');
    const loop2 = await api.runAgentLoop(ask, [], agent.id, () => {}, () => {});
    console.log(`      → 子集场景: 迭代 ${loop2.iterations} 次 | 工具 ${loop2.toolCalls.map(t => t.name + '(' + (t.result?.success ? 'ok' : 'fail') + ')').join(', ') || '(无)'}`);
    check('C6 子集授权：执行的工具均在授权集内或被拦截',
        loop2.toolCalls.every(t => t.name === 'readPluginCache' || /未授权/.test(String(t.result?.error || ''))),
        J(loop2.toolCalls.map(t => [t.name, t.result?.error])));
    check('C7 子集场景循环收尾', loop2.completed === true, J({ error: loop2.error }));

    // ================= D. 环境软检查（不影响退出码） =================
    console.log('\n---- D. 环境软检查 ----');
    const ws = await TR.execute('webSearch', { query: 'Steam 秋季促销', topN: 3 });
    soft('D1 webSearch 远程检索服务（DeepSeek /v1/tools/search）',
        ws.success ? `success，${ws.data?.returned ?? '?'} 条结果: ${J((ws.data?.results || []).map(r => r.title)).slice(0, 140)}` : `success=false: ${ws.error}`);
    const gd = await TR.execute('getGameDetail', { appid: 1245620 });
    soft('D2 getGameDetail 真实 Steam 商店（本机网络可能不可达）',
        gd.success ? `success: ${J(gd.data).slice(0, 160)}` : `success=false: ${gd.error}`);

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error('LIVE TEST ERROR:', e);
    process.exit(1);
});
