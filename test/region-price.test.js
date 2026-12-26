/* =====================================================================
 * getMultiRegionPrices 跨区比价口径测试（v1.42.0）
 * =====================================================================
 * 对照档案 docs/cross-region-price-compare-defect-2026-10-29.md：
 *   §4-1 币种表实测（TR/AR/PK/AZ 美元结算；UA/KZ 等本币）
 *   §4-2 镜像与官方分家（镜像只认当前币种，官方接受历史本币）
 *   §4-3 零产出诚实化（全失败报 error 并点名；部分失败带 failedRegions）
 *   §4-6 ¥ 消歧（JP¥ / ¥）
 *   §4-7 零小数位 ÷100 通用（官方金额一律最小单位）
 *   §4-8 美元结算区标注说明
 * 夹具形状对齐线上真实载荷（2026-10-30 实测 Aug prices/v2 与 appdetails）。
 * 运行：node test/region-price.test.js
 * ===================================================================== */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'steam-ai-agent.user.js'), 'utf8');
const hostLibSrc = fs.readFileSync(path.join(ROOT, 'libs/sglv-plugin-host.lib.js'), 'utf8');
const newsLibSrc = fs.readFileSync(path.join(ROOT, 'libs/saa-game-news.lib.js'), 'utf8');
const searchLibSrc = fs.readFileSync(path.join(ROOT, 'libs/saa-search.lib.js'), 'utf8');
const authLibSrc = fs.readFileSync(path.join(ROOT, 'libs/saa-auth.lib.js'), 'utf8');

// ---- 比价夹具（按 URL 路由，可逐区覆写）--------------------------------
// augMode[cc]: {currency, amount, cut} = 正常返回 | 'fail' = 网络失败 | 'noentry' = 无记录
let augMode = {};
// officialMode[cc]: {currency, amountMinor, discount} | 'fail' | 'nodata' | 'free'
let officialMode = {};
// itadMode[cc]: {currency, amount, cut} | 'fail' | 'nodeal' | 'otherShopOnly' | 'staleTRY'
let itadMode = {};
// 'ok' = 正常映射（uuid-app<id>）| 'unlisted' = 未收录 | 'http403' = Key 无效
let itadLookupMode = 'ok';
let ratesFixture = { data: { USD: 1, CNY: 0.18, UAH: 0.028, INR: 0.0121, JPY: 0.0067, KRW: 0.00073 } };
const augCalls = [];
const officialCalls = [];
const itadPriceCalls = [];

function augPayload(cc, appid) {
    const m = augMode[cc];
    if (m === 'fail') return { __fail: true };
    if (m === 'noentry' || !m) return { prices: {} };
    return { prices: { [`app/${appid}`]: { current: { shop: { id: 61, name: 'Steam' }, price: { amount: m.amount, currency: m.currency }, cut: m.cut || 0 } } } };
}
function officialPayload(cc, appid) {
    const m = officialMode[cc];
    if (m === 'fail') return { __fail: true };
    if (m === 'nodata') return { [appid]: { success: false } };
    if (m === 'free') return { [appid]: { success: true, data: { is_free: true } } };
    if (!m) return { [appid]: { success: true, data: {} } };
    return { [appid]: { success: true, data: { price_overview: { currency: m.currency, final: m.amountMinor, discount_percent: m.discount || 0 } } } };
}
function itadPayload(cc) {
    const m = itadMode[cc];
    if (m === 'fail') return { __fail: true };
    if (m === 'nodeal') return [{ deals: [] }];
    if (m === 'otherShopOnly') return [{ deals: [{ shop: { id: 5, name: 'Fanatical' }, price: { amount: 9.99, currency: 'USD' }, cut: 0 }] }];
    if (m === 'staleTRY') return [{ deals: [{ shop: { id: 61, name: 'Steam' }, price: { amount: 1747.58, currency: 'TRY' }, cut: 0 }] }];
    if (!m) return [{ deals: [] }];
    return [{ deals: [{ shop: { id: 61, name: 'Steam' }, price: { amount: m.amount, currency: m.currency }, cut: m.cut || 0 }] }];
}

const store = new Map();
const sandbox = {
    console, setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
    Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error,
    Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    URL, URLSearchParams,
    crypto: require('crypto').webcrypto,
    TextEncoder, TextDecoder,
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
    GM_getResourceText() { return null; },
    GM_xmlhttpRequest(opts) {
        const url = opts.url || '';
        setTimeout(() => {
            try {
                if (url.includes('augmentedsteam.com/prices/v2')) {
                    const body = JSON.parse(opts.data || '{}');
                    augCalls.push({ cc: body.country });
                    const p = augPayload(body.country, body.apps?.[0] || 0);
                    if (p.__fail) { opts.onerror && opts.onerror(); return; }
                    opts.onload({ status: 200, responseText: JSON.stringify(p) });
                    return;
                }
                if (url.includes('augmentedsteam.com/rates/v1')) {
                    opts.onload({ status: 200, responseText: JSON.stringify(ratesFixture) });
                    return;
                }
                if (url.includes('api.isthereanydeal.com/lookup')) {
                    if (itadLookupMode === 'http403') { opts.onload({ status: 403, responseText: 'Invalid or expired api key' }); return; }
                    const appid = JSON.parse(opts.data || '[]')[0];
                    if (itadLookupMode === 'unlisted') { opts.onload({ status: 200, responseText: JSON.stringify({}) }); return; }
                    opts.onload({ status: 200, responseText: JSON.stringify({ [appid]: `uuid-${appid}` }) });
                    return;
                }
                if (url.includes('api.isthereanydeal.com/games/prices')) {
                    const cc = (url.match(/country=([A-Z]{2})/) || [])[1];
                    itadPriceCalls.push({ cc });
                    const p = itadPayload(cc);
                    if (p.__fail) { opts.onerror && opts.onerror(); return; }
                    opts.onload({ status: 200, responseText: JSON.stringify(p) });
                    return;
                }
                if (url.includes('store.steampowered.com/api/appdetails')) {
                    const cc = (url.match(/cc=([A-Za-z]{2})/) || [])[1];
                    const appid = (url.match(/appids=(\d+)/) || [])[1];
                    officialCalls.push({ cc });
                    const p = officialPayload(cc, appid);
                    if (p.__fail) { opts.onerror && opts.onerror(); return; }
                    opts.onload({ status: 200, responseText: JSON.stringify(p) });
                    return;
                }
                opts.onload({ status: 200, responseText: '{}' });
            } catch (e) { opts.onerror && opts.onerror(); }
        }, 5);
        return { abort() {} };
    },
    __SAA_TEST_ENABLE__: true,
    g_steamID: '76561198000000001',
    indexedDB: {
        async databases() { return []; },
        open() {
            const req = { onsuccess: null, onerror: null, onupgradeneeded: null };
            setTimeout(() => { req.result = { name: '', objectStoreNames: { contains: () => false }, transaction() { throw new Error('no store'); }, close() {} }; req.onsuccess && req.onsuccess(); }, 0);
            return req;
        },
    },
    localStorage: (() => {
        const m = new Map();
        return {
            get length() { return m.size; },
            key(i) { return Array.from(m.keys())[i] ?? null; },
            getItem(k) { return m.has(k) ? m.get(k) : null; },
            setItem(k, v) { m.set(k, String(v)); },
            removeItem(k) { m.delete(k); },
            clear() { m.clear(); },
        };
    })(),
};
function makeEl(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(), nodeType: 1, children: [], style: {}, dataset: {}, id: '',
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        appendChild(c) { this.children.push(c); return c; }, removeChild(c) { return c; }, remove() {},
        addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
        setAttribute() {}, getAttribute() { return null; },
        querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 52, height: 52 }; },
        focus() {}, click() {}, scrollTop: 0, scrollHeight: 0, clientWidth: 400, clientHeight: 600,
        textContent: '', value: '', disabled: false, _html: '', innerHTML: '', content: '',
    };
    return el;
}
sandbox.document = {
    readyState: 'complete', title: '', cookie: 'steamCountry=US',
    addEventListener() {}, removeEventListener() {},
    createElement: (t) => makeEl(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: t }),
    querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
    contains: () => false,
    body: makeEl('body'), documentElement: makeEl('html'), head: makeEl('head'),
};
sandbox.window = sandbox;
sandbox.open = () => ({ closed: false, close() { this.closed = true; }, focus() {} });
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
let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); }
}
function itadCacheHas(key) {
    try {
        const c = JSON.parse(store.get('sa_itad_cache_v1') || '{}');
        return Object.prototype.hasOwnProperty.call(c, key);
    } catch { return false; }
}
const row = (r, cc) => r.data.regions.find(x => x.cc === cc);

(async () => {
    await sleep(200);
    const api = sandbox.__SAA_TEST__;
    check('test api exported', !!api && !!api.ToolRegistry);
    const exec = (params) => api.ToolRegistry.execute('getMultiRegionPrices', params);

    /* ================= 降级模式（无 ITAD Key） ================= */
    augMode = {
        TR: { currency: 'TRY', amount: 1747.58 },   // 实测：镜像仍停留 Steam 已不收的旧 TRY 价
        UA: { currency: 'USD', amount: 39.99 },     // 实测：镜像把美区 USD 价泄漏给 UA
        CN: { currency: 'CNY', amount: 199 },       // 镜像本币数据正常
        US: { currency: 'USD', amount: 39.99 },
        RU: null, IN: { currency: 'INR', amount: 2899 }, BR: { currency: 'BRL', amount: 159.99 },
        VN: { currency: 'USD', amount: 39.99 }, PH: { currency: 'USD', amount: 39.99 }, // 泄漏
    };
    officialMode = {
        TR: { currency: 'USD', amountMinor: 3499 },      // 官方权威：TR 已按 USD 结算
        UA: { currency: 'UAH', amountMinor: 134900 },    // 官方权威：UA 本币 UAH（零小数）
        RU: 'nodata',                                     // 实测：RU 对部分新作无价
        VN: { currency: 'VND', amountMinor: 80000000 },
        PH: { currency: 'PHP', amountMinor: 209900 },
    };
    itadPriceCalls.length = augCalls.length = officialCalls.length = 0;
    // 显式传 TR/UA（v1.42.0 起默认区集已不含美元结算区 TR/AR——这本身是被钉住的行为）
    const r1 = await exec({ appid: '292030', regions: ['TR', 'UA', 'CN', 'US', 'RU', 'VN', 'PH', 'IN', 'BR'] });
    check('降级模式 success', r1.success === true, r1);
    check('TR 旧 TRY 价被拒，官方兜底 USD', row(r1, 'TR')?.currency === 'USD' && row(r1, 'TR')?.amount === 34.99, row(r1, 'TR'));
    check('TR 行标注美元结算区', row(r1, 'TR')?.usdSettled === true, row(r1, 'TR'));
    check('UA 泄漏 USD 被拒，官方兜底 UAH', row(r1, 'UA')?.currency === 'UAH' && row(r1, 'UA')?.amount === 1349, row(r1, 'UA'));
    check('CN 镜像本币直接放行（不打官方）', row(r1, 'CN')?.currency === 'CNY' && row(r1, 'CN')?.amount === 199 && !officialCalls.some(c => c.cc === 'CN'), { cn: row(r1, 'CN'), officialCalls });
    check('VN/PH 泄漏价被官方本币价替换', row(r1, 'VN')?.currency === 'VND' && row(r1, 'PH')?.currency === 'PHP', { vn: row(r1, 'VN'), ph: row(r1, 'PH') });
    check('RU 官方确认无价 → no_price 而非 failed', row(r1, 'RU')?.status === 'no_price', row(r1, 'RU'));
    check('零小数币种整数显示（₴1349 / ₫800000）', row(r1, 'UA')?.price === '₴1349' && row(r1, 'VN')?.price === '₫800000', { ua: row(r1, 'UA')?.price, vn: row(r1, 'VN')?.price });
    check('cheapest 按 USD 折算排最前（TR $34.99）', r1.data.cheapest?.cc === 'TR' && r1.data.regions[0].cc === 'TR', { cheapest: r1.data.cheapest, top: r1.data.regions[0] });
    check('美元结算区进 note 说明', /已改按美元结算/.test(r1.data.note || ''), r1.data.note);
    check('no_price 区进 note', /确认无在售价/.test(r1.data.note || ''), r1.data.note);
    check('无失败区时不带 failedRegions', !r1.data.failedRegions, r1.data.failedRegions);

    // 部分失败
    augMode.US = 'fail'; officialMode.US = 'fail';
    officialCalls.length = 0;
    const r2 = await exec({ appid: '292030' });
    check('部分失败仍 success 并带 failedRegions', r2.success === true && Array.isArray(r2.data.failedRegions) && r2.data.failedRegions.some(f => f.cc === 'US'), r2.data?.failedRegions);
    check('部分失败带 warning 警示文案', /比价覆盖不完整/.test(r2.data.note || ''), r2.data?.note);

    // 全部失败（网络故障不得谎报「无在售价」）
    Object.keys(augMode).forEach(k => { augMode[k] = 'fail'; });
    Object.keys(officialMode).forEach(k => { officialMode[k] = 'fail'; });
    const r3 = await exec({ appid: '292030' });
    check('全失败报 success:false 并点名', r3.success === false && /全部失败/.test(r3.error || '') && /US/.test(r3.error || ''), r3);

    // 全部确认无价（接口 200 且明确无记录）——如实说明而非猜原因
    Object.keys(augMode).forEach(k => { augMode[k] = 'noentry'; });
    Object.keys(officialMode).forEach(k => { officialMode[k] = 'nodata'; });
    const r4 = await exec({ appid: '292030' });
    check('全部确认无价 → success:true + 确认无价文案', r4.success === true && /确认无在售价记录/.test(r4.data?.note || ''), r4);

    // 缺 appid
    const r5 = await exec({});
    check('缺 appid 报错', r5.success === false, r5);

    /* ================= 本区注入（cookie steamCountry） ================= */
    sandbox.document.cookie = 'steamCountry=DE';
    const r6 = await exec({ appid: '292030' });
    check('默认区集自动带上用户本区 DE', row(r6, 'DE') !== undefined, r6.data?.regions?.map(x => x.cc));
    sandbox.document.cookie = 'steamCountry=US';
    officialMode.AR = { currency: 'USD', amountMinor: 3499 };
    const r6b = await exec({ appid: '292030', regions: ['TR', 'AR'] });
    check('显式传 regions 不注入本区', r6b.data.regions.length === 2 && row(r6b, 'TR') && row(r6b, 'AR'), r6b.data?.regions);
    check('显式请求的美元结算区带说明', row(r6b, 'AR')?.usdSettled === true && /已改按美元结算/.test(r6b.data.note || ''), r6b.data?.note);

    /* ================= ITAD 增强模式 ================= */
    store.set('sglv_itad_api_key', 'test-key');
    augMode = {}; officialMode = {};
    itadMode = {
        CN: { currency: 'CNY', amount: 199 },
        TR: 'staleTRY',                 // ITAD 镜像同样可能停留旧 TRY 价
        KR: 'otherShopOnly',            // 只有第三方店 deal——不得冒充 Steam 区价
        US: { currency: 'USD', amount: 39.99 },
        IN: { currency: 'INR', amount: 2899 },
        BR: { currency: 'BRL', amount: 159.99 },
        RU: { currency: 'RUB', amount: 3599 },
        VN: { currency: 'VND', amount: 800000 },
        PH: { currency: 'PHP', amount: 2099 },
        JP: { currency: 'JPY', amount: 6490 },
    };
    officialMode.TR = { currency: 'USD', amountMinor: 3499 };
    officialMode.KR = { currency: 'KRW', amountMinor: 5490000 };
    itadLookupMode = 'ok';
    itadPriceCalls.length = officialCalls.length = 0;
    // 显式传 TR/KR/JP（默认区集已不含 TR）
    const r7 = await exec({ appid: '292030', regions: ['CN', 'TR', 'KR', 'US', 'JP'] });
    check('ITAD 模式 source=itad', r7.data?.source === 'itad' && !r7.data?.degraded, r7.data?.sourceLabel);
    check('ITAD 本币价直接采用', row(r7, 'CN')?.amount === 199 && row(r7, 'CN')?.currency === 'CNY', row(r7, 'CN'));
    check('ITAD 旧 TRY 价被拒走官方兜底', row(r7, 'TR')?.currency === 'USD' && row(r7, 'TR')?.amount === 34.99, row(r7, 'TR'));
    check('仅第三方店 deal 不得冒充 Steam 区价', row(r7, 'KR')?.currency === 'KRW' && row(r7, 'KR')?.amount === 54900, row(r7, 'KR'));
    check('JP¥ 消歧（不与人民币 ¥ 同形）', row(r7, 'JP')?.price === 'JP¥6490' && row(r7, 'CN')?.price === '¥199.00', { jp: row(r7, 'JP')?.price, cn: row(r7, 'CN')?.price });

    // ITAD 未收录 → 诚实降级并记录原因
    itadLookupMode = 'unlisted';
    officialMode = { CN: { currency: 'CNY', amountMinor: 19900 }, US: { currency: 'USD', amountMinor: 4999 }, RU: 'nodata', IN: { currency: 'INR', amountMinor: 289900 }, BR: { currency: 'BRL', amountMinor: 15999 }, VN: { currency: 'VND', amountMinor: 80000000 }, PH: { currency: 'PHP', amountMinor: 209900 } };
    augMode = {};
    const r8 = await exec({ appid: '814380' });
    check('ITAD 未收录 → 降级且 note 记录原因', r8.data?.degraded === true && /ITAD 未收录/.test(r8.data?.note || ''), r8.data?.note);

    // ITAD Key 无效（403）→ 降级且 note 说明 ITAD 失败（不得谎称「未配置」）
    itadLookupMode = 'http403';
    const r9 = await exec({ appid: '1091500' });
    check('Key 失效 → 降级并如实记录 ITAD 失败原因', r9.data?.degraded === true && r9.data?.itadFailReason && /ITAD 查询失败/.test(r9.data?.note || '') && !/未配置 ITAD/.test(r9.data?.note || ''), r9.data?.note);
    check('Key 失效时 needsItadKey=false', r9.data?.needsItadKey === false, r9.data?.needsItadKey);
    itadLookupMode = 'ok';

    /* ================= 缓存与 refresh ================= */
    itadMode = { CN: { currency: 'CNY', amount: 199 }, US: { currency: 'USD', amount: 39.99 }, RU: { currency: 'RUB', amount: 3599 }, IN: { currency: 'INR', amount: 2899 }, BR: { currency: 'BRL', amount: 159.99 }, VN: { currency: 'VND', amount: 800000 }, PH: { currency: 'PHP', amount: 2099 } };
    officialMode = {};
    itadPriceCalls.length = 0;
    await exec({ appid: '570' });                       // 第一次：写入缓存（uuid-570 无历史缓存）
    const callsAfterFirst = itadPriceCalls.length;
    check('首次查询逐区请求 ITAD', callsAfterFirst >= 7, callsAfterFirst);
    itadPriceCalls.length = 0;
    itadMode.CN = { currency: 'CNY', amount: 188 };     // 折扣变动
    await exec({ appid: '570' });                       // 第二次：有价区应全部命中缓存
    // 注意：无价区（noPrice）按判据 §4-3 不写缓存，每次会重试——只钉「有价区不再重打」
    check('缓存期内有价区不再重复请求 ITAD', itadPriceCalls.filter(c => ['CN', 'US', 'RU', 'IN', 'BR', 'VN', 'PH'].includes(c.cc)).length === 0, itadPriceCalls);
    const r10 = await exec({ appid: '570', refresh: true }); // refresh：绕过缓存
    check('refresh=true 绕过缓存取到新价', itadPriceCalls.length >= 7 && row(r10, 'CN')?.amount === 188, { calls: itadPriceCalls.length, cn: row(r10, 'CN') });

    // 币种不符的镜像结果不入缓存：下次查询直接取到正确值
    itadMode.TR = 'staleTRY';
    officialMode.TR = { currency: 'USD', amountMinor: 3499 };
    itadPriceCalls.length = 0;
    await exec({ appid: '570', regions: ['TR'] });       // TR 旧价被拒（不入缓存）
    check('被拒旧价不入缓存', itadPriceCalls.length === 1 && !itadCacheHas('price_uuid-570_TR'), { calls: itadPriceCalls.length });
    itadMode.TR = { currency: 'USD', amount: 34.99 };    // ITAD 修复
    const r11 = await exec({ appid: '570', regions: ['TR'] }); // 不带 refresh，TR 应重新请求并取到新价
    check('ITAD 修复后下次查询取到正确价', row(r11, 'TR')?.currency === 'USD' && row(r11, 'TR')?.amount === 34.99, row(r11, 'TR'));

    // 免费游戏：官方 is_free → 免费，不再报「无在售价记录」（换新 appid 避开前面的价缓存）
    itadMode = {}; officialMode = { US: 'free', CN: 'free' };
    const r12 = await exec({ appid: '1030300', regions: ['US', 'CN'] });
    check('免费游戏显示 免费（不谎报无价）', row(r12, 'US')?.available === true && row(r12, 'US')?.price === '免费', row(r12, 'US'));

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error('测试异常：', e);
    process.exit(1);
});
