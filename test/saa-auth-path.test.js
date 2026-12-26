'use strict';
/**
 * saa-auth · 路径签名一致性测试
 * ---------------------------------------------------------------------------
 * 盯住一条铁律：**设备签名覆盖的 path+query，必须与实际发出去的那一串逐字节相同**。
 *
 * 背景（2026-10-21）：客户端库原先按「调用方传入的原始 path」签名，
 * 而浏览器 / GM_xmlhttpRequest 会把中文与空格百分号编码后才发出 ——
 * 服务端按**收到的**编码串验签（server.js: `p + u.search`），于是必然 401。
 * 插件侧因为先用 URLSearchParams 编过所以没暴露，但库本身是个坑：
 * 隔离测试库的 `/search?q=艾尔登` 用例当场复现。
 *
 * 本测试用「预置会话 + 预置设备密钥」跳过握手，直接验证三件事：
 *   ① 实际发出的路径已百分号编码；
 *   ② 用收到的路径重算签名，与 X-Device-Sig 完全一致（签名覆盖的就是它）；
 *   ③ 已编码的路径不会被二次编码（% 不能变成 %25）。
 */

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const http = require('http');
const nodeCrypto = require('crypto');
const { webcrypto } = nodeCrypto;

const LIB = path.join(__dirname, '..', 'libs', 'saa-auth.lib.js');
const LIB_SRC = fs.readFileSync(LIB, 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}

/** base64url → Buffer */
function b64uToBuf(s) {
    const b64 = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64');
}

/** 空串的 sha256（十六进制小写） */
const SHA256_EMPTY = nodeCrypto.createHash('sha256').update('').digest('hex');

/** 记录收到的请求 */
function startStub() {
    const captured = [];
    const server = http.createServer((req, res) => {
        captured.push({ url: req.url, headers: req.headers });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, captured, port: server.address().port });
        });
    });
}

/** 把库加载进沙箱（模拟油猴环境） */
function loadLib(gm, port) {
    const sandbox = {
        console,
        crypto: webcrypto,
        TextEncoder,
        TextDecoder,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        setTimeout, clearTimeout, setInterval, clearInterval,
        URL, URLSearchParams, Date, JSON, Math, Promise,
        indexedDB: undefined,          // 强制走 GM 存储降级路径（可导出私钥）
        localStorage: {
            getItem: (k) => (gm.has(k) ? gm.get(k) : null),
            setItem: (k, v) => gm.set(k, String(v)),
            removeItem: (k) => gm.delete(k),
        },
        GM_getValue: (k, d) => (gm.has(k) ? gm.get(k) : d),
        GM_setValue: (k, v) => gm.set(k, v),
        GM_xmlhttpRequest: (opts) => {
            const u = new URL(opts.url);
            const payload = opts.data == null ? null : (typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data));
            const req = http.request({
                hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method,
                headers: Object.assign({}, opts.headers || {}, payload != null ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
            }, (res) => {
                let buf = '';
                res.on('data', (c) => { buf += c; });
                res.on('end', () => opts.onload && opts.onload({ status: res.statusCode, responseText: buf }));
            });
            req.on('error', () => opts.onerror && opts.onerror());
            req.setTimeout(opts.timeout || 30000, () => { req.destroy(); opts.ontimeout && opts.ontimeout(); });
            if (payload != null) req.write(payload);
            req.end();
        },
    };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(LIB_SRC, sandbox, { filename: 'saa-auth.lib.js' });
    return sandbox.SAAAuth;
}

/** 用测试自己的私钥重算签名，验证 X-Device-Sig 覆盖的正是「收到的路径」 */
function sigCoversSentPath(req, publicKey) {
    const ts = req.headers['x-device-ts'];
    const payload = `SAA-REQ-V1\nGET\n${req.url}\n${ts}\n${SHA256_EMPTY}`;
    try {
        return nodeCrypto.verify(
            'sha256',
            Buffer.from(payload, 'utf8'),
            { key: publicKey, dsaEncoding: 'ieee-p1363' },
            b64uToBuf(req.headers['x-device-sig'])
        );
    } catch (e) {
        return false;
    }
}

async function main() {
    const keys = nodeCrypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicJwk = keys.publicKey.export({ format: 'jwk' });
    const privateJwk = keys.privateKey.export({ format: 'jwk' });

    const gm = new Map();
    // 预置一个「有效会话」→ ensureSession() 直接返回，不触发握手
    gm.set('saa_auth_state_v1', JSON.stringify({
        accessToken: 'saa_at_unit_test',
        refreshToken: 'saa_rt_unit_test',
        expiresAt: Date.now() + 24 * 3600 * 1000,
        refreshExpiresAt: Date.now() + 48 * 3600 * 1000,
        scopes: ['ai.chat', 'push'],
        subject: '76561198000000009',
        installId: 'inst-unit-test',
        deviceId: 'dev_unit_test',
    }));
    // 预置设备密钥（测试自己生成 → 之后能用公钥独立验签）
    gm.set('saa_auth_device_jwk_v1', JSON.stringify({ publicJwk, privateJwk }));

    const stub = await startStub();
    const SAA = loadLib(gm, stub.port);
    SAA.configure({ baseUrl: 'http://127.0.0.1:' + stub.port });

    try {
        // ---------- ① 原始中文路径 ----------
        await SAA.request('/search?q=艾尔登&limit=3');
        const r1 = stub.captured[stub.captured.length - 1];
        check('中文查询串：发出的路径已百分号编码',
            r1.url === '/search?q=%E8%89%BE%E5%B0%94%E7%99%BB&limit=3', r1.url);
        check('中文查询串：签名覆盖的正是收到的路径',
            sigCoversSentPath(r1, keys.publicKey),
            'X-Device-Sig 与「按收到的路径重算」不一致');
        check('中文查询串：带上了设备签名头',
            !!r1.headers['x-device-sig'] && !!r1.headers['x-device-ts'],
            JSON.stringify(r1.headers));

        // ---------- ② 已编码路径不被二次编码 ----------
        await SAA.request('/search?q=%E8%89%BE%E5%B0%94%E7%99%BB&limit=3');
        const r2 = stub.captured[stub.captured.length - 1];
        check('已编码路径：不被二次编码（% 不能变 %25）',
            r2.url === '/search?q=%E8%89%BE%E5%B0%94%E7%99%BB&limit=3' && r2.url.indexOf('%25') === -1, r2.url);
        check('已编码路径：签名同样覆盖收到的路径',
            sigCoversSentPath(r2, keys.publicKey));

        // ---------- ③ 纯 ASCII 路径原样通过 ----------
        await SAA.request('/stats');
        const r3 = stub.captured[stub.captured.length - 1];
        check('ASCII 路径：原样发出',
            r3.url === '/stats', r3.url);
        check('ASCII 路径：签名覆盖收到的路径',
            sigCoversSentPath(r3, keys.publicKey));

        // ---------- ④ 路径里的空格也要编码 ----------
        await SAA.request('/search?q=portal 2');
        const r4 = stub.captured[stub.captured.length - 1];
        check('空格：编码为 %20 后发出',
            r4.url === '/search?q=portal%202', r4.url);
        check('空格：签名覆盖收到的路径',
            sigCoversSentPath(r4, keys.publicKey));
    } finally {
        try { stub.server.close(); } catch (e) { /* ignore */ }
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
