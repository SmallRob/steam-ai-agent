import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    BridgeError,
    DEFAULT_TOOL_ALLOWLIST,
    MCP_TOOLS,
    SaaMcpBridge,
    SctlRunner,
    SteamAiAgentMcpServer,
    buildRpcExpression,
    createToolPolicy,
    parseSteamUrl,
    resolveSctlBinary,
} from '../mcp-server/steam-ai-agent-mcp.mjs';

const TOKEN = 'adapter_test_token_1234567890abcdef';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADAPTER_FILE = path.resolve(__dirname, '../mcp-server/steam-ai-agent-mcp.mjs');

function decodeRequest(expression) {
    const match = expression.match(/const request = JSON\.parse\(("(?:\\.|[^"\\])*")\);/);
    if (!match) throw new Error('表达式中未找到 JSON.parse 请求');
    return JSON.parse(JSON.parse(match[1]));
}

function makeFakeRunner(options = {}) {
    const state = {
        calls: [],
        tabs: options.tabs || [
            { tabId: 101, url: 'https://github.com/example', active: true },
            { tabId: 102, url: 'https://store.steampowered.com/app/730/', active: false },
        ],
        bridges: new Map(Object.entries(options.bridges || { 102: { ready: true, version: '2.2.0' } }).map(([k, v]) => [Number(k), { ...v }])),
        nextTabId: 2000,
        autoReadyOnOpen: options.autoReadyOnOpen !== false,
        callLog: [],
    };
    const toolDefs = [
        { name: 'searchGames', description: '搜索', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, enabled: true },
        { name: 'futureWriteTool', description: '未来写工具', inputSchema: { type: 'object', properties: {} }, enabled: true },
    ];
    const runner = {
        state,
        async runJson(args) {
            state.calls.push(args);
            if (args[0] === 'status') {
                return { daemonVersion: '0.2.0', extConnected: false, browsers: [{ id: 'abc', name: 'chrome-test', online: true }] };
            }
            if (args[0] === 'tabs' && args[1] === 'list') return { tabs: state.tabs };
            if (args[0] === 'tabs' && args[1] === 'open') {
                const tabId = state.nextTabId++;
                const url = args[2];
                state.tabs.push({ tabId, url, active: false });
                state.bridges.set(tabId, { ready: false, version: '2.2.0' });
                if (state.autoReadyOnOpen) {
                    setTimeout(() => state.bridges.get(tabId).ready = true, 20);
                }
                return { tabId };
            }
            if (args[0] === 'page' && args[1] === 'eval') {
                const expr = args[2];
                const tabId = Number(args[args.indexOf('--tab') + 1]);
                const req = decodeRequest(expr);
                if (req.token !== TOKEN) return { value: { ok: false, error: { code: 'UNAUTHORIZED', message: 'MCP 令牌不匹配' } }, navigated: false };
                const bridge = state.bridges.get(tabId);
                if (!bridge || !bridge.ready) {
                    return { value: { ok: false, error: { code: 'SAA_RPC_TIMEOUT', message: '页面内 MCP RPC 响应超时' } }, navigated: false };
                }
                if (bridge.navigated) return { value: { ok: false }, navigated: true };
                if (req.method === 'health') {
                    return { value: { ok: true, result: { version: bridge.version || '2.2.0', href: (state.tabs.find((t) => t.tabId === tabId) || {}).url || '', toolCount: 19 } }, navigated: false };
                }
                if (req.method === 'tools.list') return { value: { ok: true, result: { version: '2.2.0', tools: toolDefs } }, navigated: false };
                if (req.method === 'tools.call') {
                    state.callLog.push({ tabId, name: req.params.name, arguments: req.params.arguments });
                    if (req.params.name === 'slowFail') return { value: { ok: false, error: { code: 'TOOL_TIMEOUT', message: '工具执行超时' } }, navigated: false };
                    return { value: { ok: true, result: { success: true, data: [{ appid: 730, name: 'Counter-Strike 2' }], summary: 'mock' } }, navigated: false };
                }
            }
            throw new Error(`Unhandled sctl args: ${JSON.stringify(args)}`);
        },
    };
    return runner;
}

function makeBridge(runner, extra = {}) {
    return new SaaMcpBridge({
        runner,
        token: TOKEN,
        probeTimeoutMs: 1000,
        ensureTimeoutMs: 1000,
        pollIntervalMs: 10,
        ...extra,
    });
}

test('表达式生成器不泄露拼接语法且只含 JSON 请求', () => {
    const expr = buildRpcExpression({ method: 'tools.call', args: { query: 'a"; alert(1); //' } }, 5000);
    const req = decodeRequest(expr);
    assert.equal(req.args.query, 'a"; alert(1); //');
    assert.match(expr, /SAA_MCP_RESPONSE/);
    assert.match(expr, /SAA_RPC_TIMEOUT/);
});

test('Steam URL 与工具白名单守卫', () => {
    assert.ok(parseSteamUrl('https://store.steampowered.com/app/730/', 'store'));
    assert.equal(parseSteamUrl('http://store.steampowered.com/', 'store'), null);
    assert.equal(parseSteamUrl('https://store.steampowered.com/', 'community'), null);
    assert.equal(parseSteamUrl('https://evil.example/steampowered.com', 'store'), null);
    const def = createToolPolicy({});
    assert.equal(def.allowAll, false);
    assert.ok(def.names.has('searchGames'));
    const custom = createToolPolicy({ SAA_TOOL_ALLOWLIST: 'searchGames, getGameDetail' });
    assert.deepEqual(Array.from(custom.names), ['searchGames', 'getGameDetail']);
    assert.equal(createToolPolicy({ SAA_TOOL_ALLOWLIST: '*' }).allowAll, true);
    assert.equal(DEFAULT_TOOL_ALLOWLIST.length, 19);
});

test('sctl 路径解析与 JSON 输出解析', async () => {
    assert.equal(resolveSctlBinary({ SCTL_BIN: 'D:/tools/sctl.exe' }), 'D:/tools/sctl.exe');
    const runner = new SctlRunner({ sctlBin: 'sctl', execFileImpl: async () => ({ stdout: 'prefix\n{"value":42}\n', stderr: '' }) });
    assert.deepEqual(await runner.runJson(['page', 'eval']), { value: 42 });
    const bad = new SctlRunner({ sctlBin: 'sctl', execFileImpl: async () => ({ stdout: 'not json', stderr: '' }) });
    await assert.rejects(() => bad.runJson([]), (e) => e.code === 'SCTL_INVALID_JSON');
});

test('health 在未打开 Steam 页时不误报 ready，也不会自动开标签', async () => {
    const runner = makeFakeRunner({ tabs: [{ tabId: 101, url: 'https://github.com/example' }], bridges: {} });
    const bridge = makeBridge(runner);
    const res = await bridge.health();
    assert.equal(res.ok, true);
    assert.equal(res.ready, false);
    assert.equal(res.error.code, 'SAA_TAB_NOT_FOUND');
    assert.ok(!runner.state.calls.some((a) => a[0] === 'tabs' && a[1] === 'open'));
});

test('findReadyTab 忽略非 Steam 标签并选择已有可用 Steam 页', async () => {
    const runner = makeFakeRunner();
    const bridge = makeBridge(runner);
    const res = await bridge.listTools();
    assert.equal(res.ok, true);
    assert.equal(res.tab.tabId, 102);
    // futureWriteTool 不在默认白名单内，不对外暴露
    assert.deepEqual(res.tools.map((t) => t.name), ['searchGames']);
});

test('callTool 校验白名单与 arguments 类型，并返回工具结果', async () => {
    const runner = makeFakeRunner();
    const bridge = makeBridge(runner);
    await assert.rejects(() => bridge.callTool({ name: 'futureWriteTool' }), (e) => e.code === 'TOOL_NOT_ALLOWED');
    await assert.rejects(() => bridge.callTool({ name: 'searchGames', arguments: [] }), (e) => e.code === 'INVALID_ARGS');
    const res = await bridge.callTool({ name: 'searchGames', arguments: { query: 'cs2' } });
    assert.equal(res.ok, true);
    assert.equal(res.result.data[0].appid, 730);
    assert.equal(runner.state.callLog.length, 1);
    assert.deepEqual(runner.state.callLog[0].arguments, { query: 'cs2' });
});

test('ensureTab 在没有 Steam 标签时打开 Steam 页并等待脚本就绪', async () => {
    const runner = makeFakeRunner({ tabs: [{ tabId: 101, url: 'https://github.com/' }], bridges: {} });
    const bridge = makeBridge(runner, { sleepImpl: (ms) => new Promise((r) => setTimeout(r, ms)) });
    const res = await bridge.ensureTab({ domain: 'store' });
    assert.equal(res.ok, true);
    assert.equal(res.tab.tabId, 2000);
    assert.match(res.tab.url, /^https:\/\/store\.steampowered\.com\//);
    await assert.rejects(() => bridge.ensureTab({ url: 'https://evil.example/' }), (e) => e.code === 'INVALID_ARGS');
});

test('显式 tabId 失败时不偷偷切换到其他标签', async () => {
    const runner = makeFakeRunner();
    const bridge = makeBridge(runner);
    await assert.rejects(() => bridge.callTool({ name: 'searchGames', tabId: 101 }), (e) => e.code === 'SAA_RPC_TIMEOUT' || e.code === 'SAA_NOT_READY');
    assert.equal(runner.state.callLog.length, 0);
    assert.ok(!runner.state.calls.some((a) => a[0] === 'tabs' && a[1] === 'open'));
});

test('指定 tabId 且页面跳转时返回 PAGE_NAVIGATED', async () => {
    const runner = makeFakeRunner();
    runner.state.bridges.get(102).navigated = true;
    const bridge = makeBridge(runner);
    await assert.rejects(() => bridge.callTool({ name: 'searchGames', tabId: 102 }), (e) => e.code === 'PAGE_NAVIGATED');
});

test('缺少 Token 时给出可操作错误，不发 RPC', async () => {
    const runner = makeFakeRunner();
    const bridge = makeBridge(runner, { token: '' });
    await assert.rejects(() => bridge.callTool({ name: 'searchGames' }), (e) => e.code === 'TOKEN_MISSING');
});

test('MCP Server 完整实现 initialize / ping / tools/list / tools/call 与错误映射', async () => {
    const runner = makeFakeRunner();
    const server = new SteamAiAgentMcpServer(makeBridge(runner));
    const init = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    assert.equal(init.result.serverInfo.name, 'steam-ai-agent');
    assert.deepEqual((await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })), null);
    assert.deepEqual((await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'ping' })).result, {});
    const list = await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
    assert.equal(list.result.tools.length, 4);
    assert.deepEqual(list.result.tools, MCP_TOOLS);

    const ok = await server.handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'saa_call_tool', arguments: { name: 'searchGames', arguments: { query: 'cs' } } } });
    assert.equal(ok.result.isError, false);
    assert.equal(ok.result.structuredContent.result.success, true);

    const blocked = await server.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'saa_call_tool', arguments: { name: 'futureWriteTool' } } });
    assert.equal(blocked.result.isError, true);
    assert.equal(blocked.result.structuredContent.error.code, 'TOOL_NOT_ALLOWED');

    const badParam = await server.handleMessage({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'saa_call_tool', arguments: {} } });
    assert.equal(badParam.error.code, -32602);
    const unknownTool = await server.handleMessage({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nope' } });
    assert.equal(unknownTool.error.code, -32602);
    assert.ok(BridgeError);
});

test('白名单变异自检：移除工具白名单分支后未知工具会进入页面', async () => {
    const source = fs.readFileSync(ADAPTER_FILE, 'utf8');
    const needle = 'if (!this.isToolAllowed(name)) {';
    assert.ok(source.includes(needle));
    const mutated = source.replace(needle, 'if (false) {');
    const mod = await import(`data:text/javascript;base64,${Buffer.from(mutated).toString('base64')}`);
    const baselineRunner = makeFakeRunner();
    const baselineBridge = new SaaMcpBridge({ runner: baselineRunner, token: TOKEN, probeTimeoutMs: 500 });
    await assert.rejects(() => baselineBridge.callTool({ name: 'futureWriteTool' }), (e) => e.code === 'TOOL_NOT_ALLOWED');
    assert.equal(baselineRunner.state.callLog.length, 0);

    const mutatedBridge = new mod.SaaMcpBridge({ runner: makeFakeRunner(), token: TOKEN, probeTimeoutMs: 500 });
    const escaped = await mutatedBridge.callTool({ name: 'futureWriteTool' });
    assert.equal(escaped.ok, true, '变异后非白名单工具被执行，证明白名单测试能捕获违规');
});

test('真实 stdio 子进程冒烟：stdout 只输出 JSON-RPC，无调试噪音', async () => {
    const child = spawn(process.execPath, [ADAPTER_FILE], { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = [];
    child.stdout.setEncoding('utf8');
    let buf = '';
    child.stdout.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (line.trim()) lines.push(JSON.parse(line));
        }
    });
    try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
        child.stdin.end();
        const code = await new Promise((resolve) => child.on('close', resolve));
        assert.equal(code, 0);
        assert.equal(lines.length, 2);
        assert.equal(lines[0].id, 1);
        assert.equal(lines[1].result.tools.length, 4);
    } finally {
        if (child.exitCode === null) child.kill();
    }
});
