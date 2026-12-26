const fs = require('fs');
const vm = require('vm');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../steam-ai-agent.user.js'), 'utf8');
// 游戏热点库（独立 lib，测试里先加载以模拟 @require）
const newsLibSrc = fs.readFileSync(path.join(__dirname, '../libs/saa-game-news.lib.js'), 'utf8');
// AI 搜索浮窗库（独立 lib，v1.26.0）
const searchLibSrc = fs.readFileSync(path.join(__dirname, '../libs/saa-search.lib.js'), 'utf8');
// 认证库（默认凭据客户端）—— v1.30.2 起主脚本走 @require，内联副本已删除
const authLibSrc = fs.readFileSync(path.join(__dirname, '../libs/saa-auth.lib.js'), 'utf8');
// 共享宿主（插件版本清单注册用）—— v1.23.0 契约链路测试需要
const hostLibSrc = fs.readFileSync(path.join(__dirname, '../libs/sglv-plugin-host.lib.js'), 'utf8');
// v1.27.0 技能库 CDN 副本（模拟 @resource saaSkills）
const skillsJsonSrc = fs.readFileSync(path.join(__dirname, '../script_libs/saa-skills.json'), 'utf8');

function makeEl(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(), nodeType: 1, children: [],
        style: {}, dataset: {}, id: '',
        classList: {
            _s: new Set(),
            add(...c) { c.forEach(x => this._s.add(x)); },
            remove(...c) { c.forEach(x => this._s.delete(x)); },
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
        content: '',
    };
    Object.defineProperty(el, 'innerHTML', { get() { return this._html; }, set(v) { this._html = String(v); } });
    return el;
}

const store = new Map([
    ['sa_ai_api_key', 'test-key'],
    ['sa_ai_api_url', 'https://ai-mock.test/v1/chat/completions'],
    ['sa_ai_model', 'test-model'],
]);
const aiBodies = [];
const aiQueue = [];
// 愿望单离线夹具：IWishlistService/GetItems 按 URL 路由返回合成数据
let wlMockEmpty = false;
// v1.16.0 联网工具夹具：wtMock=响应体，wtMockStatus=HTTP 状态码，wtCalls=调用记录
let wtMock = null;
let wtMockStatus = 200;
const wtCalls = [];
// v1.17.0 游戏资讯源夹具：url → XML/HTML 文本；数字表示 HTTP 状态码；'__timeout__' 表示超时
let newsMockMap = null;
const newsMockUrls = [];
// v1.23.0 插件版本契约夹具
const contractMock = {
    v: 1, updatedAt: '2026-10-20T00:00:00Z',
    families: { core: { label: '核心三件套' } },
    plugins: [
        { id: 'sglv', name: 'Steam 游戏库展示', family: 'core', minVersion: '2.22.0', required: true, detect: [{ type: 'idb', db: 'sglv_kv', store: 'kv' }] },
        { id: 'swe', name: 'Steam 愿望单侧边栏', family: 'core', minVersion: '1.4.0', required: true, detect: [{ type: 'idb', db: 'swe_wishlist_v2_db', store: 'items' }] },
        { id: 'sme', name: 'Steam 社区市场增强', family: 'market', minVersion: '1.6.0', detect: [{ type: 'localStorage', prefix: 'sme_' }] },
        { id: 'sfd', name: 'Steam 好友管理器', family: 'social', minVersion: '1.5.3', detect: [{ type: 'idb', db: 'sfd_storage', store: 'kv' }] },
        { id: 'old', name: '老版本插件', family: 'social', minVersion: '9.0.0', detect: [] },
        { id: 'ai-agent', name: 'Steam AI Agent 对话智能体', family: 'ai', minVersion: '1.23.0', detect: [] },
        // 无探测信号 + 未注册（如只用 GM 存储 / 零存储的插件）→ 只能报「无法判断」，不得误报「未装」
        { id: 'ghost', name: '无信号插件', family: 'utility', minVersion: '1.0.0', detect: [] },
    ],
};

// ---- v1.26.0 HLTB 索引夹具（appid → {year, story}）--------------------------
// ⚠️ 400 号刻意用 3.12 —— Float32 精度只有 ~7 位有效数字，会被存成 3.119999885559082，
//    导致 SCI 分档边界错档。索引必须用 Float64Array。
const HLTB_FIXTURE = {
    730: { year: 2012, story: 30.5 },
    570: { year: 2013, story: 60 },
    440: { year: 2007, story: 8.5 },
    400: { year: 2007, story: 3.12 },
};
// 分片键必须是 (appid >> 1) % 8 —— Steam appid 99.90% 是偶数
function hltbShardMock(idx) {
    const rows = Object.entries(HLTB_FIXTURE)
        .map(([k, v]) => ({ id: Number(k), year: v.year, story: v.story }))
        .filter((r) => (r.id >> 1) % 8 === idx)
        .sort((a, b) => a.id - b.id);
    return {
        v: 1, builtAt: '2026-10-19T23:53:49.072Z', shard: idx, count: rows.length,
        ids: rows.map((r) => r.id),
        years: rows.map((r) => r.year),
        story: rows.map((r) => r.story),
    };
}
function hltbManifestMock() {
    return {
        v: 1, builtAt: '2026-10-19T23:53:49.072Z', shards: 8, mode: 'appid', shardRule: 'appid>>1',
        entries: Object.keys(HLTB_FIXTURE).length,
        coverage: { matched: 35272, total: 64627, pct: 0.546 },
        files: [],
        reference: {
            source: 'hltb-unmatched', total: 35158,
            eraDist: [
                { key: 'pre04', count: 11671, pct: 33.2 },
                { key: '04-14', count: 9469, pct: 26.9 },
                { key: '15-24', count: 10770, pct: 30.6 },
                { key: '25+', count: 1348, pct: 3.8 },
            ],
        },
    };
}

// ---- v1.30.0 远程数据中枢（data-hub）夹具 -------------------------------------
const HUB_BASE = 'https://hub.example.com';
const HUB_DOWN_BASE = 'https://hub-down.example.com';
const hubMockCalls = [];
const hubAuthCalls = [];
// v1.27.0 推送记录（POST /push/agent）
const hubPushCalls = [];
// v1.27.0 技能库来源可控：'ok' = 正常返回；'fail' = data-hub 不可用（走 CDN / 内置降级）
let hubSkillsMode = 'ok';
// v1.29.0 身份层：GET /accounts（库内账号清单 + owner）—— 'none' 模拟「服务不可用」
let hubAccountsMode = 'ok';
// @resource saaSkills 的内容（置 null 即可模拟「CDN 副本也没发布」）
let skillsResourceText = null;
const HUB_FIXTURE = [
    { appid: 400, name: 'Portal', name_cn: '传送门', hltb_year: 2007, story_hours: 3.12, extra_hours: 2, price_cny: 22, type: 'game' },
    { appid: 220, name: 'Half-Life 2', name_cn: '半条命2', hltb_year: 2004, story_hours: 15, extra_hours: 10, price_cny: 38, type: 'game' },
];
function hubSearchMock(url) {
    const u = new URL(url);
    const q = u.searchParams.get('q') || '';
    const scope = u.searchParams.get('scope') || 'all';
    let items = HUB_FIXTURE.slice();
    if (q) {
        const t = q.toLowerCase();
        items = items.filter((it) => (it.name + ' ' + (it.name_cn || '')).toLowerCase().includes(t));
    }
    return { ok: true, total: items.length, items, q, scope, limit: 20, offset: 0, mode: 'fts' };
}
function hubAppMock(appid) {
    const it = HUB_FIXTURE.find((x) => x.appid === appid);
    if (!it) return { ok: false, error: 'appid 不存在' };
    return {
        ok: true,
        app: it,
        owned: { games: 1, playtimeHours: 12.5 },
        priceHistory: [{ ts: 1700000000000, price: 2200, original_price: 2200, discount_pct: 0, region: 'cn', currency: 'CNY' }],
        rarestAchievements: [{ name: 'Achievement A', global_pct: 0.4 }],
    };
}

// ---- v1.27.0 技能库 / 画像 / 报告 夹具 ------------------------------------
// ⚠️ data-hub 的 GET /skills 只返回**索引**（有小节标题、没有正文）——
//    这正是本轮要钉死的契约：正文必须再取 GET /skills/:id。
const HUB_SKILL_INDEX = [{
    id: 'hub-skill',
    title: 'data-hub 查询技能（hubq）',
    summary: '本地 Steam 数据资产库的查询与分析技能。',
    version: '1.0.0',
    chars: 10252,
    sections: [{ id: '何时用', title: '何时用', chars: 232 }],
    agentTools: ['searchLocalDb', 'readPluginCache', 'localDbProfile', 'pushInsight'],
    commands: ['search', 'profile'],
}];
const HUB_SKILL_FULL = {
    id: 'hub-skill',
    title: 'data-hub 查询技能（hubq）',
    summary: '本地 Steam 数据资产库的查询与分析技能。',
    version: '1.0.0',
    source: 'hub-skill/SKILL.md',
    chars: 10252,
    sections: [
        { id: '何时用', title: '何时用', body: '当用户问「我的库里有哪些 X」这类跨维度筛选时使用本技能。' },
        { id: '口径纪律', title: '口径纪律', body: '缺失 ≠ 0；价格类指标标 proxy；时间基准用快照时刻。' },
    ],
    agentTools: ['searchLocalDb', 'readPluginCache', 'localDbProfile', 'pushInsight'],
    commands: ['search', 'profile', 'report'],
    content: '# data-hub 查询技能（hubq）\n\n## 何时用\n当用户问「我的库里有哪些 X」时使用本技能。\n\n## 口径纪律\n缺失 ≠ 0；时间基准用快照时刻。\n',
};
let hubProfileEvidence = 'ok';
function hubProfileMock() {
    return {
        ok: true,
        engineVersion: 'profile-1.0.0',
        steamid: '76561198000000001',
        generatedAt: '2026-10-20T00:00:00.000Z',
        headline: { rarity: 'SR', title: '收藏囤积者', text: 'SR · 收藏囤积者 · 120 款 / 300 小时 · 66.7% 没打开过', tagline: '', emoji: '📦' },
        library: { games: 120, played: 40, neverPlayed: 80, totalHours: 300, durationEvidence: hubProfileEvidence, durationBackedGames: 120, durationBackedPct: 100 },
        ladder: { evidence: 'ok', totalGames: 120, totalHours: 300, neverPlayedPct: 66.7, measuredGames: 120, tiers: [{ label: '0 小时', count: 80, pct: 66.7 }] },
        countdown: { status: 'exact', reason: null, etaDate: '2027-01-01', etaDays: 120, dailyMinutes: 30 },
        value: { valuePerHourCny: 12.5, stockValueCny: 3750 },
        neglected: { count: 2, items: [] },
        ranks: { worst: [{ appid: 400, name: 'Portal', priceCny: 22, playtimeMinutes: 0, costPerHourCny: null }], best: [] },
        persona: { title: '收藏囤积者', rarity: 'SR' },
        population: { dustValueCny: null, dustStatus: 'external' },
        disclaimer: ['价格类指标为当前折后价（proxy），非实付价'],
    };
}
function hubReportMock(url) {
    const fmt = (new URL(url).searchParams.get('format') || 'html');
    const body = fmt === 'html'
        ? '<html><body><svg width="10"></svg><h1>收藏囤积者</h1></body></html>'
        : '# 收藏囤积者\n\n- 120 款 / 300 小时\n- 66.7% 没打开过\n';
    return {
        ok: true, format: fmt, steamid: '76561198000000001',
        contentType: fmt === 'html' ? 'text/html; charset=utf-8' : 'text/markdown; charset=utf-8',
        content: body,
        bytes: body.length,
        savedPath: fmt === 'html' ? 'C:/sqlite-data/reports/76561198000000001-2026-10-20-x.html' : undefined,
    };
}

// ---- v1.28.0 Steam 官方 GetOwnedGames 夹具（pushObservation 的权威数据源）-----
// ⚠️ playtime_forever / playtime_2weeks 是**原始分钟** —— 断言按分钟算，不经小时换算。
let ownedGamesMock = {
    response: {
        game_count: 3,
        games: [
            { appid: 400, name: 'Portal', playtime_forever: 120, playtime_2weeks: 30 },
            { appid: 220, name: 'Half-Life 2', playtime_forever: 3600, playtime_2weeks: 120 },
            { appid: 570, name: 'Dota 2', playtime_forever: 0, playtime_2weeks: 0 },
        ],
    },
};

// ---- fake IndexedDB（内存 Map 版 minimal 实现）------------------------------
// 供 v1.12.0 readPluginCache 单测使用：支持 open(name)（不带版本号）/
// transaction().objectStore().get()/.getAllKeys()/.contains()/close()。
// 语义要点：库不存在时 open 不报错但对象仓库为空（与真实 IDB 行为一致）。
const idbData = new Map(); // dbName → Map(storeName → Map(key → value))
const idbStores = new Map(); // dbName → Set(storeName)

function idbEnsure(dbName) {
    if (!idbData.has(dbName)) idbData.set(dbName, new Map());
    if (!idbStores.has(dbName)) idbStores.set(dbName, new Set());
    return dbName;
}
function idbSeed(dbName, storeName, key, value) {
    idbEnsure(dbName);
    if (!idbData.get(dbName).has(storeName)) idbData.get(dbName).set(storeName, new Map());
    if (!idbStores.get(dbName).has(storeName)) idbStores.get(dbName).add(storeName);
    idbData.get(dbName).get(storeName).set(key, value);
}
const sandbox = {
    console, setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
    Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error,
    Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
    URL, URLSearchParams,
    // v1.30.0 认证客户端（saa-auth）需要：WebCrypto / TextEncoder / base64
    crypto: require('crypto').webcrypto,
    TextEncoder, TextDecoder,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { userAgent: 'node-test' },
    location: { href: 'https://store.steampowered.com/', hostname: 'store.steampowered.com', pathname: '/' },
    GM_info: { script: { version: '1.10.0' } },
    GM_addStyle() {},
    GM_setValue(k, v) { store.set(k, v); },
    GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
    GM_deleteValue(k) { store.delete(k); },
    GM_getResourceText(name) { return name === 'saaSkills' ? skillsResourceText : null; },
    GM_xmlhttpRequest(opts) {
        const url = opts.url || '';
        setTimeout(() => {
            try {
                if (url.includes('ai-mock.test')) {
                    const body = JSON.parse(opts.data || '{}');
                    aiBodies.push(body);
                    const handler = aiQueue.shift();
                    if (!handler) { opts.onerror && opts.onerror(); return; }
                    handler(opts, body);
                    return;
                }
                // v1.17.0 游戏热点聚合源
                if (newsMockMap && Object.prototype.hasOwnProperty.call(newsMockMap, url)) {
                    newsMockUrls.push(url);
                    const entry = newsMockMap[url];
                    if (entry === '__timeout__') { setTimeout(() => opts.ontimeout && opts.ontimeout(), 1); return; }
                    if (typeof entry === 'number') { opts.onload({ status: entry, responseText: '' }); return; }
                    opts.onload({ status: 200, responseText: entry });
                    return;
                }
                // v1.16.0 联网检索/抓取（DeepSeek /v1/tools/*）
                // wtMock 为当前要返回的响应体；每次调用前由用例覆盖
                if (url.includes('/v1/tools/search') || url.includes('/v1/tools/fetch')) {
                    const p = url.includes('/v1/tools/fetch') ? 'fetch' : 'search';
                    const wtBody = JSON.parse(opts.data || '{}');
                    wtCalls.push({ path: p, body: wtBody, auth: (opts.headers || {}).Authorization, url });
                    if (wtMockStatus && wtMockStatus !== 200) {
                        opts.onload({ status: wtMockStatus, responseText: JSON.stringify(wtMock) });
                        return;
                    }
                    opts.onload({ status: 200, responseText: JSON.stringify(wtMock || {}) });
                    return;
                }
                if (url.includes('IWishlistService/GetWishlist')) {
                    const items = wlMockEmpty ? [] : [
                        { appid: 101, priority: 1 },
                        { appid: 102, priority: 2 },
                        { appid: 103, priority: 3 },
                        { appid: 104, priority: 4 },
                    ];
                    opts.onload({ status: 200, responseText: JSON.stringify({ response: { items } }) });
                    return;
                }
                // v1.28.0 Steam 官方 GetOwnedGames（pushObservation 的权威时长来源）
                if (url.includes('IPlayerService/GetOwnedGames')) {
                    opts.onload({ status: 200, responseText: JSON.stringify(ownedGamesMock) });
                    return;
                }
                if (url.includes('IStoreBrowseService/GetItems')) {
                    const input = JSON.parse(decodeURIComponent((url.match(/input_json=([^&]+)/) || [])[1] || '{}'));
                    const items = (input.ids || []).map(({ appid }) => ({
                        appid,
                        name: 'Game-' + appid,
                        best_purchase_option: appid === 102
                            ? { discount_pct: 50, final_price_in_cents: 5000, original_price_in_cents: 10000, formatted_final_price: '¥50.00', active_discounts: [{ discount_amount: '5000' }] }
                            : appid === 104
                                ? { final_price_in_cents: 3000, active_discounts: [{ discount_amount: '1000', discount_description: 'promo' }] }
                                : { final_price_in_cents: 8800, formatted_final_price: '¥88.00' },
                    }));
                    opts.onload({ status: 200, responseText: JSON.stringify({ response: { store_items: items } }) });
                    return;
                }
                // v1.23.0 插件版本契约
                if (url.includes('plugin-contract.json')) {
                    opts.onload({ status: 200, responseText: JSON.stringify(contractMock) });
                    return;
                }
                // v1.26.0 HLTB 索引（CDN 分片）
                if (url.includes('hltb-index-v1.manifest.json')) {
                    opts.onload({ status: 200, responseText: JSON.stringify(hltbManifestMock()) });
                    return;
                }
                const hltbShard = url.match(/hltb-index-v1\.(\d+)\.json/);
                if (hltbShard) {
                    opts.onload({ status: 200, responseText: JSON.stringify(hltbShardMock(Number(hltbShard[1]))) });
                    return;
                }
                // v1.30.0 认证端点（Steam 绑定 / 会话）—— 远程中枢专用
                if (url.startsWith(HUB_BASE) && url.includes('/auth/')) {
                    hubAuthCalls.push({ url, method: opts.method, body: opts.data || '' });
                    if (url.includes('/auth/steam/start')) {
                        opts.onload({ status: 200, responseText: JSON.stringify({
                            ok: true, ticket: 'tk_test', url: 'https://steamcommunity.com/openid/login?x=1',
                        }) });
                        return;
                    }
                    if (url.includes('/auth/steam/poll')) {
                        opts.onload({ status: 200, responseText: JSON.stringify({
                            ok: true, status: 'ready', grant: 'gr_test', steamid: '76561198000000001',
                        }) });
                        return;
                    }
                    if (url.includes('/auth/steam/exchange')) {
                        opts.onload({ status: 200, responseText: JSON.stringify({
                            ok: true, deviceId: 'dev_test', subject: '76561198000000001',
                            scopes: ['ai.chat'], accessToken: 'saa_at_mock', refreshToken: 'saa_rt_mock',
                            expiresAt: Date.now() + 3600000, refreshExpiresAt: Date.now() + 86400000,
                            userKey: 'uk_mock',
                        }) });
                        return;
                    }
                    if (url.includes('/auth/challenge')) {
                        opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, nonce: 'nc_test' }) });
                        return;
                    }
                    opts.onload({ status: 200, responseText: JSON.stringify({ ok: true }) });
                    return;
                }
                // v1.30.0 远程数据中枢（data-hub）—— HTTPS 远程地址 + 会话/设备签名
                if (url.startsWith(HUB_DOWN_BASE)) {
                    // 模拟「服务不可达」：连接直接失败
                    opts.onerror && opts.onerror();
                    return;
                }
                if (url.startsWith(HUB_BASE)) {
                    hubMockCalls.push({
                        url,
                        auth: (opts.headers || {}).Authorization,
                        sig: (opts.headers || {})['X-Device-Sig'],
                        ts: (opts.headers || {})['X-Device-Ts'],
                    });
                    if (url.includes('/health')) {
                        opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, schemaVersion: 3, ts: 1 }) });
                        return;
                    }
                    if (url.includes('/app/')) {
                        const id = Number((url.match(/\/app\/(\d+)/) || [])[1]);
                        opts.onload({ status: 200, responseText: JSON.stringify(hubAppMock(id)) });
                        return;
                    }
                    if (url.includes('/search')) {
                        opts.onload({ status: 200, responseText: JSON.stringify(hubSearchMock(url)) });
                        return;
                    }
                    // v1.27.0 技能库：/skills = 索引，/skills/:id = 全文
                    if (url.includes('/skills')) {
                        if (hubSkillsMode === 'fail') {
                            opts.onload({ status: 500, responseText: JSON.stringify({ ok: false, error: '技能库暂不可用' }) });
                            return;
                        }
                        const sid = (url.match(/\/skills\/([^?]+)/) || [])[1];
                        if (sid) {
                            opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, data: HUB_SKILL_FULL }) });
                        } else {
                            opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, data: { skills: HUB_SKILL_INDEX, count: 1 } }) });
                        }
                        return;
                    }
                    if (url.includes('/accounts')) {
                        if (hubAccountsMode === 'none') {
                            opts.onload({ status: 404, responseText: JSON.stringify({ ok: false, error: '未知路由' }) });
                            return;
                        }
                        opts.onload({ status: 200, responseText: JSON.stringify({
                            ok: true,
                            owner: 'own_testcafe',
                            primary: '76561198000000001',
                            count: 2,
                            accounts: [
                                { steamid: '76561198000000001', displayName: '测试主账号', isPrimary: 1, source: 'test', steamLevel: 30, ownedRows: 12, lastCapturedAt: 1 },
                                { steamid: '76561198000000002', displayName: '测试副账号', isPrimary: 0, source: 'test', steamLevel: 8, ownedRows: 3, lastCapturedAt: 1 },
                            ],
                        }) });
                        return;
                    }
                    if (url.includes('/profile/')) {
                        opts.onload({ status: 200, responseText: JSON.stringify(hubProfileMock()) });
                        return;
                    }
                    if (url.includes('/report/')) {
                        opts.onload({ status: 200, responseText: JSON.stringify(hubReportMock(url)) });
                        return;
                    }
                    // v1.27.0 结论回灌：POST /push/agent
                    if (opts.method === 'POST' && url.includes('/push/agent')) {
                        let body = {};
                        try { body = JSON.parse(opts.data || '{}'); } catch (e) { body = {}; }
                        hubPushCalls.push({ url, auth: (opts.headers || {}).Authorization, body });
                        // ⚠️ 回 observations —— 与真实服务端一致（agent 侧要读它才知道落库结果）
                        const obs = body.observations || null;
                        const obsScope = obs ? obs.scope : 'partial';
                        opts.onload({ status: 200, responseText: JSON.stringify({
                            ok: true,
                            runId: body.runId,
                            inserted: { insights: (body.items || []).length, metrics: Object.keys(body.metrics || {}).length, report: body.report ? 1 : 0 },
                            replaced: false,
                            source: body.source,
                            observations: obs ? {
                                apps: (obs.playtime || []).length,
                                metrics: Object.keys(obs.metrics || {}).length,
                                facts: {
                                    applied: false,
                                    reason: 'scope=partial —— 只落分析产物区（analysis_app），不写事实表',
                                    rows: 0,
                                },
                            } : null,
                        }) });
                        return;
                    }
                    opts.onload({ status: 404, responseText: JSON.stringify({ ok: false, error: '未知路由' }) });
                    return;
                }
                opts.onload({ status: 200, responseText: '{}' });
            } catch (e) {
                opts.onerror && opts.onerror();
            }
        }, 5);
        return { abort() {} };
    },
    __SAA_TEST_ENABLE__: true,
    g_steamID: '76561198000000001',

    // fake IndexedDB：库不存在时 open 成功但无 objectStore（与真实行为一致）
    indexedDB: {
        // v1.39.1 门禁配套：pcIdbOpen 先查 databases() 确认库存在再以当前版本打开。
        // 语义与真实 IDB 一致：只报告已存在的库（idbEnsure 过 / idbSeed 播种过），
        // 绝不把"从未创建"的库列出来——盲开建空壳的回归由门禁用例锁死。
        async databases() {
            return Array.from(idbData.keys()).map(n => ({ name: n, version: 1 }));
        },
        open(dbName) {
            const req = { onsuccess: null, onerror: null, onupgradeneeded: null };
            setTimeout(() => {
                try {
                    idbEnsure(dbName);
                    // 模拟 onupgradeneeded：宿主首次打开时创建 objectStore
                    // （v1.23.0 契约链路：插件在加载期就要能写 shared:plugin:* ）
                    if (req.onupgradeneeded) {
                        // ⚠️ 桶要建在 idbData（db → store → Map）里，
                        //    不是 idbStores（db → store 名集合）
                        const stSet = idbStores.get(dbName);
                        const stData = idbData.get(dbName);
                        req.onupgradeneeded({
                            target: {
                                result: {
                                    objectStoreNames: { contains: (n) => stSet.has(n) },
                                    createObjectStore: (n) => {
                                        stSet.add(n);
                                        stData.set(n, new Map());
                                        return {};
                                    },
                                },
                            },
                        });
                    }
                    const stores = idbStores.get(dbName);
                    const data = idbData.get(dbName);
                    const db = {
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
                                            const r = { onsuccess: null, onerror: null, result: Array.from(bucket.keys()) };
                                            setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                            return r;
                                        },
                                        // v1.23.0 插件版本清单：写入 + 整仓读（registerPlugin 写的 shared:plugin:* 键）
                                        // ⚠️ 真实 IDB 签名是 put(value, key) —— value 在前
                                        put(value, key) {
                                            const r = { onsuccess: null, onerror: null };
                                            bucket.set(key !== undefined ? key : (value && value.key), value);
                                            setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                            return r;
                                        },
                                        delete(key) {
                                            const r = { onsuccess: null };
                                            bucket.delete(key);
                                            setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                            return r;
                                        },
                                        getAll() {
                                            const r = { onsuccess: null, onerror: null, result: Array.from(bucket.entries()).map(([k, v]) => Object.assign({ key: k }, v)) };
                                            setTimeout(() => r.onsuccess && r.onsuccess(), 0);
                                            return r;
                                        },
                                    };
                                },
                            };
                        },
                        close() {},
                    };
                    req.result = db;
                    req.onsuccess && req.onsuccess();
                } catch (e) { req.error = e; req.onerror && req.onerror(); }
            }, 0);
            return req;
        },
    },

    // fake localStorage（可注入 QuotaExceeded 以验证降级路径）
    localStorage: (() => {
        const m = new Map();
        let quotaBytes = Infinity;
        return {
            get length() { return m.size; },
            key(i) { return Array.from(m.keys())[i] ?? null; },
            getItem(k) { return m.has(k) ? m.get(k) : null; },
            setItem(k, v) {
                if (m.size === 0 && v.length > quotaBytes) {
                    const err = new Error('QuotaExceededError'); err.name = 'QuotaExceededError'; throw err;
                }
                m.set(k, String(v));
            },
            removeItem(k) { m.delete(k); },
            clear() { m.clear(); },
            _setQuota(b) { quotaBytes = b; },
            _dump() { return Object.fromEntries(m); },
        };
    })(),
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
sandbox.window = sandbox;
// v1.30.0：Steam 登录弹窗桩（不真的开窗）
sandbox.open = () => ({ closed: false, close() { this.closed = true; }, focus() {} });
sandbox.self = sandbox;
sandbox.top = sandbox;
sandbox.globalThis = sandbox;
sandbox.unsafeWindow = sandbox;

vm.createContext(sandbox);
// 先加载各独立库（等价于 @require 顺序），再加载主脚本。
// v1.30.2 起 saa-auth 也走 @require（内联副本已删除），沙箱必须显式预加载。
vm.runInContext(hostLibSrc, sandbox, { filename: 'sglv-plugin-host.lib.js' });
vm.runInContext(newsLibSrc, sandbox, { filename: 'saa-game-news.lib.js' });
vm.runInContext(searchLibSrc, sandbox, { filename: 'saa-search.lib.js' });
vm.runInContext(authLibSrc, sandbox, { filename: 'saa-auth.lib.js' });
vm.runInContext(src, sandbox, { filename: 'steam-ai-agent.user.js' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}

function sseChunk(obj) {
    return `data: ${JSON.stringify(obj)}\n\n`;
}

(async () => {
    await sleep(200);
    const api = sandbox.__SAA_TEST__;
    check('test api exported', !!api && typeof api.runAgentLoop === 'function');
    store.set('sa_steam_id', '76561198000000001');
    const memSkip = api.memoryCapture('赛博朋克主线要多久');
    check('memory: 普通提问不记', memSkip.changed === 0, JSON.stringify(memSkip));
    const memCap = api.memoryCapture('请记住：比价时更在意每小时成本');
    check('memory: 记住一句偏好', memCap.changed === 1, JSON.stringify(memCap));
    const memPrompt = api.buildReActPrompt('这款值不值得买', [], '', 1, 2);
    check('memory: 提问时带上个人记忆', memPrompt.includes('## 已确认的个人记忆') && memPrompt.includes('比价时更在意每小时成本'));
    api.memoryCapture('忘掉全部记忆');
    const memLeft = api.memoryListActive();
    const memPrompt2 = api.buildReActPrompt('这款值不值得买', [], '', 1, 2);
    check('memory: 忘掉之后不再注入', memLeft.items.length === 0 && !memPrompt2.includes('比价时更在意每小时成本') && !memPrompt2.includes('## 已确认的个人记忆'), 'left=' + memLeft.items.length);
    check('v2.0.0: 个人记忆只在本机（不再有 hub 同步 API）',
        typeof api.memorySyncNow === 'undefined' && typeof api.memoryStartup === 'undefined'
        && typeof api.memorySyncState === 'undefined');
    check('v2.0.0: hub 配置 / 请求 API 已移除',
        typeof api.pcHubConfig === 'undefined' && typeof api.pcHubRequest === 'undefined'
        && typeof api.pcHubPost === 'undefined');

    check('11+ tools', api.ToolRegistry.getAll().length >= 11, 'n=' + api.ToolRegistry.getAll().length);
    const schema = api.ToolRegistry.toOpenAITools();
    check('openai tool schema', schema.every(t => t.type === 'function' && t.function.name && t.function.parameters));

    const multi = api.parseToolCalls(
        '先查一下<tool_calls>{"name":"searchGames","arguments":{"query":"cs"}}</tool_calls>'
        + '<tool_calls>{"name":"getGameDetail","arguments":{"appid":"730"}}</tool_calls>'
    );
    check('two xml tool tags', multi.length === 2 && multi[1].arguments.appid === '730', JSON.stringify(multi));

    const arr = api.parseToolCalls('<tool_calls>[{"name":"searchGames","arguments":{"query":"dota"}},{"name":"getPriceHistory","arguments":{"appid":"570"}}]</tool_calls>');
    check('json array tool payload', arr.length === 2 && arr[0].arguments.query === 'dota');

    const sse = [
        sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'getGameDetail', arguments: '' } }] } }] }),
        sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"appid":' } }] } }] }),
        sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"570"}' } }] } }] }),
        sseChunk({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_2', function: { name: 'getPriceHistory', arguments: '{"appid":"730"}' } }] } }] }),
        'data: [DONE]\n\n',
    ].join('');
    const parsedSse = api.parseSSEStream(sse);
    check('sse tool deltas', parsedSse.toolCalls.length === 2
        && parsedSse.toolCalls[0].arguments.appid === '570'
        && parsedSse.toolCalls[1].name === 'getPriceHistory', JSON.stringify(parsedSse.toolCalls));

    check('native wins over xml', api.mergeToolCalls(
        [{ id: 'a', function: { name: 'searchGames', arguments: '{"query":"x"}' } }],
        '<tool_calls>{"name":"getGameDetail","arguments":{"appid":"1"}}</tool_calls>'
    ).length === 1);

    check('hold tool markup', api.shouldHoldStream('<tool_calls>{"name":"a"') === true);
    check('do not hold prose', api.shouldHoldStream('这款目前折扣 33%，可以看看。') === false);
    check('reject tools error', api.isNativeToolsRejected(new Error('HTTP 400: tools is not supported')) === true);
    check('keep auth error', api.isNativeToolsRejected(new Error('HTTP 401: invalid api key')) === false);

    const storeCtx = api.readPageContext({
        href: 'https://store.steampowered.com/app/730/CounterStrike_2/?snr=1',
        pathname: '/app/730/CounterStrike_2/',
    }, { title: 'Counter-Strike 2 on Steam', querySelector: () => null });
    check('store page appid', storeCtx.kind === 'store_app' && storeCtx.appid === '730' && storeCtx.name === 'CounterStrike 2', JSON.stringify(storeCtx));
    check('page block in prompt', api.formatPageContext(storeCtx).includes('AppID：730'));

    sandbox.location.href = 'https://steamcommunity.com/id/alice/friends/';
    sandbox.location.pathname = '/id/alice/friends/';
    const friendsCtx = api.readPageContext();
    check('friends page viewer', friendsCtx.kind === 'friends' && friendsCtx.steamId === 'alice' && friendsCtx.viewerSteamId === '76561198000000001', JSON.stringify(friendsCtx));

    sandbox.location.href = 'https://store.steampowered.com/app/570/Dota_2/';
    sandbox.location.pathname = '/app/570/Dota_2/';
    const prompt = api.buildReActPrompt('这个游戏值不值得买', [], 'tools', 1, 5);
    check('prompt carries current app', prompt.includes('AppID：570') && prompt.includes('这个游戏值不值得买') && prompt.includes('最多 4 个'));

    const phases = [];
    aiQueue.push((opts) => {
        opts.onload({
            status: 200,
            responseText: JSON.stringify({
                choices: [{
                    finish_reason: 'tool_calls',
                    message: {
                        content: '',
                        tool_calls: [
                            { id: 'c1', type: 'function', function: { name: 'searchGames', arguments: '{"query":"dota"}' } },
                            { id: 'c2', type: 'function', function: { name: 'getGameDetail', arguments: '{"appid":"570"}' } },
                        ],
                    },
                }],
            }),
        });
    });
    aiQueue.push((opts) => {
        const part = sseChunk({ choices: [{ delta: { content: 'Dota 2 可以先看现价。' } }] });
        opts.onprogress && opts.onprogress({ responseText: part });
        opts.onload({ status: 200, responseText: part + 'data: [DONE]\n\n' });
    });

    const chunks = [];
    const result = await api.runAgentLoop('这个游戏值不值得买', [], 'agent_steam_general', (t) => chunks.push(t), (name, args, phase) => {
        phases.push(phase + ':' + name);
    });
    check('loop completed', result.completed === true && /Dota 2/.test(result.response), result.response);
    check('parallel tool log', result.toolCalls.length === 2
        && result.toolCalls.map(t => t.name).join(',') === 'searchGames,getGameDetail', JSON.stringify(result.toolCalls.map(t => t.name)));
    check('both tools started before done', phases[0] === 'start:searchGames' && phases[1] === 'start:getGameDetail');
    check('first turn is tool temp with tools', aiBodies[0].temperature === 0.2 && Array.isArray(aiBodies[0].tools) && aiBodies[0].tools.length >= 11, 'temp=' + aiBodies[0].temperature);
    check('answer turn is 0.7 and saw tool results', aiBodies[1].temperature === 0.7 && aiBodies[1].messages.some(m => String(m.content).includes('<tool_result>') && String(m.content).includes('dota')));
    check('final answer streamed', chunks.some(c => String(c).includes('Dota 2')));

    aiBodies.length = 0;
    aiQueue.push((opts) => {
        opts.onload({ status: 400, responseText: JSON.stringify({ error: { message: 'tools is not supported' } }) });
    });
    aiQueue.push((opts) => {
        opts.onload({
            status: 200,
            responseText: JSON.stringify({
                choices: [{ message: { content: '<tool_calls>{"name":"searchGames","arguments":{"query":"cs2"}}</tool_calls><tool_calls>{"name":"getGameDetail","arguments":{"appid":"730"}}</tool_calls>' } }],
            }),
        });
    });
    aiQueue.push((opts) => {
        opts.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: 'CS2 目前免费。' } }] }) });
    });
    const fallback = await api.runAgentLoop('看看 cs2', [], 'agent_steam_general', () => {}, () => {});
    check('fallback still answers', fallback.completed === true && /CS2/.test(fallback.response), fallback.response);
    check('fallback dropped tools then parsed xml', !!(aiBodies[0] && aiBodies[0].tools) && aiBodies[1] && !aiBodies[1].tools && fallback.toolCalls.length === 2, 'bodies=' + aiBodies.map(b => !!b.tools).join(','));

    // ===== v1.11.0 SSE 增量解析器 =====
    const sseFull = [
        sseChunk({ choices: [{ delta: { content: '你好' } }] }),
        sseChunk({ choices: [{ delta: { content: '，世界' } }] }),
        sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c9', function: { name: 'getPriceHistory', arguments: '{"app' } }] } }] }),
        sseChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'id":"570"}' } }] } }] }),
        'data: [DONE]\n\n',
    ].join('');
    const incr = api.createSseStreamParser();
    for (let i = 0; i < sseFull.length; i += 7) incr.feed(sseFull.slice(i, i + 7));
    const incrSnap = incr.snapshot();
    check('sse incremental equals batch', incrSnap.content === '你好，世界'
        && incrSnap.toolCalls.length === 1
        && incrSnap.toolCalls[0].name === 'getPriceHistory'
        && incrSnap.toolCalls[0].arguments.appid === '570'
        && incrSnap.finished === true, JSON.stringify(incrSnap));
    check('sse parser reusable/feed-after-done noop', (incr.feed('data: {"choices":[{"delta":{"content":"X"}}]}\n\n'), incr.snapshot().content === '你好，世界'));

    const tailNoNewline = api.createSseStreamParser();
    tailNoNewline.feed('data: {"choices":[{"delta":{"content":"A"}}]}\n\ndata: {"choices":[{"delta":{"content":"B"}}]}');
    check('sse tail held without blank line', tailNoNewline.snapshot().content === 'A');
    tailNoNewline.flushTail();
    check('sse flushTail consumes residue', tailNoNewline.snapshot().content === 'AB');

    const noSpace = api.parseSSEStream('data:{"choices":[{"delta":{"content":"无空格"}}]}\n\n');
    check('sse tolerates no-space data prefix', noSpace.content === '无空格');

    // ===== v1.11.0b 推理模型 reasoning_content 分流 + 空正文透明重试 =====
    const reasonOnly = api.parseSSEStream(
        'data: {"choices":[{"delta":{"role":"assistant","content":null,"reasoning_content":""}}]}\n\n'
        + 'data: {"choices":[{"delta":{"content":null,"reasoning_content":"思考中"}}]}\n\n'
        + 'data: {"choices":[{"delta":{"content":null,"reasoning_content":"…搜索游戏"}}]}\n\ndata: [DONE]\n\n'
    );
    check('sse reasoning split from content', reasonOnly.content === '' && reasonOnly.reasoning === '思考中…搜索游戏', JSON.stringify(reasonOnly));

    aiBodies.length = 0;
    let reasoningRetryFirstReq = true;
    aiQueue.push((opts) => {
        // 第一次：推理模型怪癖——整流只有 reasoning_content，正文与 tool_calls 皆空
        const part = 'data: {"choices":[{"delta":{"content":null,"reasoning_content":"thinking..."}}]}\n\n'
            + (reasoningRetryFirstReq ? 'data: [DONE]\n\n' : '');
        opts.onprogress && opts.onprogress({ responseText: part });
        opts.onload({ status: 200, responseText: part });
    });
    aiQueue.push((opts) => {
        const part = sseChunk({ choices: [{ delta: { content: '重试后正常回答。' } }] }) + 'data: [DONE]\n\n';
        opts.onprogress && opts.onprogress({ responseText: part });
        opts.onload({ status: 200, responseText: part });
    });
    let retrySawSecond = false;
    const retryResult = await api.callAiChat('触发 reasoning 重试', { onChunk: (t) => { if (String(t).includes('重试后')) retrySawSecond = true; } });
    check('reasoning-only triggers transparent retry', retryResult.content === '重试后正常回答。' && retrySawSecond, JSON.stringify(retryResult));

    // ===== v1.11.0 出站安全层 =====
    check('private: loopback', api.isPrivateHost('127.0.0.1') === true);
    check('private: 10/8', api.isPrivateHost('10.1.2.3') === true);
    check('private: 192.168/16', api.isPrivateHost('192.168.31.1') === true);
    check('private: 172.16-31', api.isPrivateHost('172.16.0.1') === true && api.isPrivateHost('172.31.255.255') === true);
    check('private: 172.32 public', api.isPrivateHost('172.32.0.1') === false);
    check('private: 169.254 link-local', api.isPrivateHost('169.254.1.1') === true);
    check('private: CGNAT 100.64-127', api.isPrivateHost('100.64.0.1') === true && api.isPrivateHost('100.128.0.1') === false);
    check('private: localhost/.local/empty', api.isPrivateHost('localhost') === true && api.isPrivateHost('nas.local') === true && api.isPrivateHost('') === true);
    check('private: public ok', api.isPrivateHost('store.steampowered.com') === false && api.isPrivateHost('api.steampowered.com') === false);
    check('safe url: ftp rejected', (() => { try { api.assertSafeRequestUrl('ftp://example.com/x'); return false; } catch { return true; } })());
    check('safe url: intranet rejected', (() => { try { api.assertSafeRequestUrl('http://192.168.1.1/admin'); return false; } catch { return true; } })());
    check('safe url: public passes', (() => { try { const u = api.assertSafeRequestUrl('https://api.isthereanydeal.com/games/prices/v3'); return u.hostname === 'api.isthereanydeal.com'; } catch { return false; } })());

    // ===== v1.11.0 工具结果截断 =====
    const smallRes = { success: true, data: [1, 2, 3] };
    check('truncate: small passthrough identity', api.truncateToolResult(smallRes) === smallRes);
    const bigArr = { success: true, data: Array.from({ length: 2000 }, (_, i) => ({ appid: i, name: 'Game-' + i + '-abcdefghij' })) };
    const t1 = api.truncateToolResult(bigArr);
    check('truncate: big array clipped', t1.truncated === true && t1.originalCount === 2000 && t1.data.length > 0 && t1.data.length < 2000
        && typeof t1.note === 'string' && t1.note.includes('2000'), `kept=${t1.data.length}`);
    check('truncate: clipped size within budget', JSON.stringify(t1).length <= api.CONFIG.TOOL_RESULT_MAX_CHARS + 300, `len=${JSON.stringify(t1).length}`);
    const bigStr = { success: true, data: 'x'.repeat(30000) };
    const t2 = api.truncateToolResult(bigStr);
    check('truncate: big string clipped', t2.truncated === true && t2.data.length <= api.CONFIG.TOOL_RESULT_MAX_CHARS - 600 + 50 && !!t2.note, `len=${t2.data.length}`);
    const t3 = await api.ToolRegistry.execute('getGameDetail', { appid: '570' });
    check('execute wraps truncate (no crash on steam mock)', t3 && typeof t3 === 'object', JSON.stringify(t3).slice(0, 80));

    // ===== v1.11.0 会话存储治理 =====
    const cm = api.ConversationManager;
    cm._conversations = {};
    const convIds = [];
    for (let i = 0; i < 40; i++) {
        const id = 'conv_t' + i;
        convIds.push(id);
        cm._conversations[id] = {
            id, title: 't' + i,
            messages: Array.from({ length: 300 }, (_, j) => ({ id: 'm' + j, role: 'user', content: 'c' + j, timestamp: j })),
            createdAt: '2026-01-01', updatedAt: new Date(Date.now() - i * 60000).toISOString(),
        };
    }
    cm._currentConvId = convIds[39]; // 最旧但为当前会话 → 在 30 上限之外额外保留
    cm.prune();
    check('prune: conversation cap (30 + current)', Object.keys(cm._conversations).length === api.CONFIG.MAX_CONVERSATIONS + 1, 'n=' + Object.keys(cm._conversations).length);
    check('prune: current conversation kept', !!cm._conversations[convIds[39]]);
    check('prune: oldest non-current dropped', !cm._conversations[convIds[38]] && !!cm._conversations[convIds[0]]);
    check('prune: message tail kept', cm._conversations[convIds[20]].messages.length === api.CONFIG.MAX_MESSAGES_PER_CONV,
        'n=' + cm._conversations[convIds[20]].messages.length);
    cm._conversations = {};
    cm._currentConvId = null;

    // ===== v1.11.0 智能体工具子集 =====
    const subAgent = api.AgentManager.createAgent({ name: '子集测试', systemPrompt: '只做搜索', tools: ['searchGames'] });
    check('agent tools normalized', Array.isArray(subAgent.tools) && subAgent.tools.length === 1);
    aiBodies.length = 0;
    aiQueue.push((opts) => {
        // 模型幻觉调用未授权工具 getGameDetail
        opts.onload({
            status: 200,
            responseText: JSON.stringify({
                choices: [{ message: { content: '', tool_calls: [{ id: 'cx', type: 'function', function: { name: 'getGameDetail', arguments: '{"appid":"570"}' } }] } }],
            }),
        });
    });
    aiQueue.push((opts) => {
        opts.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: '只允许搜索。' } }] }) });
    });
    const subResult = await api.runAgentLoop('查个游戏', [], subAgent.id, () => {}, () => {});
    check('subset: only authorized tool advertised', aiBodies[0].tools && aiBodies[0].tools.length === 1 && aiBodies[0].tools[0].function.name === 'searchGames',
        JSON.stringify((aiBodies[0].tools || []).map(t => t.function.name)));
    check('subset: prompt omits unauthorized tool desc', !aiBodies[0].messages.some(m => String(m.content).includes('getGameDetail')));
    check('subset: unauthorized call rejected', subResult.toolCalls.length === 1 && String(subResult.toolCalls[0].result?.error || '').includes('未授权'),
        JSON.stringify(subResult.toolCalls));
    check('subset: loop still completes', subResult.completed === true && /只允许搜索/.test(subResult.response), subResult.response);
    // 改回全部工具：null 覆盖旧子集
    api.AgentManager.updateAgent(subAgent.id, { tools: null });
    check('agent tools reset to all', api.AgentManager.getAgent(subAgent.id).tools === null);
    api.AgentManager.deleteAgent(subAgent.id);

    // ===== v1.11.0 孤儿工具标记防御 =====
    const orphanPrompt = api.buildReActPrompt('当前问题', [
        { role: 'user', content: '之前的问题' },
        { role: 'assistant', content: '<tool_calls>{"name":"searchGames","arguments":{"query":"x"}}</tool_calls>' },
    ], 'tools', 1, 5);
    check('orphan tool markup stripped from history prompt', !/<tool_calls/i.test(orphanPrompt.split('用户消息')[0]), orphanPrompt.slice(0, 200));

    // ===== v1.11.0b 最后一轮强制收尾（禁工具 + 基于已有数据回答） =====
    store.set('sa_settings', JSON.stringify({ maxIterations: 2 }));
    aiBodies.length = 0;
    aiQueue.push((opts) => {
        opts.onload({
            status: 200,
            responseText: JSON.stringify({
                choices: [{ message: { content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'getGameDetail', arguments: '{"appid":"3489700"}' } }] } }],
            }),
        });
    });
    aiQueue.push((opts, body) => {
        // 第二轮（最后一轮）必须：无 tools 字段、prompt 含最后一轮禁令
        opts._lastBody = body;
        opts.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: '基于已抓取的数据直接收尾作答。' } }] }) });
    });
    const lastRoundChunks = [];
    const lastRoundResult = await api.runAgentLoop('多轮任务强制收尾', [], 'agent_steam_general', (t) => lastRoundChunks.push(t), () => {});
    const lastBody = aiBodies[1] || {};
    check('last round drops native tools', Array.isArray(lastBody.tools) === false, 'tools=' + JSON.stringify(lastBody.tools));
    check('last round prompt forbids tools', String(lastBody.messages?.[1]?.content || '').includes('最后一轮迭代'));
    check('last round answers from gathered data', lastRoundResult.completed === true && /收尾作答/.test(lastRoundResult.response) && lastRoundResult.iterations === 2,
        JSON.stringify({ resp: lastRoundResult.response, iters: lastRoundResult.iterations }));
    check('last round keeps tool log', lastRoundResult.toolCalls.length === 1 && lastRoundResult.toolCalls[0].name === 'getGameDetail');
    store.delete('sa_settings');

    // ===== v1.11.0c 愿望单折扣工具（IWishlistService + GetItems 重写） =====
    const wl1 = await api.ToolRegistry.execute('getWishlistDeals', {});
    check('wishlist: discounted filter & count', wl1.success === true && wl1.data.totalInWishlist === 4 && wl1.data.discountedCount === 2,
        JSON.stringify(wl1).slice(0, 200));
    const wlGames = wl1.data.games;
    check('wishlist: sorted by discount, promo-no-pct kept', wlGames.length === 2 && wlGames[0].appid === 102 && wlGames[0].discount === 50
        && wlGames[1].appid === 104 && wlGames[1].promoWithoutPct === true && wlGames[1].discount === 0,
        JSON.stringify(wlGames));
    check('wishlist: prices formatted', wlGames[0].finalPrice === '¥50.00' && wlGames[0].originalPrice === '¥100.00' && wlGames[1].finalPrice === '¥30.00',
        JSON.stringify(wlGames.map(g => [g.finalPrice, g.originalPrice])));
    const wl2 = await api.ToolRegistry.execute('getWishlistDeals', { onlyDiscounted: false, limit: 3 });
    check('wishlist: full-list mode respects limit', wl2.success === true && wl2.data.games.length === 3 && wl2.data.games[0].appid === 101,
        JSON.stringify(wl2.data.games.map(g => g.appid)));
    wlMockEmpty = true;
    const wl3 = await api.ToolRegistry.execute('getWishlistDeals', {});
    check('wishlist: empty/private surfaced honestly', wl3.success === true && wl3.data.totalInWishlist === 0 && /私密/.test(wl3.data.note || ''),
        JSON.stringify(wl3).slice(0, 160));
    wlMockEmpty = false;

    // ===== v1.12.0 readPluginCache 插件缓存桥接 =====
    const rpc = api.ToolRegistry.execute.bind(api.ToolRegistry);

    // (1) 注册表结构：9 个插件，域标注正确
    const REG = api.PLUGIN_CACHE_REGISTRY;
    check('pc: registry has 9 plugins', Object.keys(REG).length === 9, Object.keys(REG).join(','));
    check('pc: store-domain plugins', ['sglv', 'fa', 'slc', 'bridge'].every(p => REG[p].domain === 'store'));
    check('pc: community-domain plugins', ['sfd', 'sme', 'sbc', 'sac', 'saf'].every(p => REG[p].domain === 'community'));
    check('pc: sac/saf use their own IDBs (one db per plugin)',
        REG.sac.idb.name === 'steam_social_db' && REG.saf.idb.name === 'sf_activity_db'
        && REG.sac.idb.store === 'kv' && REG.saf.idb.store === 'kv');
    check('pc: mb-level key marked prefix', !!REG.sfd.keys.sfd_og_.prefix);

    // (2) 域拒绝：store 页面读 community 插件 → needDomain，不静默空
    const domReject = await rpc('readPluginCache', { plugin: 'sfd', mode: 'list' });
    check('pc: cross-domain rejected with needDomain',
        domReject.success === false && domReject.needDomain === 'community' && /steamcommunity\.com/.test(domReject.error),
        JSON.stringify(domReject).slice(0, 200));
    const domReject2 = await rpc('readPluginCache', { plugin: 'sfd', mode: 'list' });
    check('pc: same-domain community plugin needs community page',
        domReject2.success === false && domReject2.currentDomain === 'store');

    // (3) 未知插件 / 未知键：明确报错不给垃圾
    const badPlugin = await rpc('readPluginCache', { plugin: 'nope', mode: 'list' });
    check('pc: unknown plugin rejected', badPlugin.success === false && /可选/.test(badPlugin.error));
    const badKey = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'not_exist' });
    check('pc: unknown key rejected with available list', badKey.success === false && /sglv_cached_games/.test(badKey.error));

    // (4) 无插件环境：list 优雅降级，不抛裸错误
    const emptyList = await rpc('readPluginCache', { plugin: 'sglv', mode: 'list' });
    check('pc: list works on bare environment', emptyList.success === true && emptyList.data.declaredKeys.length === 3
        && emptyList.data.presentKeyCount === 0, JSON.stringify(emptyList.data).slice(0, 200));

    // (4b) v1.39.1 门禁回归：探测不存在的库后，绝不能建出零 store 空壳
    //（sglv_kv / sffa_kv 事故根因：旧版 pcIdbOpen 盲开 open(name) 会替宿主建空库）
    const dbsAfterBare = await sandbox.indexedDB.databases();
    check('pc: bare probe created NO shell db',
        !dbsAfterBare.some(d => d.name === 'sglv_kv'),
        JSON.stringify(dbsAfterBare.map(d => d.name)));

    // (5) 注入 SGLV IDB 数据 → list 报 present、query 走 gamesDigest 且按时长降序
    idbSeed('sglv_kv', 'kv', 'sglv_cached_games', [
        { appid: 730, name: 'Counter-Strike 2', playtime_forever: 12000, rtime_last_played: 1700000000 },
        { appid: 570, name: 'Dota 2', playtime_forever: 6000, rtime_last_played: 1600000000 },
        { appid: 440, name: 'Team Fortress 2', playtime_forever: 300, rtime_last_played: 1500000000 },
    ]);
    idbSeed('sglv_kv', 'kv', 'sglv_family_info', { family_groupid: 'FG-1', member: [{ steamid: '1' }] });

    const sglvList = await rpc('readPluginCache', { plugin: 'sglv', mode: 'list' });
    check('pc: list detects seeded keys',
        sglvList.success === true && sglvList.data.presentKeyCount === 2
        && sglvList.data.declaredKeys.find(k => k.key === 'sglv_cached_games').present === true,
        JSON.stringify(sglvList.data.declaredKeys.map(k => [k.key, k.present])));

    const sglvQuery = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games' });
    check('pc: games digest sorts by playtime & sums hours',
        sglvQuery.success === true && sglvQuery.data.kind === 'ownedGames'
        && sglvQuery.data.totalGames === 3 && sglvQuery.data.topGames[0].appid === 730
        && sglvQuery.data.topGames[0].playtimeHours === 200 && sglvQuery.data.topGames[1].playtimeHours === 100
        && sglvQuery.data.totalPlaytimeHours === 305,
        JSON.stringify(sglvQuery.data).slice(0, 260));

    const sglvTop1 = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games', topN: 1 });
    check('pc: topN respected', sglvTop1.data.topGames.length === 1 && sglvTop1.data.topGames[0].appid === 730);

    const sglvInspect = await rpc('readPluginCache', { plugin: 'sglv', mode: 'inspect', key: 'sglv_cached_games' });
    check('pc: inspect returns shape not data',
        sglvInspect.success === true && sglvInspect.data.structure.type === 'array'
        && sglvInspect.data.structure.count === 3 && sglvInspect.data.structure.sampleItemKeys.includes('playtime_forever'),
        JSON.stringify(sglvInspect.data).slice(0, 200));

    // (6) MB 级键禁止整读：sfd_og_<sid> 只出摘要，且结果远小于 12KB 上限
    const bigGames = Array.from({ length: 4000 }, (_, i) => ({
        appid: 1000 + i, name: `Game ${i}`.padEnd(40, 'X'), playtime_forever: 4000 - i, img_icon_url: 'x'.repeat(30),
    }));
    idbSeed('sfd_storage', 'kv', 'sfd_og_76561198142011559', {
        sid: '76561198142011559', games: bigGames, game_count: 4000, totalMinutes: 8000000,
        private: false, ts: Date.now() - 30 * 60000,
    });
    // 先在 community 域读：直接改 sandbox.location 模拟
    const savedHost = sandbox.location.hostname;
    sandbox.location.hostname = 'steamcommunity.com';
    const mbList = await rpc('readPluginCache', { plugin: 'sfd', mode: 'list' });
    check('pc: community list works', mbList.success === true && mbList.data.domain === 'community');

    const prefixOnly = await rpc('readPluginCache', { plugin: 'sfd', mode: 'query', key: 'sfd_og_' });
    check('pc: prefix-only query lists matched instances',
        prefixOnly.success === true && prefixOnly.data.matchedKeys.includes('sfd_og_76561198142011559'),
        JSON.stringify(prefixOnly).slice(0, 300));

    // 精确键不能被更短前缀抢走：sme_inv_prices_v1 不是某个好友的库存
    sandbox.localStorage.setItem('sme_inv_prices_v1', JSON.stringify({ prices: { 730: 12.5 }, ts: Date.now() }));
    sandbox.localStorage.setItem('sme_inv_76561198000000001', JSON.stringify({ 730: { data: [{ name: 'AK' }], ts: 1 } }));
    const priceKey = await rpc('readPluginCache', { plugin: 'sme', mode: 'query', key: 'sme_inv_prices_v1' });
    check('pc: exact key wins over shorter prefix',
        priceKey.success === true && priceKey.data.kind === 'object' && (priceKey.data.keysSample || []).includes('prices'),
        JSON.stringify(priceKey.data || priceKey.error).slice(0, 240));
    const invPrefix = await rpc('readPluginCache', { plugin: 'sme', mode: 'query', key: 'sme_inv_' });
    check('pc: prefix list skips declared exact keys',
        invPrefix.success === true && Array.isArray(invPrefix.data.matchedKeys)
        && invPrefix.data.matchedKeys.includes('sme_inv_76561198000000001')
        && !invPrefix.data.matchedKeys.includes('sme_inv_prices_v1'),
        JSON.stringify(invPrefix.data || invPrefix.error).slice(0, 300));
    sandbox.localStorage.removeItem('sme_inv_prices_v1');
    sandbox.localStorage.removeItem('sme_inv_76561198000000001');

    const mbQuery = await rpc('readPluginCache', { plugin: 'sfd', mode: 'query', key: 'sfd_og_76561198142011559', topN: 5 });
    const mbJson = JSON.stringify(mbQuery);
    check('pc: MB-level key not fully read (digest only)',
        mbQuery.success === true && mbQuery.data.kind === 'ownedGamesFull'
        && mbQuery.data.gameCount === 4000 && mbQuery.data.topGames.length === 5
        && !mbJson.includes('Game 200 '), 'len=' + mbJson.length);
    check('pc: MB-level digest under 12KB limit', mbJson.length <= api.CONFIG.TOOL_RESULT_MAX_CHARS,
        'len=' + mbJson.length + ' max=' + api.CONFIG.TOOL_RESULT_MAX_CHARS);
    check('pc: MB-level carries cacheAgeMinutes', typeof mbQuery.data.cacheAgeMinutes === 'number' && mbQuery.data.cacheAgeMinutes >= 29);

    // 强制 5000 条 topN 也不许爆（上限 50）
    const mbBig = await rpc('readPluginCache', { plugin: 'sfd', mode: 'query', key: 'sfd_og_76561198142011559', topN: 5000 });
    check('pc: MB-level topN clamped to 50',
        mbBig.data.topGames.length === 50 && JSON.stringify(mbBig).length <= api.CONFIG.TOOL_RESULT_MAX_CHARS,
        'len=' + JSON.stringify(mbBig).length);

    // (7) shape 漂移降级：往期望 key 里塞结构完全不同的值（先回 store 域）
    // genericDigest 对普通对象是"通用兜底"，能安全给出键列表，故不算漂移；
    // 真正的漂移信号来自专用 digest（下面 friends/ownedGames 的 drifted:true）。
    sandbox.location.hostname = savedHost;
    idbSeed('sglv_kv', 'kv', 'sglv_pt_daily_history', { totally: 'unexpected', nested: { a: 1 } });
    const genericObj = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_pt_daily_history' });
    check('pc: generic digest handles unexpected object without throwing',
        genericObj.success === true && genericObj.data.kind === 'object' && genericObj.data.keyCount === 2,
        JSON.stringify(genericObj).slice(0, 200));

    // gamesDigest 期望数组，塞字符串 → drifted:true + 降级结构信息
    idbSeed('sglv_kv', 'kv', 'sglv_cached_games', 'not-a-games-array');
    const driftedArr = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games' });
    check('pc: games digest drift degrades to structure info',
        driftedArr.success === true && driftedArr.data.drifted === true && /降级/.test(driftedArr.summary || ''),
        JSON.stringify(driftedArr).slice(0, 220));

    sandbox.location.hostname = 'steamcommunity.com';
    idbSeed('sfd_storage', 'kv', 'sfd_cached_friends_data', { notAnArray: true });
    const drift2 = await rpc('readPluginCache', { plugin: 'sfd', mode: 'query', key: 'sfd_cached_friends_data' });
    check('pc: friends drift flag set', drift2.success === true && drift2.data.drifted === true);

    // (8) 缺失键：明确提示，不静默
    sandbox.location.hostname = savedHost;
    const missing = await rpc('readPluginCache', { plugin: 'slc', mode: 'query', key: 'slc_license_cache' });
    check('pc: missing key reported honestly',
        missing.success === false && /无数据/.test(missing.error) && missing.missingKey === 'slc_license_cache',
        JSON.stringify(missing).slice(0, 160));

    // (9) SLC 许可指纹 digest（localStorage 通道）
    sandbox.localStorage.setItem('slc_license_cache', JSON.stringify([
        '2023-05-01||CS2||购买',
        '2022-01-11||Dota 2||赠品',
        '2021-08-03||TF2||免费领取',
    ]));
    sandbox.localStorage.setItem('slc_license_total', '3');
    const slcQuery = await rpc('readPluginCache', { plugin: 'slc', mode: 'query', key: 'slc_license_cache' });
    check('pc: license digest parses fingerprints & groups by type',
        slcQuery.success === true && slcQuery.data.kind === 'licenseFingerprints' && slcQuery.data.total === 3
        && slcQuery.data.byType['购买'] === 1 && slcQuery.data.byType['赠品'] === 1 && slcQuery.data.byType['免费领取'] === 1
        && slcQuery.data.licenses[0].name === 'CS2',
        JSON.stringify(slcQuery.data.byType));
    const slcTotal = await rpc('readPluginCache', { plugin: 'slc', mode: 'query', key: 'slc_license_total' });
    check('pc: scalar digest', slcTotal.success === true && slcTotal.data.value === 3);

    // (10) 阶段 2 桥：SGLV 汇率+中文名
    sandbox.location.hostname = savedHost; // 回 store 域
    sandbox.localStorage.setItem('__saa_bridge_sglv__', JSON.stringify({
        v: 1, updatedAt: Date.now() - 60 * 60000,
        rates: { ts: Date.now() - 3600000, map: { USD: 7.1, EUR: 7.8, CNY: 1 } },
        names: { 730: '反恐精英 2', 570: 'DOTA 2', 440: '军团要塞 2' },
        namesSkipped: null,
    }));
    const bridgeQuery = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_sglv__' });
    check('pc: sglv bridge returns rates + names',
        bridgeQuery.success === true && bridgeQuery.data.kind === 'sglvBridge'
        && bridgeQuery.data.rates.map.USD === 7.1 && bridgeQuery.data.names.total === 3
        && bridgeQuery.data.names.entries.some(e => e.appid === '730' && e.name === '反恐精英 2'),
        JSON.stringify({ rates: bridgeQuery.data.rates, names: bridgeQuery.data.names }).slice(0, 300));

    const namesFiltered = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_sglv__', fields: '730', topN: 20 });
    check('pc: bridge names supports appid filter',
        namesFiltered.data.names.entries.length === 1 && namesFiltered.data.names.entries[0].appid === '730',
        JSON.stringify(namesFiltered.data.names));

    // 体积超限降级：names=null + namesSkipped=quota
    sandbox.localStorage.setItem('__saa_bridge_sglv__', JSON.stringify({
        v: 1, updatedAt: Date.now(), rates: null, names: null, namesSkipped: 'quota',
    }));
    const bridgeQuota = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_sglv__' });
    check('pc: bridge quota-skip surfaced with hint',
        bridgeQuota.success === true && bridgeQuota.data.namesSkipped === 'quota' && /getGameDetail/.test(bridgeQuota.data.namesNote || ''),
        JSON.stringify(bridgeQuota.data));

    // (11) 阶段 2 桥：FA 家庭愿望单
    sandbox.localStorage.setItem('__saa_bridge_fa__', JSON.stringify({
        v: 1, updatedAt: Date.now() - 30 * 60000, gid: 'FG-777',
        wishlist: {
            GameList: [730, 570, 440],
            GameInfo: {
                730: { appid: 730, name: 'CS2', wishers: ['u1', 'u2'], finalPrice: 0, originalPrice: 0, discountPct: 0, onSale: false },
                570: { appid: 570, name: 'Dota 2', wishers: ['u3'], finalPrice: 4800, originalPrice: 9600, discountPct: 50, onSale: true },
            },
        },
    }));
    const faBridge = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_fa__' });
    check('pc: fa bridge wishlist digest',
        faBridge.success === true && faBridge.data.kind === 'faBridge' && faBridge.data.familyGroupId === 'FG-777'
        && faBridge.data.wishlist.totalGames === 3 && faBridge.data.wishlist.games.length === 3
        && faBridge.data.wishlist.games[1].wishers.length === 1 && faBridge.data.wishlist.games[1].discountPct === 50,
        JSON.stringify(faBridge.data).slice(0, 240));

    // 桥存在但无数据：与"桥不存在"可区分
    sandbox.localStorage.setItem('__saa_bridge_fa__', JSON.stringify({ v: 1, updatedAt: Date.now(), gid: null, wishlist: null }));
    const faEmpty = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_fa__' });
    check('pc: bridge-with-null-wishlist distinguishable',
        faEmpty.success === true && faEmpty.data.wishlistPresent === false && /暂无数据/.test(faEmpty.data.note || ''),
        JSON.stringify(faEmpty.data));

    sandbox.localStorage.setItem('__saa_bridge_spc__', JSON.stringify({
        v: 1, updatedAt: Date.now() - 15 * 60000,
        upcomingCount: 2, recentCount: 1,
        upcoming: [
            { appId: 730, name: 'CS2', wishlist: true, owned: false, releaseLabel: '10月26日', releaseTs: Date.now() + 86400000 },
            { appId: 570, name: 'Dota 2', wishlist: false, owned: true, releaseLabel: '11月2日', releaseTs: Date.now() + 8 * 86400000 },
        ],
        recent: [
            { appId: 440, name: 'TF2', wishlist: false, owned: true, bucket: 'week', currency: 'INR', price: 0, discountPct: 0 },
        ],
    }));
    const spcBridge = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_spc__', fields: 'upcoming', topN: 20 });
    check('pc: calendar bridge returns upcoming releases',
        spcBridge.success === true && spcBridge.data.kind === 'spcBridge'
        && spcBridge.data.upcomingCount === 2 && spcBridge.data.upcoming.length === 2
        && spcBridge.data.upcoming[0].name === 'CS2' && spcBridge.data.recent == null,
        JSON.stringify(spcBridge.data).slice(0, 280));

    sandbox.localStorage.setItem('__saa_bridge_spc__', JSON.stringify({
        v: 1, updatedAt: Date.now(),
        upcomingCount: 1, recentCount: 1,
        upcoming: [{ appId: 730, name: 'CS2', wishlist: true, owned: false }],
        recent: [{ appId: 3582120, name: '科恩 1939', wishlist: true, owned: false, bucket: 'month', currency: 'INR', price: 635 }],
        budget: {
            home: 'CNY', count: 1, direct: false, converted: true,
            total: 44.71, totalText: '≈ ¥44.71', missing: 0,
            note: '印度卢比已换算成人民币',
            games: [{ appId: 3582120, name: '科恩 1939', currency: 'INR', price: 635, homeAmount: 44.71 }],
        },
    }));
    const spcBudget = await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_spc__', fields: 'budget', topN: 20 });
    check('pc: calendar bridge returns wishlist budget in home currency',
        spcBudget.success === true && spcBudget.data.budget
        && spcBudget.data.budget.totalText === '≈ ¥44.71'
        && spcBudget.data.budget.converted === true
        && spcBudget.data.budget.games.length === 1
        && spcBudget.data.budget.games[0].homeAmount === 44.71
        && spcBudget.data.upcoming == null,
        JSON.stringify(spcBudget.data).slice(0, 360));

    // (12) 隐私与只读：执行后不得写任何非本脚本存储
    const beforeDump = JSON.stringify(sandbox.localStorage._dump());
    const beforeIdb = JSON.stringify(Array.from(idbData.entries()).map(([k, v]) => [k, Array.from(v.keys())]));
    await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games' });
    await rpc('readPluginCache', { plugin: 'bridge', mode: 'query', key: '__saa_bridge_sglv__' });
    await rpc('readPluginCache', { plugin: 'sfd', mode: 'list' });
    check('pc: read-only guarantee (localStorage unchanged)',
        JSON.stringify(sandbox.localStorage._dump()) === beforeDump);
    check('pc: read-only guarantee (IDB store list unchanged)',
        JSON.stringify(Array.from(idbData.entries()).map(([k, v]) => [k, Array.from(v.keys())])) === beforeIdb);

    // (13) 提示词已注入第 16 条规则
    const cacheRulePrompt = api.buildReActPrompt('我CS2玩了多少小时', [], 'tools', 1, 5);
    check('pc: ReAct rule 16 injected', /readPluginCache/.test(cacheRulePrompt) && /cacheAgeMinutes/.test(cacheRulePrompt));

    // ===== v1.16.0 联网检索/抓取工具（webSearch / webFetch）=====
    // 默认夹具里 sa_ai_api_url 指向 ai-mock.test（非 DeepSeek），需显式配置专用 Key
    check('wt: tools registered', !!api.ToolRegistry.get('webSearch') && !!api.ToolRegistry.get('webFetch'));
    check('wt: default base is DeepSeek', api.CONFIG.DS_TOOLS_DEFAULT_BASE === 'https://api.deepseek.com/v1/tools');

    // (A) 未配置 Key → 返回可行动的引导
    const noKey = await api.ToolRegistry.execute('webSearch', { query: 'steam' });
    check('wt: missing key returns actionable guidance',
        noKey.success === false && noKey.needsApiKey === true && /接口服务/.test(noKey.error),
        JSON.stringify(noKey).slice(0, 180));

    // (B) 配置专用 Key 后正常检索 + 裁剪
    store.set('sa_ds_tools_key', 'ds-test-key');
    wtMock = {
        results: [
            { title: 'CS2 更新公告', site_name: 'Steam', url: 'https://counter-strike.net/a', date: '2026-10-01', authority: 3, rerank_score: 2.8, summary: 'S'.repeat(3000), content: '' },
            { title: '新闻二', site_name: 'News', url: 'https://n.com/b', date: '2026-09-30', authority: 2, summary: '短摘要' },
            { title: '新闻三', site_name: 'Blog', url: 'https://b.com/c', summary: '第三条' },
        ],
    };
    wtCalls.length = 0;
    const ws = await api.ToolRegistry.execute('webSearch', { query: 'CS2 update' });
    check('wt: search returns structured results with url/title',
        ws.success === true && ws.data.returned === 3 && ws.data.totalAvailable === 3
        && ws.data.results[0].title === 'CS2 更新公告' && ws.data.results[0].url === 'https://counter-strike.net/a'
        && ws.data.results[0].rank === 1,
        JSON.stringify(ws.data).slice(0, 200));
    check('wt: long summary clipped to 900 chars + flagged',
        ws.data.results[0].summary.length === api.CONFIG.SEARCH_SUMMARY_MAX_CHARS && ws.data.summaryTruncated === true,
        'len=' + ws.data.results[0].summary.length);
    check('wt: empty content field dropped from output',
        ws.data.results[0].content === undefined);
    const wsJson = JSON.stringify(ws);
    check('wt: search result fits tool result budget',
        wsJson.length <= api.CONFIG.TOOL_RESULT_MAX_CHARS, 'len=' + wsJson.length);
    check('wt: request carried Bearer token + query',
        wtCalls[0].path === 'search' && wtCalls[0].body.query === 'CS2 update' && /Bearer ds-test-key/.test(wtCalls[0].auth || ''),
        JSON.stringify(wtCalls[0]));
    check('wt: default endpoint used when base not overridden',
        wtCalls[0].url === 'https://api.deepseek.com/v1/tools/search', wtCalls[0].url);

    // (C) topN 裁剪 + 上限
    const ws3 = await api.ToolRegistry.execute('webSearch', { query: 'x', topN: 2 });
    check('wt: topN respected', ws3.data.returned === 2);
    const ws99 = await api.ToolRegistry.execute('webSearch', { query: 'x', topN: 99 });
    check('wt: topN clamped to 10', ws99.data.returned <= 10);

    // (D) 空结果
    wtMock = { results: [] };
    const wsEmpty = await api.ToolRegistry.execute('webSearch', { query: '不存在的词zzz' });
    check('wt: empty results reported honestly',
        wsEmpty.success === true && wsEmpty.data.total === 0 && /未检索到/.test(wsEmpty.summary));

    // (E) fetch 正常路径 + 正文裁剪
    wtMock = { content: 'X'.repeat(20000) };
    const wf = await api.ToolRegistry.execute('webFetch', { url: 'https://example.com/a' });
    check('wt: fetch returns markdown content',
        wf.success === true && wf.data.contentChars === 20000 && wf.data.truncated === true
        && wf.data.content.length === api.CONFIG.FETCH_CONTENT_MAX_CHARS,
        JSON.stringify({ chars: wf.data.contentChars, len: wf.data.content.length }));
    check('wt: fetch request carried url', wtCalls[wtCalls.length - 1].path === 'fetch'
        && wtCalls[wtCalls.length - 1].body.url === 'https://example.com/a');

    // (F) fetch 参数校验
    const wfBad = await api.ToolRegistry.execute('webFetch', { url: 'ftp://x.com' });
    check('wt: fetch rejects non-http protocol', wfBad.success === false && /http\/https/.test(wfBad.error));
    const wfBad2 = await api.ToolRegistry.execute('webFetch', { url: 'not a url' });
    check('wt: fetch rejects malformed url', wfBad2.success === false && /格式无效/.test(wfBad2.error));
    const wsBad = await api.ToolRegistry.execute('webSearch', {});
    check('wt: search rejects empty query', wsBad.success === false && /query/.test(wsBad.error));

    // (G) 错误分类：Steam 域被屏蔽 → 明确引导改用 search / Steam 工具
    wtMock = { error: { message: 'failed to fetch URL (request_id: xxx)', type: 'not_found_error' } };
    const wfSteam = await api.ToolRegistry.execute('webFetch', { url: 'https://store.steampowered.com/app/730/' });
    check('wt: blocked-fetch error steers to search AND does not blame Steam-only',
        wfSteam.success === false && /webSearch/.test(wfSteam.error)
        && /Steam 专用工具/.test(wfSteam.error) && /Wikipedia/.test(wfSteam.error),
        JSON.stringify(wfSteam.error).slice(0, 200));

    wtMock = { error: { message: 'Request timeout', type: 'gateway_timeout_error' } };
    const wfTimeout = await api.ToolRegistry.execute('webFetch', { url: 'https://big.com/' });
    check('wt: timeout classified', wfTimeout.success === false && /超时/.test(wfTimeout.error));

    wtMock = { error: { message: '401 Unauthorized', type: 'authentication_error' } };
    // 用全新 query，避免命中前面用例写入的检索缓存
    const ws401 = await api.ToolRegistry.execute('webSearch', { query: 'auth-fail-case-401' });
    check('wt: 401 classified as config problem',
        ws401.success === false && /Key/.test(ws401.error) && /接口服务/.test(ws401.error),
        JSON.stringify(ws401.error || '').slice(0, 160));

    // (H) 抓取成功但无正文
    wtMock = { content: '' };
    const wfEmpty = await api.ToolRegistry.execute('webFetch', { url: 'https://spa.com/' });
    check('wt: empty content reported distinctly from error',
        wfEmpty.success === false && /未解析出正文/.test(wfEmpty.error));

    // (I) 自定义 Base URL 覆盖
    store.set('sa_ds_tools_base', 'https://my-gateway.example/v1/tools/');
    wtCalls.length = 0; wtMock = { results: [{ title: 'x', url: 'https://x/' }] };
    await api.ToolRegistry.execute('webSearch', { query: 'custom-base-专用 query' });
    check('wt: custom base URL honoured (trailing slash trimmed)',
        wtCalls[0].url === 'https://my-gateway.example/v1/tools/search', wtCalls[0].url);
    store.delete('sa_ds_tools_base');

    // (J) 复用 AI 配置的 DeepSeek Key（未填专用 Key 时）
    // 注意：ModelManager 在 init 时就从 sa_ai_api_* 播种并缓存了默认模型，
    // 所以这里必须改模型对象本身，改 GM 键不会生效（这正是 getAiConfig 的真实读取路径）。
    store.delete('sa_ds_tools_key');
    const activeModel = api.ModelManager.getActiveModel();
    const savedModel = { ...activeModel };
    api.ModelManager.updateModel(activeModel.id, { ...activeModel, apiUrl: 'https://api.deepseek.com/v1/chat/completions', apiKey: 'sk-from-ai-config' });
    wtCalls.length = 0; wtMock = { results: [{ title: 'y', url: 'https://y/' }] };
    const reused = await api.ToolRegistry.execute('webSearch', { query: 'ai-key-fallback-专用 query' });
    check('wt: falls back to DeepSeek AI model key when dedicated key absent',
        reused.success === true && /Bearer sk-from-ai-config/.test(wtCalls[0].auth || ''),
        JSON.stringify(wtCalls[0] && wtCalls[0].auth));

    // (K) 非 DeepSeek 模型且无专用 Key → 不误用其他厂商 Key
    store.delete('sa_ds_tools_key');
    api.ModelManager.updateModel(activeModel.id, { ...activeModel, apiUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', apiKey: 'glm-key' });
    const glmCase = await api.ToolRegistry.execute('webSearch', { query: 'glm-no-auto-专用 query' });
    check('wt: non-DeepSeek model key is NOT auto-used (needs explicit config)',
        glmCase.success === false && /未配置联网工具 API Key/.test(glmCase.error),
        JSON.stringify(glmCase.error).slice(0, 160));

    // (L) 重复检索去重：同 query 二次调用不再打接口
    store.set('sa_ds_tools_key', 'ds-test-key');
    wtMock = { results: [{ title: '缓存测试', site_name: 'S', url: 'https://s/1', summary: '正文' }] };
    wtCalls.length = 0;
    const dq1 = await api.ToolRegistry.execute('webSearch', { query: '去重测试专用 query' });
    const callsAfterFirst = wtCalls.length;
    wtMock = { results: [{ title: '不该被用到', site_name: 'X', url: 'https://x/1' }] };
    const dq2 = await api.ToolRegistry.execute('webSearch', { query: '去重测试专用 query' });
    check('wt: repeat query served from cache (no second network call)',
        dq1.success === true && dq2.success === true && dq2.data.fromCache === true
        && callsAfterFirst === 1 && wtCalls.length === 1
        && dq2.data.results[0].title === '缓存测试',
        `calls=${wtCalls.length} title=${dq2.data.results[0] && dq2.data.results[0].title}`);
    check('wt: cache hit carries age + tells model not to retry',
        typeof dq2.data.cacheAgeMinutes === 'number' && /不要用相近关键词重复检索/.test(dq2.data.note || ''),
        JSON.stringify(dq2.data.note || '').slice(0, 120));

    // 大小写/多空格归一化也应命中同一条缓存
    const dq3 = await api.ToolRegistry.execute('webSearch', { query: '  去重测试专用   QUERY ' });
    check('wt: query normalisation makes casing/spacing variants hit same cache',
        dq3.data.fromCache === true && wtCalls.length === 1, 'calls=' + wtCalls.length);

    // 不同 query 应重新请求
    wtMock = { results: [{ title: '新查询', site_name: 'S', url: 'https://s/2' }] };
    const dq4 = await api.ToolRegistry.execute('webSearch', { query: '另一个 query' });
    check('wt: different query triggers fresh request',
        dq4.data.fromCache !== true && wtCalls.length === 2, 'calls=' + wtCalls.length);

    // 缓存命中时 topN 变化不影响内容一致性（两条路径共用同一格式化函数）
    const dq5 = await api.ToolRegistry.execute('webSearch', { query: '去重测试专用 query', topN: 1 });
    check('wt: cache hit respects topN', dq5.data.results.length === 1 && dq5.data.results[0].rank === 1);

    // 复原夹具，避免污染后续用例
    api.ModelManager.updateModel(activeModel.id, savedModel);
    wtMock = null; wtMockStatus = 200;

    // (K2) 安全边界：allowAiEndpoint 只对联网工具生效，不得放宽内网拦截与其他工具
    // 此时 AI 模型已复原为非 DeepSeek；临时再切到 deepseek 以激活 AI 端点守卫
    api.ModelManager.updateModel(activeModel.id, { ...savedModel, apiUrl: 'https://api.deepseek.com/v1/chat/completions', apiKey: 'sk-x' });
    let blockedOther = null;
    try { api.assertSafeRequestUrl('https://api.deepseek.com/v1/chat/completions', {}); }
    catch (e) { blockedOther = e.message; }
    check('wt: AI endpoint still blocked for normal tools (allowAiEndpoint not global)',
        !!blockedOther && /AI 端点/.test(blockedOther), blockedOther || '未被拦截');
    let blockedPrivate = null;
    try { api.assertSafeRequestUrl('http://127.0.0.1/x', { allowAiEndpoint: true }); }
    catch (e) { blockedPrivate = e.message; }
    check('wt: private/loopback still blocked even with allowAiEndpoint (SSRF intact)',
        !!blockedPrivate && /内网|本机/.test(blockedPrivate), blockedPrivate || '未被拦截');
    api.ModelManager.updateModel(activeModel.id, savedModel);

    // (L) 提示词规则 17/18 已注入
    const wtPrompt = api.buildReActPrompt('最近CS2有什么新闻', [], 'tools', 1, 5);
    check('wt: ReAct rules 17/18 injected with search-first guidance',
        /webSearch/.test(wtPrompt) && /webFetch/.test(wtPrompt)
        && /优先用 webSearch/.test(wtPrompt) && /needsWebToolsKey/.test(wtPrompt));

    // ===== v1.17.0 游戏热点聚合 =====
    const GCORES = 'https://www.gcores.com/rss';
    const STEAM_NEWS = 'https://store.steampowered.com/feeds/news/?l=schinese';
    const DM_NEWS = 'https://www.3dmgame.com/news/';
    const GS_NEWS = 'https://www.gamersky.com/news/';
    // 小黑盒走注入的 webFetch（dsfetch 型），用 wtMock 供数
    const xhhMd = (rows) => rows.map(r => `${r[0]}\n\n${r[1]}\n\n共6张\n\n热点第2位`).join('\n\n')
        + '\n\n立即下载小黑盒APP\n\n3亿steam玩家必备应用';
    const withXhh = (rows) => {
        wtMock = { content: xhhMd(rows) };
        if (!newsMockMap) newsMockMap = {};
        return newsMockMap;
    };
    const rssXml = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.map(i =>
        `<item><title><![CDATA[${i.title}]]></title><link>${i.link}</link><pubDate>${i.date || 'Mon, 19 Oct 2026 08:00:00 +0800'}</pubDate><description><![CDATA[<p>${i.desc || '摘要内容'}</p>]]></description></item>`).join('')}</channel></rss>`;
    const html = (links) => `<html><body>${links.map(([u, t]) => `<a href="${u}">${t}</a>`).join('')}</body></html>`;

    check('news: tool registered', !!api.ToolRegistry.get('getGameNewsDigest'));

    // (0) 提示词规则 19 已注入（跨来源热点优先走聚合工具）
    const newsPrompt = api.buildReActPrompt('最近有什么游戏新闻', [], 'tools', 1, 5);
    check('news: ReAct rule 19 injected (digest preferred over repeated search)',
        /getGameNewsDigest/.test(newsPrompt) && /fromCache/.test(newsPrompt));

    // (1) 四源全通：RSS 解析 + HTML 正则解析
    // 夹具复刻真实抽取行为：正文会以标题开头再接一段（标点可能被清洗）
    newsMockMap = withXhh([
        ['【10\\.19】小黑盒标题一', '【10\\.19】小黑盒标题一这是第一条的正文内容，用来验证前缀去重是否正确'],
        ['『她说她不想只在我看着的时候活着』……', '她说她不想只在我看着的时候活着她问我能不能在我合上电脑的时候她这边也别停'],
    ]);
    newsMockMap[GCORES] = rssXml([
        { title: '机核头条A', link: 'https://www.gcores.com/articles/1', desc: '机核摘要A' },
        { title: '机核头条B', link: 'https://www.gcores.com/articles/2' },
    ]);
    newsMockMap[DM_NEWS] = html([
        ['https://www.3dmgame.com/news/202610/3956955.html', '3DM 头条一'],
        ['/news/202610/3956954.html', '3DM 头条二'],
    ]);
    newsMockMap[GS_NEWS] = html([
        ['https://www.gamersky.com/news/202610/2230351.shtml', '游民头条一'],
        ['/news/202610/2230176.shtml', '游民头条二'],
    ]);
    newsMockUrls.length = 0;
    const news1 = await api.ToolRegistry.execute('getGameNewsDigest', { perSource: 5 });
    check('news: 4 sources aggregated (heybox+gcores+3dm+gamersky)',
        news1.success === true && news1.data.sources.length === 4 && news1.data.total === 8,
        JSON.stringify({ srcs: news1.data.sources.map(s => s.label + ':' + s.items.length) }));
    check('news: Steam source removed by default (中文目标)',
        !news1.data.sources.some(s => s.label === 'Steam 官方')
        && !sandbox.SAAGameNews.sources.some(s => s.id === 'steam'));
    check('news: RSS CDATA titles decoded',
        news1.data.sources.find(s => s.label === '机核').items[0].title === '机核头条A',
        JSON.stringify(news1.data.sources.find(s => s.label === '机核').items[0]));
    check('news: RSS description stripped of HTML + capped',
        news1.data.sources.find(s => s.label === '机核').items[0].summary === '机核摘要A');
    check('news: relative HTML hrefs resolved to absolute',
        news1.data.sources.find(s => s.label === '3DM').items[1].url === 'https://www.3dmgame.com/news/202610/3956954.html',
        JSON.stringify(news1.data.sources.find(s => s.label === '3DM').items[1].url));
    check('news: 3 direct external requests (heybox goes via injected fetcher)', newsMockUrls.length === 3, 'n=' + newsMockUrls.length);
    // 小黑盒 markdown 解析：反斜杠转义还原 + 正文前缀去重 + 噪声过滤
    const xh = news1.data.sources.find(s => s.label === '小黑盒');
    check('news: xhh markdown parsed, escapes unescaped, repeated-prefix body stripped',
        xh && xh.items.length === 2 && xh.items[0].title === '【10.19】小黑盒标题一'
        && xh.items[0].summary === '这是第一条的正文内容，用来验证前缀去重是否正确'
        && /^她说她不想/.test(xh.items[1].title) === false,
        JSON.stringify(xh && xh.items));
    check('news: xhh body detected even when title punctuation was stripped',
        xh && xh.items[1] && xh.items[1].summary.indexOf('她问我能不能') >= 0,
        JSON.stringify(xh && xh.items[1]));

    // (2) 缓存：二次调用不再打外站
    newsMockUrls.length = 0;
    const news2 = await api.ToolRegistry.execute('getGameNewsDigest', {});
    check('news: second call served from cache (0 external requests)',
        news2.success === true && news2.data.fromCache === true && newsMockUrls.length === 0
        && news2.data.total === news1.data.total,
        `fromCache=${news2.data.fromCache} reqs=${newsMockUrls.length}`);

    // (3) force 强制刷新
    newsMockUrls.length = 0;
    const news3 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    check('news: force=true bypasses cache', news3.success === true && news3.data.fromCache === false && newsMockUrls.length === 3,
        `fromCache=${news3.data.fromCache} reqs=${newsMockUrls.length}`);

    // (4) 来源过滤
    const news4 = await api.ToolRegistry.execute('getGameNewsDigest', { sources: 'gamersky,3dm', force: true });
    check('news: sources filter narrows output',
        news4.success === true && news4.data.sources.length === 2
        && news4.data.sources.every(s => ['游民星空', '3DM'].includes(s.label)),
        JSON.stringify(news4.data.sources.map(s => s.label)));
    const newsBad = await api.ToolRegistry.execute('getGameNewsDigest', { sources: 'nope' });
    check('news: unknown source rejected with valid list',
        newsBad.success === false && /未知来源/.test(newsBad.error) && /gcores/.test(newsBad.error));

    // (5) perSource 裁剪
    const news5 = await api.ToolRegistry.execute('getGameNewsDigest', { perSource: 1, force: true });
    check('news: perSource caps each source',
        news5.success === true && news5.data.sources.every(s => s.items.length <= 1),
        JSON.stringify(news5.data.sources.map(s => s.items.length)));

    // (6) 单源失败不阻塞其他源
    newsMockMap[GS_NEWS] = 404;
    const news6 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    check('news: one failing source does not block others',
        news6.success === true && news6.data.sources.length === 3 && news6.data.total === 6
        && Array.isArray(news6.data.partialFailures) && news6.data.partialFailures.some(f => /游民星空/.test(f)),
        JSON.stringify({ n: news6.data.sources.length, total: news6.data.total, fails: news6.data.partialFailures }));
    newsMockMap[GS_NEWS] = '__timeout__';
    const news7 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    check('news: timeout classified as partial failure',
        news7.success === true && /超时/.test(JSON.stringify(news7.data.partialFailures)));
    newsMockMap[GS_NEWS] = html([['https://www.gamersky.com/news/202610/2230351.shtml', '游民头条一']]);

    // (7) 全源失败 → success:false 且给出可行动提示
    // 注意：小黑盒走注入的 webFetch（wtMock），其余走直连（newsMockMap），两处都要置失败
    newsMockMap = { [GCORES]: 500, [DM_NEWS]: 500, [GS_NEWS]: 500 };
    wtMock = { error: { message: 'failed to fetch URL', type: 'not_found_error' } };
    const news8 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    check('news: all sources failing returns actionable error',
        news8.success === false && /webSearch/.test(news8.error || '') && /重试/.test(news8.error || ''),
        JSON.stringify(news8.error).slice(0, 180));

    // 小黑盒空响应应报"响应为空"而非拖垮整体
    wtMock = { content: '' };
    const news8b = await api.ToolRegistry.execute('getGameNewsDigest', { sources: 'heybox', force: true });
    check('news: dsfetch source empty response reported as failure',
        news8b.success === false && /响应为空/.test(news8b.error || ''), JSON.stringify(news8b.error).slice(0, 160));

    // 小黑盒按源独立缓存 24h（"每天抓几条、不定期 fetch"）；
    // 但 force（用户在浮窗点「刷新」）是显式动作，应当允许重抓。
    check('news: dsfetch source TTL is 24h vs 30min for direct sources',
        sandbox.SAAGameNews.srcTtl({ type: 'dsfetch' }) === 24 * 3600 * 1000
        && sandbox.SAAGameNews.srcTtl({ type: 'rss' }) === 30 * 60 * 1000
        && sandbox.SAAGameNews.srcTtl({ type: 'html' }) === 30 * 60 * 1000,
        `dsfetch=${sandbox.SAAGameNews.srcTtl({ type: 'dsfetch' })}`);
    wtCalls.length = 0;
    withXhh([['缓存验证标题一', '缓存验证标题一这是正文内容足够长用于验证每日缓存不会重复抓取'], ['缓存验证标题二', '第二条正文内容']]);
    const xh1 = await api.ToolRegistry.execute('getGameNewsDigest', { sources: 'heybox', force: true });
    const xhCalls1 = wtCalls.filter(c => c.path === 'fetch').length;
    const xh2 = await api.ToolRegistry.execute('getGameNewsDigest', { sources: 'heybox' });   // 不 force
    const xhCalls2 = wtCalls.filter(c => c.path === 'fetch').length;
    check('news: non-forced repeat does NOT re-fetch dsfetch source (daily quota respected)',
        xh1.success === true && xh2.success === true && xhCalls1 === 1 && xhCalls2 === 1,
        `force=${xhCalls1} then-nonforce=${xhCalls2}`);
    const xh3 = await api.ToolRegistry.execute('getGameNewsDigest', { sources: 'heybox', force: true });
    const xhCalls3 = wtCalls.filter(c => c.path === 'fetch').length;
    check('news: force re-fetches dsfetch source (explicit user refresh honored)',
        xh3.success === true && xhCalls3 === 2, 'calls=' + xhCalls3);

    // (8) RSS 响应不含 item 时视为结构变更而非空结果
    withXhh([['结构变更用例标题一', '结构变更用例标题一这是第一条正文内容足够长用来触发长度判定分支']]);
    newsMockMap[GCORES] = '<rss><channel><title>x</title></channel></rss>';
    newsMockMap[DM_NEWS] = html([['https://www.3dmgame.com/news/202610/1.html', 'd']]);
    newsMockMap[GS_NEWS] = html([['https://www.gamersky.com/news/202610/1.shtml', 'g']]);
    const news9 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    check('news: RSS without <item> reported as structure change',
        news9.success === true && /结构/.test(JSON.stringify(news9.data.partialFailures)),
        JSON.stringify(news9.data.partialFailures));

    // (9) HTML 去重（同 URL 只出现一次）
    withXhh([['去重用例标题一', '去重用例标题一正文内容需要足够长以确保被判定为正文而不是新标题']]);
    newsMockMap[GCORES] = rssXml([{ title: 'a', link: 'https://g/1' }]);
    newsMockMap[DM_NEWS] = html([['https://www.3dmgame.com/news/202610/999.html', 'dup'], ['https://www.3dmgame.com/news/202610/999.html', 'dup again']]);
    newsMockMap[GS_NEWS] = html([['https://www.gamersky.com/news/202610/1.shtml', 'x']]);
    const news10 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    check('news: duplicate URLs de-duplicated',
        (news10.data.sources.find(s => s.label === '3DM') || { items: [] }).items.length === 1,
        JSON.stringify((news10.data.sources.find(s => s.label === '3DM') || { items: [] }).items.map(i => i.url)));

    // (10) 中文优先排序：Steam 源中英混合，中文必须排前面
    check('news: isChinese detects CJK titles',
        sandbox.SAAGameNews.isChinese('《不朽遗志》更新日志') === true
        && sandbox.SAAGameNews.isChinese('PGS 10 Final Stage Day 2 is LIVE!!') === false
        && sandbox.SAAGameNews.isChinese('Steam Deck OLED 512GB') === false,
        [sandbox.SAAGameNews.isChinese('《不朽遗志》更新日志'), sandbox.SAAGameNews.isChinese('PGS 10 is LIVE'), sandbox.SAAGameNews.isChinese('Steam Deck OLED 512GB')].join(','));
    const mixed = [
        { title: 'PGS 10 Final Stage Day 2 is LIVE!!', url: 'https://a/1' },
        { title: '独自闯荡第二季的单人地下城', url: 'https://a/2' },
        { title: 'Inkwell\'s Note: Maplayer One', url: 'https://a/3' },
        { title: '《不朽遗志》更新日志', url: 'https://a/4' },
    ];
    const sortedMixed = sandbox.SAAGameNews.sortChineseFirst(mixed);
    check('news: Chinese items sorted first, order within group preserved',
        sortedMixed.map(i => i.url).join(',') === 'https://a/2,https://a/4,https://a/1,https://a/3',
        sortedMixed.map(i => i.url).join(','));

    // 工具输出里 lang 字段与 chineseCount 正确
    // 混排用例：给一个源塞中英混合条目（用机核模拟），验证中文优先 + lang 标签
    withXhh([['纯中文标题一条', '纯中文标题一条这是正文内容足够长以便被正确识别为正文而非新标题']]);
    newsMockMap[GCORES] = rssXml([
        { title: 'English update note', link: 'https://g/1' },
        { title: '机核中文标题', link: 'https://g/2' },
    ]);
    newsMockMap[DM_NEWS] = html([['https://www.3dmgame.com/news/202610/1.html', 'DM中文']]);
    newsMockMap[GS_NEWS] = html([['https://www.gamersky.com/news/202610/1.shtml', '游民中文']]);
    const news11 = await api.ToolRegistry.execute('getGameNewsDigest', { force: true });
    const gcSrc = news11.data.sources.find(s => s.label === '机核');
    check('news: lang tag + chineseCount exposed per source',
        news11.success === true && gcSrc.items[0].lang === 'zh'
        && gcSrc.chineseCount === 1 && news11.data.chineseTotal === 4,
        JSON.stringify({ items: gcSrc.items.map(i => [i.title, i.lang]), cc: gcSrc.chineseCount, total: news11.data.chineseTotal }));

    // (11) lib 缺失时优雅降级：主脚本不应注册该工具，也不应崩溃
    // 注意：不能用 {...sandbox} 浅拷贝——那会让 window 仍指向原沙箱（仍带着 lib）。
    // 这里建一个真正独立、window 自指、且无 SAAGameNews 的上下文。
    {
        const vm2 = require('vm');
        const bare = {};
        for (const k of Object.keys(sandbox)) {
            if (k === 'window' || k === 'self' || k === 'top' || k === 'globalThis' || k === 'SAAGameNews') continue;
            bare[k] = sandbox[k];
        }
        bare.window = bare; bare.self = bare; bare.top = bare; bare.globalThis = bare; bare.unsafeWindow = bare;
        const ctx2 = vm2.createContext(bare);
        vm2.runInContext(src, ctx2, { filename: 'ai-nolib.user.js' });
        const api2 = ctx2.__SAA_TEST__;
        check('news: degrades gracefully when lib missing (tool absent, rest intact)',
            !!api2 && !api2.ToolRegistry.get('getGameNewsDigest')
            && api2.ToolRegistry.get('webSearch') != null && api2.ToolRegistry.get('readPluginCache') != null,
            api2 ? `tools=${api2.ToolRegistry.getAll().length}` : 'api missing');
    }

    // (12) chineseOnly：过滤掉纯英文源
    // 当前夹具里 Steam 含 1 条中文 + 1 条英文 → 应只保留中文那条
    const news12 = await api.ToolRegistry.execute('getGameNewsDigest', { chineseOnly: true, force: true });
    check('news: chineseOnly keeps only Chinese items',
        news12.success === true && news12.data.chineseOnly === true
        && news12.data.sources.every(s => s.items.length && s.items.every(i => i.lang === 'zh'))
        && news12.data.sources.find(s => s.label === '机核').items.length === 1,
        JSON.stringify(news12.data.sources.map(s => s.label + ':' + s.items.length)));

    // 把机核换成全英文夹具 → 该源应被 chineseOnly 整源丢弃
    newsMockMap[GCORES] = rssXml([{ title: 'Purely English update note', link: 'https://g/9' }]);
    const news13 = await api.ToolRegistry.execute('getGameNewsDigest', { chineseOnly: true, force: true });
    check('news: chineseOnly drops source entirely when it has no Chinese item',
        news13.success === true && !news13.data.sources.some(s => s.label === '机核')
        && news13.data.sources.length === 3,
        JSON.stringify(news13.data.sources.map(s => s.label)));

    newsMockMap = null;

    // ===== v1.14.0 SBC 徽章增强：一库多 store + TTL 信封 + 好友排行榜 =====
    const SBC = 'sbc_pro_cache';
    // 宿主 IDB.set 的信封格式：{key, data, updatedAt, expiresAt?}
    const envelope = (key, data, ageMs, ttl) => ({
        key,
        data,
        updatedAt: Date.now() - ageMs,
        ...(ttl ? { expiresAt: Date.now() - ageMs + ttl } : {}),
    });
    sandbox.location.hostname = 'steamcommunity.com';

    const lbRows = [
        { steamId: '76561198000000001', badgeCount: 120, level: 42, xp: 88000, name: '甲', avatar: '', pointsItems: 15 },
        { steamId: '76561198000000002', badgeCount: 30, level: 11, xp: 9000, name: '乙', avatar: '', pointsItems: null },
        { steamId: '76561198000000003', badgeCount: -1, level: 0, xp: 0, name: '丙(私密)', avatar: '', pointsItems: -1 },
        { steamId: '76561198000000004', badgeCount: 88, level: 33, xp: 51000, name: '丁', avatar: '', pointsItems: 3 },
    ];
    idbSeed(SBC, 'gameData', 'sbc_friends_leaderboard_v1', envelope('sbc_friends_leaderboard_v1', { rows: lbRows, fetchedAt: Date.now() - 3600000 }, 3600000, 24 * 3600000));

    // (14) 域拒绝：sbc 是 community 域
    sandbox.location.hostname = savedHost;
    const sbcWrongDomain = await rpc('readPluginCache', { plugin: 'sbc', mode: 'list' });
    check('sbc: store page rejected with needDomain=community',
        sbcWrongDomain.success === false && sbcWrongDomain.needDomain === 'community',
        JSON.stringify(sbcWrongDomain).slice(0, 160));
    sandbox.location.hostname = 'steamcommunity.com';

    // (15) list 模式：按 store 分组探测（一库多 store）
    const sbcList = await rpc('readPluginCache', { plugin: 'sbc', mode: 'list' });
    check('sbc: list reports per-key store and detects seeded key',
        sbcList.success === true
        && sbcList.data.declaredKeys.find(k => k.key === 'sbc_friends_leaderboard_v1')?.present === true
        && sbcList.data.declaredKeys.find(k => k.key === 'sbc_friends_leaderboard_v1')?.store === 'gameData'
        && sbcList.data.declaredKeys.find(k => k.key === 'sbc-market-')?.store === 'marketPrices',
        JSON.stringify(sbcList.data.declaredKeys.map(k => [k.key, k.present, k.store])));

    // (16) 信封解包：digest 必须收到 rows，而不是信封外壳
    const lbQuery = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1' });
    check('sbc: envelope unwrapped (digest got rows, not wrapper)',
        lbQuery.success === true && lbQuery.data.kind === 'friendsBadgeLeaderboard' && !lbQuery.data.drifted,
        JSON.stringify(lbQuery).slice(0, 220));
    check('sbc: envelope did NOT leak into output',
        lbQuery.data.rows === undefined && lbQuery.data.data === undefined && lbQuery.data.expiresAt === undefined);
    check('sbc: cacheAgeMinutes derived from envelope updatedAt (~60min)',
        typeof lbQuery.data.cacheAgeMinutes === 'number' && lbQuery.data.cacheAgeMinutes >= 58 && lbQuery.data.cacheAgeMinutes <= 62,
        'age=' + lbQuery.data.cacheAgeMinutes);

    // (17) 排行 digest：默认按徽章数降序，私密沉底
    check('sbc: leaderboard sorted by badgeCount desc, private sinks',
        lbQuery.data.totalFriends === 4 && lbQuery.data.withBadges === 3 && lbQuery.data.privateProfiles === 1
        && lbQuery.data.top[0].name === '甲' && lbQuery.data.top[0].badgeCount === 120
        && lbQuery.data.top[lbQuery.data.top.length - 1].badgeCount === '私密',
        JSON.stringify(lbQuery.data.top.map(r => [r.name, r.badgeCount])));

    // (18) 四个排序维度
    const byLevel = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1', fields: 'level' });
    check('sbc: sortBy=level reorders correctly',
        byLevel.data.top[0].name === '甲' && byLevel.data.sortBy === '徽章等级',
        JSON.stringify(byLevel.data.top.map(r => [r.name, r.level])));
    const byXp = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1', fields: 'xp' });
    check('sbc: sortBy=xp works', byXp.data.top[0].name === '甲' && byXp.data.sortBy === '经验值');
    const byPoints = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1', fields: 'points' });
    check('sbc: sortBy=points, null sinks below real values',
        byPoints.data.top[0].name === '甲' && byPoints.data.top[0].pointsItems === 15
        && byPoints.data.top[1].name === '丁' && byPoints.data.top[1].pointsItems === 3,
        JSON.stringify(byPoints.data.top.map(r => [r.name, r.pointsItems])));
    check('sbc: unfetched points labelled 未抓取, private labelled 私密',
        byPoints.data.top.some(r => r.pointsItems === '未抓取') && byPoints.data.top.some(r => r.pointsItems === '私密'),
        JSON.stringify(byPoints.data.top.map(r => [r.name, r.pointsItems])));

    // (19) 排行聚合统计
    check('sbc: leaderboard summary aggregates correct',
        lbQuery.data.summary.totalBadges === 238 && lbQuery.data.summary.avgBadges === 79.3
        && lbQuery.data.summary.maxBadges === 120 && lbQuery.data.summary.maxLevel === 42
        && lbQuery.data.summary.pointsShopItemsTotal === 18,
        JSON.stringify(lbQuery.data.summary));

    // (20) 信封过期：不拿陈旧数据当新数据答
    idbSeed(SBC, 'gameData', 'sbc_friends_leaderboard_v1',
        { key: 'sbc_friends_leaderboard_v1', data: { rows: lbRows, fetchedAt: Date.now() }, updatedAt: Date.now() - 999999, expiresAt: Date.now() - 1000 });
    const lbExpired = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1' });
    check('sbc: expired envelope refused (not served as fresh data)',
        lbExpired.success === false && lbExpired.expiredKey === 'sbc_friends_leaderboard_v1' && /过期/.test(lbExpired.error),
        JSON.stringify(lbExpired).slice(0, 200));

    // 恢复未过期数据供后续用例
    idbSeed(SBC, 'gameData', 'sbc_friends_leaderboard_v1', envelope('sbc_friends_leaderboard_v1', { rows: lbRows, fetchedAt: Date.now() - 3600000 }, 3600000, 24 * 3600000));

    // (21) 卡牌数据库
    const cardDb = { 730: { name: 'CS2', cardCount: 27 }, 570: { name: 'Dota 2', cardCount: 234 }, 440: { name: 'TF2', cardCount: 60 } };
    idbSeed(SBC, 'gameData', 'cardDatabase', envelope('cardDatabase', { data: cardDb, timestamp: Date.now() - 7200000 }, 7200000));
    const cdQuery = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'cardDatabase' });
    check('sbc: cardDatabase digest sorted by cardCount desc',
        cdQuery.success === true && cdQuery.data.kind === 'cardDatabase' && cdQuery.data.totalGames === 3
        && cdQuery.data.totalCards === 321 && cdQuery.data.topByCardCount[0].name === 'Dota 2',
        JSON.stringify(cdQuery.data).slice(0, 200));

    // (22) 卡牌价格：单位分→元，且禁止整读 cards 数组（每数组 300 张）
    const manyCards = Array.from({ length: 300 }, (_, i) => ({ name: 'Card' + i, price: 100 + i }));
    idbSeed(SBC, 'marketPrices', 'sbc-market-730', envelope('sbc-market-730', {
        appId: 730, cards: manyCards, regularCards: manyCards, foilCards: manyCards.slice(0, 5),
        cardCount: 300, regularCount: 300, foilCount: 5,
        totalCost: 45000, priceCount: 300, avgPrice: 150, medianPrice: 140, avgNoMaxPrice: 145,
        netIncome: 39000, regularAvgPrice: 150, foilAvgPrice: 300, updatedAt: Date.now(),
    }, 3600000, 48 * 3600000));
    const pxQuery = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc-market-730', topN: 5 });
    const pxJson = JSON.stringify(pxQuery);
    check('sbc: card price converted cents->yuan',
        pxQuery.success === true && pxQuery.data.kind === 'cardPrices'
        && pxQuery.data.pricing.avgPrice === 1.5 && pxQuery.data.pricing.medianPrice === 1.4
        && pxQuery.data.pricing.netIncome === 390 && pxQuery.data.pricing.totalCost === 450,
        JSON.stringify(pxQuery.data.pricing));
    check('sbc: 300-card arrays NOT fully read (topN clipped)',
        pxQuery.data.topRegularByPrice.length === 5 && pxJson.length <= api.CONFIG.TOOL_RESULT_MAX_CHARS
        && !pxJson.includes('Card100'), 'len=' + pxJson.length);

    // (23) 前缀键列出实例
    const pxPrefix = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc-market-' });
    check('sbc: prefix key lists instances from correct store',
        pxPrefix.success === true && pxPrefix.data.matchedKeys.includes('sbc-market-730'),
        JSON.stringify(pxPrefix.data).slice(0, 200));

    // (24) 热门市场（数组载荷）
    idbSeed(SBC, 'popularMarket', 'sbc_popular_market_cache',
        envelope('sbc_popular_market_cache', [{ name: 'CS2 Case', price: '¥3.20' }, { name: 'TF2 Case', price: '¥2.10' }], 120000, 600000));
    const pmQuery = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_popular_market_cache' });
    check('sbc: popularMarket digest handles array payload',
        pmQuery.success === true && pmQuery.data.kind === 'popularMarket' && pmQuery.data.total === 2
        && pmQuery.data.items[0].name === 'CS2 Case',
        JSON.stringify(pmQuery.data).slice(0, 180));

    // (25) 漂移：把非预期结构塞进排行键
    idbSeed(SBC, 'gameData', 'sbc_friends_leaderboard_v1', envelope('sbc_friends_leaderboard_v1', { notRows: 1 }, 1000, 99999999));
    const lbDrift = await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1' });
    check('sbc: leaderboard drift degrades (no throw)',
        lbDrift.success === true && lbDrift.data.drifted === true, JSON.stringify(lbDrift).slice(0, 180));
    idbSeed(SBC, 'gameData', 'sbc_friends_leaderboard_v1', envelope('sbc_friends_leaderboard_v1', { rows: lbRows, fetchedAt: Date.now() - 3600000 }, 3600000, 24 * 3600000));

    // (26) 向后兼容：未声明 envelope 的插件（SGLV 裸值）行为不变
    sandbox.location.hostname = savedHost;
    // 重新播种：前面第 (7) 组漂移用例把该键改成了字符串，这里用独立夹具验证兼容性
    idbSeed('sglv_kv', 'kv', 'sglv_cached_games', [
        { appid: 730, name: 'Counter-Strike 2', playtime_forever: 14430, rtime_last_played: 1792000000 },
        { appid: 570, name: 'Dota 2', playtime_forever: 6132, rtime_last_played: 1790000000 },
    ]);
    const sglvCompat = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games' });
    check('compat: sglv raw (non-envelope) payload untouched',
        sglvCompat.success === true && sglvCompat.data.kind === 'ownedGames' && sglvCompat.data.totalGames === 2,
        JSON.stringify(sglvCompat.data).slice(0, 160));
    const slcCompat = await rpc('readPluginCache', { plugin: 'slc', mode: 'query', key: 'slc_license_cache' });
    check('compat: slc localStorage payload untouched',
        slcCompat.success === true && slcCompat.data.kind === 'licenseFingerprints');
    const sfdCompatStore = api.PLUGIN_CACHE_REGISTRY.sfd.keys.sfd_og_;
    check('compat: per-key store absent falls back to plugin-level store',
        sfdCompatStore.store === undefined && api.PLUGIN_CACHE_REGISTRY.sfd.idb.store === 'kv');

    // (27) SBC 读取全程只读
    sandbox.location.hostname = 'steamcommunity.com';
    const sbcBefore = JSON.stringify(Array.from(idbData.get(SBC).entries()).map(([s, m]) => [s, Array.from(m.keys())]));
    await rpc('readPluginCache', { plugin: 'sbc', mode: 'query', key: 'sbc_friends_leaderboard_v1' });
    await rpc('readPluginCache', { plugin: 'sbc', mode: 'list' });
    check('sbc: read-only guarantee (IDB unchanged)',
        JSON.stringify(Array.from(idbData.get(SBC).entries()).map(([s, m]) => [s, Array.from(m.keys())])) === sbcBefore);

    // ===== v1.15.0 SAC 社交中心 / SAF 好友动态 =====
    // 两者都是裸值（时间戳在载荷内部），无 envelope —— 与 SBC 形成对照
    const SOCIAL = 'steam_social_db', ACT = 'sf_activity_db';

    // 域拒绝
    sandbox.location.hostname = savedHost;
    const sacWrong = await rpc('readPluginCache', { plugin: 'sac', mode: 'list' });
    check('sac: store page rejected with needDomain=community',
        sacWrong.success === false && sacWrong.needDomain === 'community');

    sandbox.location.hostname = 'steamcommunity.com';

    // (28) fcount 好友数排行
    idbSeed(SOCIAL, 'kv', 'fcount', {
        '76561198000000001': { n: 850, p: 0, t: Date.now() - 3600000 },
        '76561198000000002': { n: 120, p: 0, t: Date.now() - 3600000 },
        '76561198000000003': { n: 0, p: 1, t: Date.now() - 3600000 },  // 私密
    });
    const fcQ = await rpc('readPluginCache', { plugin: 'sac', mode: 'query', key: 'fcount' });
    check('sac: fcount digest ranks by friendCount, private sinks',
        fcQ.success === true && fcQ.data.kind === 'friendCounts'
        && fcQ.data.totalFriendsTracked === 3 && fcQ.data.privateCount === 1
        && fcQ.data.top[0].friendCount === 850 && fcQ.data.top[0].steamId === '76561198000000001',
        JSON.stringify(fcQ.data.top).slice(0, 300));
    check('sac: private friend labelled 私密 not 0',
        fcQ.data.top.some(r => r.private === true && r.friendCount === '私密'));
    check('sac: fcount has no top-level updatedAt → dataAgeMinutes derived from max t',
        typeof fcQ.data.dataAgeMinutes === 'number' && fcQ.data.dataAgeMinutes >= 58 && fcQ.data.dataAgeMinutes <= 62,
        'age=' + fcQ.data.dataAgeMinutes);

    // (29) snaps 游玩快照
    idbSeed(SOCIAL, 'kv', 'snaps', {
        '76561198000000001': [{ d: '2026-10-17', m: 10000 }, { d: '2026-10-18', m: 10400 }],
        '76561198000000002': [{ d: '2026-10-17', m: 500 }, { d: '2026-10-18', m: 520 }],
        '76561198000000004': [],   // 空数组应被忽略
    });
    const snQ = await rpc('readPluginCache', { plugin: 'sac', mode: 'query', key: 'snaps' });
    check('sac: snaps digest computes growth and skips empty arrays',
        snQ.success === true && snQ.data.kind === 'playSnapshots' && snQ.data.friends === 2
        && snQ.data.coveredDays === 2 && snQ.data.dayRange.from === '2026-10-17'
        && snQ.data.topByGrowth[0].steamId === '76561198000000001'
        && snQ.data.topByGrowth[0].deltaMinutesLastToFirst === 400,
        JSON.stringify(snQ.data).slice(0, 260));

    // (30) roster 名册
    idbSeed(SOCIAL, 'kv', 'roster', {
        own: { steamid: '76561198000000009', personaname: '我' },
        friends: [
            { steamid: '76561198000000001', personaname: '张三', level: 42, gameextrainfo: 'CS2' },
            { steamid: '76561198000000002', personaname: '李四', level: 11 },
        ],
        updatedAt: Date.now() - 600000,
    });
    const roQ = await rpc('readPluginCache', { plugin: 'sac', mode: 'query', key: 'roster' });
    check('sac: roster digest includes own + friends with level/currentGame',
        roQ.success === true && roQ.data.kind === 'friendRoster' && roQ.data.totalFriends === 2
        && roQ.data.own.name === '我' && roQ.data.friends[0].name === '张三'
        && roQ.data.friends[0].level === 42 && roQ.data.friends[0].currentGame === 'CS2',
        JSON.stringify(roQ.data).slice(0, 220));
    check('sac: roster cacheAgeMinutes from payload.updatedAt (~10min)',
        typeof roQ.data.cacheAgeMinutes === 'number' && roQ.data.cacheAgeMinutes >= 8 && roQ.data.cacheAgeMinutes <= 12,
        'age=' + roQ.data.cacheAgeMinutes);

    // (31) level 等级映射
    idbSeed(SOCIAL, 'kv', 'level', { '76561198000000001': 42, '76561198000000002': 11, '76561198000000003': 27 });
    const lvQ = await rpc('readPluginCache', { plugin: 'sac', mode: 'query', key: 'level' });
    check('sac: level digest ranked with max/avg',
        lvQ.success === true && lvQ.data.kind === 'friendLevels' && lvQ.data.total === 3
        && lvQ.data.maxLevel === 42 && lvQ.data.avgLevel === 26.7 && lvQ.data.top[0].level === 42,
        JSON.stringify(lvQ.data).slice(0, 200));

    // (32) 空库优雅降级（未打开过对应页面）
    const fcEmpty = await rpc('readPluginCache', { plugin: 'sac', mode: 'query', key: 'libpriv' });
    check('sac: absent key reports missing honestly', fcEmpty.success === false && fcEmpty.missingKey === 'libpriv');

    // (33) SAF act_ 好友动态（裸值，前缀键）
    const items = [
        { type: 'game', timestamp: 1792300000, appid: '730', steamId: '76561198000000001', textHash: 'a', dateText: '今天' },
        { type: 'review', timestamp: 1792200000, appid: '570', steamId: '76561198000000002', textHash: 'b', dateText: '昨天' },
        { type: 'screenshot', timestamp: 1792100000, appid: '', steamId: '76561198000000001', textHash: 'c', dateText: '前天' },
    ];
    idbSeed(ACT, 'kv', 'act_76561198000000001', { items, updatedAt: Date.now() - 1800000, count: items.length });
    const actPrefix = await rpc('readPluginCache', { plugin: 'saf', mode: 'query', key: 'act_' });
    check('saf: act_ prefix lists instances', actPrefix.success === true
        && actPrefix.data.matchedKeys.includes('act_76561198000000001'),
        JSON.stringify(actPrefix.data).slice(0, 180));
    const actQ = await rpc('readPluginCache', { plugin: 'saf', mode: 'query', key: 'act_76561198000000001' });
    check('saf: activity digest sorted by timestamp desc + byType counts',
        actQ.success === true && actQ.data.kind === 'friendActivity' && actQ.data.total === 3
        && actQ.data.byType.game === 1 && actQ.data.byType.review === 1 && actQ.data.byType.screenshot === 1
        && actQ.data.latest[0].appid === '730',
        JSON.stringify(actQ.data).slice(0, 240));
    check('saf: activity cacheAgeMinutes ~30min', actQ.data.cacheAgeMinutes >= 28 && actQ.data.cacheAgeMinutes <= 32,
        'age=' + actQ.data.cacheAgeMinutes);

    // (34) 两个库互不串扰（per-plugin idb.name 路由正确）
    const crossRead = await rpc('readPluginCache', { plugin: 'saf', mode: 'query', key: 'act_' });
    check('saf: reads own IDB only (fcount not visible)',
        crossRead.success === true && crossRead.data.matchedKeys.length === 1
        && !crossRead.data.matchedKeys.includes('fcount'));
    const sacList = await rpc('readPluginCache', { plugin: 'sac', mode: 'list' });
    check('saf/sac: separate key sets',
        sacList.data.declaredKeys.some(k => k.key === 'fcount' && k.present)
        && sacList.data.declaredKeys.some(k => k.key === 'snaps' && k.present),
        JSON.stringify(sacList.data.declaredKeys.map(k => [k.key, k.present])));

    // (35) 裸值不经信封解包（对照组：SBC 是信封，这里是裸值）
    check('sac: bare payload NOT unwrapped (updatedAt stays visible at top level)',
        roQ.data.cacheAgeMinutes != null && sacList.data.storage === 'IndexedDB:steam_social_db/kv',
        'storage=' + sacList.data.storage);

    // (36) 只读红线
    const socialBefore = JSON.stringify(Array.from(idbData.get(SOCIAL).entries()).map(([s, m]) => [s, Array.from(m.keys())]));
    const actBefore = JSON.stringify(Array.from(idbData.get(ACT).entries()).map(([s, m]) => [s, Array.from(m.keys())]));
    await rpc('readPluginCache', { plugin: 'sac', mode: 'query', key: 'fcount' });
    await rpc('readPluginCache', { plugin: 'saf', mode: 'query', key: 'act_76561198000000001' });
    check('sac/saf: read-only guarantee',
        JSON.stringify(Array.from(idbData.get(SOCIAL).entries()).map(([s, m]) => [s, Array.from(m.keys())])) === socialBefore
        && JSON.stringify(Array.from(idbData.get(ACT).entries()).map(([s, m]) => [s, Array.from(m.keys())])) === actBefore);

    // ═══ v2.0.0 已移除：插件版本清单 / 共享宿主注册 ═══
    console.log('\n── v2.0.0 版本清单与共享宿主已移除 ──');
    check('getInstalledPlugins 工具已移除', !api.ToolRegistry.get('getInstalledPlugins'));
    check('主脚本不再注册共享宿主', src.indexOf('registerPlugin') < 0 && src.indexOf('__PLUGIN_HOST__') < 0);
    check('主脚本不再读取版本契约', src.indexOf('plugin-contract.json') < 0 && src.indexOf('PC_CONTRACT') < 0);

    // ═══ v1.31.0 sfd_level_cache 等级映射 digest 修复 ═══
    // 实测翻车场景：{steamId→level} 对象映射错用数组 digest → 只吐键名列表，
    // 「好友谁等级超过 200」拿着 162 条数据答不出来。修复后 query 应直接出降序名单+分桶。
    console.log('\n── v1.31.0 sfd 等级映射 digest ──');
    {
        const savedDom4 = sandbox.location.hostname;
        sandbox.location.hostname = 'steamcommunity.com';   // sfd 属 community 域
        idbSeed('sfd_storage', 'kv', 'sfd_level_cache', {
            '76561190000000001': 305,
            '76561190000000002': 42,
            '76561190000000003': 213,
            '76561190000000004': 88,
            '76561190000000005': 260,
        });
        const lv = await rpc('readPluginCache', { plugin: 'sfd', mode: 'query', key: 'sfd_level_cache', topN: 3 });
        const lvData = lv && lv.data;
        check('sfd_level_cache query 出等级映射（不再是键名列表）',
            lv && lv.success === true && lvData && lvData.kind === 'friendLevels' && lvData.total === 5,
            JSON.stringify(lvData).slice(0, 200));
        check('等级降序 + topN 截取 + maxLevel',
            lvData.maxLevel === 305 && lvData.top.length === 3
            && lvData.top[0].level === 305 && lvData.top[0].steamId === '76561190000000001'
            && lvData.top[2].level === 213,
            JSON.stringify(lvData.top));
        check('levelBuckets 分桶（50+/100+/200+/300+）',
            lvData.levelBuckets && lvData.levelBuckets['300+'] === 1
            && lvData.levelBuckets['200+'] === 3 && lvData.levelBuckets['100+'] === 3
            && lvData.levelBuckets['50+'] === 4,
            JSON.stringify(lvData.levelBuckets));
        check('工具描述含好友等级意图路由（首选 sbc 排行榜）',
            src.includes('「好友谁等级高/等级超过 X 级/等级排行」类问题首选它'), '');
        sandbox.location.hostname = savedDom4;
    }

    // ═══ v1.25.0 数据源授权闸门 ═══
    console.log('\n── v1.25.0 数据源授权 ──');
    // ① 默认全开（未在 sources 里显式关掉的 = 允许）
    const beforeAuth = store.get('sa_data_source_auth');
    store.delete('sa_data_source_auth');
    const defaultOn = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games' });
    check('授权默认全开（未显式配置即可读）',
        defaultOn.success === true || (defaultOn.error && !defaultOn.needAuth),
        JSON.stringify(defaultOn).slice(0, 160));

    // ② 显式关闭 → 闸门拦截，返回 needAuth（而不是静默空）
    store.set('sa_data_source_auth', JSON.stringify({ v: 1, sources: { sglv: false } }));
    const blocked = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games' });
    check('授权关闭后 readPluginCache 被拦截',
        blocked.success === false && blocked.needAuth === true && blocked.plugin === 'sglv',
        JSON.stringify(blocked).slice(0, 200));
    check('拦截时给出可操作的引导（提示去设置开启）',
        /未授权/.test(blocked.error || '') && /设置/.test(blocked.error || ''),
        blocked.error);

    // ③ 其他插件不受影响（逐插件授权）
    const other = await rpc('readPluginCache', { plugin: 'sfd', mode: 'list' });
    check('关闭 A 不影响 B（逐插件授权）',
        !(other && other.needAuth === true),
        JSON.stringify(other).slice(0, 160));

    // ④ 恢复
    if (beforeAuth === undefined) store.delete('sa_data_source_auth');
    else store.set('sa_data_source_auth', beforeAuth);

    // ═══ v1.25.0 数据源授权 UI ═══
    // ⚠️ 不做「实际渲染」断言：测试用的 DOM stub 无法完整渲染设置弹窗
    //    （既有的 buildGlobalPane/buildAiPane 的 querySelector(...).addEventListener
    //      在 stub 下就会 null 报错 —— 这是 harness 的既有限制，非本次回归）。
    //    故改为源码哨兵 + 上面的授权功能测试（真跑逻辑）。
    console.log('\n── v1.25.0 数据源授权 UI ──');
    check('设置页模板含「数据源」pane 容器',
        src.indexOf('data-pane="sources"') >= 0 && src.indexOf('id="sa-pane-sources"') >= 0, '');
    check('设置页导航含「数据源」页签',
        /key:\s*'sources',\s*label:\s*'数据源'/.test(src), '');
    check('buildSourcesPane 已接入设置初始化',
        /buildSourcesPane\(\);/.test(src), '');
    check('授权 UI 按本地缓存注册表渲染（不再有版本/装齐检查）',
        src.indexOf('PLUGIN_CACHE_REGISTRY') >= 0
        && src.indexOf('sa-src-switch') >= 0
        && src.indexOf('sa-src-all-on') >= 0
        && src.indexOf('套件完整性') < 0
        && src.indexOf('版本过旧') < 0, '');

    // ═══ v1.26.0 HLTB 索引 + getStoryData ═══
    console.log('\n── v1.26.0 getStoryData（HLTB 索引 + SCI）──');
    // 前面的用例把 hostname 切到 community 过；库模式需要 store 域（SGLV 缓存落 store 域）
    sandbox.location.hostname = 'store.steampowered.com';
    const story1 = await rpc('getStoryData', { appids: [730, 570, 999999] });
    check('getStoryData: appid 模式命中并给出年份/主线时长',
        story1.success === true && story1.data.mode === 'appids'
        && story1.data.matched === 2 && story1.data.rows.length === 3,
        JSON.stringify(story1).slice(0, 240));
    const r730 = (story1.data.rows || []).find((r) => r.appid === 730);
    check('getStoryData: 主线时长与发行年份正确（分片键 appid>>1 命中）',
        r730 && r730.storyHours === 30.5 && r730.year === 2012 && r730.era === '04-14',
        JSON.stringify(r730));
    const rMiss = (story1.data.rows || []).find((r) => r.appid === 999999);
    check('getStoryData: 未命中 = null（不是 0 小时）',
        rMiss && rMiss.storyHours === null && rMiss.year === null,
        JSON.stringify(rMiss));
    check('getStoryData: 未命中时明确说明「无记录 ≠ 0 小时」',
        /无记录|不等于 0/.test(story1.data.note || ''), story1.data.note);

    const story400 = await rpc('getStoryData', { appids: [400] });
    const r400 = (story400.data.rows || [])[0];
    check('getStoryData: 主线时长精度未被 Float32 截断（3.12 保持 3.12）',
        r400 && r400.storyHours === 3.12, JSON.stringify(r400));

    // 库模式：重新播种 SGLV 缓存（前面的兼容用例已覆盖过这个键）
    //   730 → 12000 分 = 200h ÷ 30.5h = 6.56 → 自由漫游
    //   570 →    0 分 =   0h ÷   60h = 0.00 → 序章搁浅
    //   440 →  300 分 =   5h ÷  8.5h = 0.59 → 剧情未竟
    idbSeed('sglv_kv', 'kv', 'sglv_cached_games', [
        { appid: 730, name: 'Counter-Strike 2', playtime_forever: 12000, rtime_last_played: 1792000000 },
        { appid: 570, name: 'Dota 2', playtime_forever: 0, rtime_last_played: 0 },
        { appid: 440, name: 'Team Fortress 2', playtime_forever: 300, rtime_last_played: 1790000000 },
    ]);
    const story2 = await rpc('getStoryData', { sort: 'story' });
    check('getStoryData: 库模式 join 出 SCI',
        story2.success === true && story2.data.mode === 'library'
        && story2.data.totalGames === 3 && story2.data.matched === 3,
        JSON.stringify(story2.data).slice(0, 240));
    const sciRows = story2.data.rows || [];
    const csRow = sciRows.find((r) => r.appid === 730);
    check('getStoryData: SCI = 游玩小时 / 主线小时（12000 分 = 200h ÷ 30.5h）',
        csRow && Math.abs(csRow.sci - (200 / 30.5)) < 0.01 && csRow.sciLabel === '自由漫游',
        JSON.stringify(csRow));
    const tfRow = sciRows.find((r) => r.appid === 440);
    check('getStoryData: SCI 分档正确（300 分 = 5h ÷ 8.5h = 0.59 → 剧情未竟）',
        tfRow && Math.abs(tfRow.sci - (5 / 8.5)) < 0.01 && tfRow.sciLabel === '剧情未竟',
        JSON.stringify(tfRow));
    const dotaRow = sciRows.find((r) => r.appid === 570);
    check('getStoryData: 一分钟没玩 → SCI=0 → 序章搁浅',
        dotaRow && dotaRow.sci === 0 && dotaRow.sciLabel === '序章搁浅',
        JSON.stringify(dotaRow));
    check('getStoryData: 排序按主线时长降序',
        sciRows.length === 3 && sciRows[0].storyHours >= sciRows[1].storyHours
        && sciRows[1].storyHours >= sciRows[2].storyHours,
        JSON.stringify(sciRows.map((r) => r.storyHours)));
    check('getStoryData: 年代分布带人口参考对照（防止只给偏新的单边分布）',
        story2.data.eraDist && story2.data.eraReference && /偏新/.test(story2.data.eraCaveat || ''),
        JSON.stringify({ eraDist: story2.data.eraDist, ref: !!story2.data.eraReference }));
    check('getStoryData: SCI 分档分布字段齐全（1 搁浅 / 1 未竟 / 1 漫游）',
        story2.data.sciDist && story2.data.sciDist.stalled === 1
        && story2.data.sciDist.unfinished === 1 && story2.data.sciDist.free === 1
        && story2.data.sciDist.done === 0,
        JSON.stringify(story2.data.sciDist));

    // SGLV 现行缓存字段是 playtime / lastPlayed，不是 Steam API 的 playtime_forever。
    // 只认后者时，整库 SCI 会被算成 0（序章搁浅），单款查询的 playtimeHours 也是 null。
    idbSeed('sglv_kv', 'kv', 'sglv_cached_games', [
        { appid: 730, name: 'Counter-Strike 2', playtime: 12000, lastPlayed: 1792000000 },
        { appid: 570, name: 'Dota 2', playtime: 0, lastPlayed: 0 },
        { appid: 440, name: 'Team Fortress 2', playtime: 300, lastPlayed: 1790000000 },
    ]);
    const storyAlias = await rpc('getStoryData', { appids: [730, 999999] });
    const alias730 = (storyAlias.data.rows || []).find((r) => r.appid === 730);
    const aliasMiss = (storyAlias.data.rows || []).find((r) => r.appid === 999999);
    check('getStoryData: 单款查询读 SGLV 的 playtime 字段并算出 SCI',
        storyAlias.success === true && alias730 && alias730.inLibrary === true
        && alias730.playtimeHours === 200 && alias730.name === 'Counter-Strike 2'
        && Math.abs(alias730.sci - (200 / 30.5)) < 0.01 && alias730.sciLabel === '自由漫游',
        JSON.stringify(alias730));
    check('getStoryData: 不在游戏库的 appid 游玩时长是 null，不是 0',
        aliasMiss && aliasMiss.inLibrary === false && aliasMiss.playtimeHours === null && aliasMiss.sci === null,
        JSON.stringify(aliasMiss));
    const storyLibAlias = await rpc('getStoryData', { sort: 'playtime', topN: 3 });
    const libAlias730 = (storyLibAlias.data.rows || []).find((r) => r.appid === 730);
    check('getStoryData: 库模式同样认 playtime 字段，不会把整库判成序章搁浅',
        libAlias730 && libAlias730.playtimeHours === 200 && libAlias730.sciLabel === '自由漫游'
        && storyLibAlias.data.sciDist && storyLibAlias.data.sciDist.free === 1
        && storyLibAlias.data.sciDist.stalled === 1,
        JSON.stringify({ row: libAlias730, dist: storyLibAlias.data.sciDist }));
    const digestAlias = await rpc('readPluginCache', { plugin: 'sglv', mode: 'query', key: 'sglv_cached_games', topN: 1 });
    check('readPluginCache: 游戏库摘要认 SGLV playtime 字段',
        digestAlias.success === true && digestAlias.data.topGames
        && digestAlias.data.topGames[0].appid === 730 && digestAlias.data.topGames[0].playtimeHours === 200
        && digestAlias.data.topGames[0].lastPlayed === 1792000000,
        JSON.stringify(digestAlias.data && digestAlias.data.topGames));

    // 授权闸门：关闭 sglv 授权后库模式被拦
    const authBefore = store.get('sa_data_source_auth');
    store.set('sa_data_source_auth', JSON.stringify({ v: 1, sources: { sglv: false } }));
    const storyBlocked = await rpc('getStoryData', {});
    check('getStoryData: 库模式受数据源授权闸门约束',
        storyBlocked.success === false && storyBlocked.needAuth === true,
        JSON.stringify(storyBlocked).slice(0, 200));
    if (authBefore === undefined) store.delete('sa_data_source_auth');
    else store.set('sa_data_source_auth', authBefore);

    // ═══ v1.43.0 多模态图片输入（OpenAI 兼容 / OCI）═══
    console.log('\n── v1.43.0 多模态图片输入 ──');
    {
        const VS = api.VisionSupport;

        // (1) 视觉能力判定：只拦「确定不支持」的，放行「无法确定」的
        check('vision: deepseek-flash 预设标记为支持视觉',
            VS.supportsVision('deepseek-flash', 'deepseek').ok === true
            && VS.supportsVision('deepseek-flash', 'deepseek').reason === 'preset',
            JSON.stringify(VS.supportsVision('deepseek-flash', 'deepseek')));
        check('vision: deepseek-v4-pro 判定为不支持（官方 input_modalities 只有 text）',
            VS.supportsVision('deepseek-v4-pro', 'deepseek').ok === false,
            JSON.stringify(VS.supportsVision('deepseek-v4-pro', 'deepseek')));
        check('vision: gpt-4o 支持视觉',
            VS.supportsVision('gpt-4o', 'openai').ok === true);
        check('vision: 未知模型放行（交给 API 裁决，不误拦截用户）',
            VS.supportsVision('some-unknown-model', 'custom').ok === true
            && VS.supportsVision('some-unknown-model', 'custom').reason === 'unknown');
        check('vision: 启发式放行 qwen-vl-max',
            VS.supportsVision('qwen-vl-max', 'custom').ok === true);

        // (2) content block 构建：OpenAI 兼容格式
        const blocks = VS.buildBlocks([
            { kind: 'inline', dataUrl: 'data:image/jpeg;base64,AAAA' },
            { kind: 'url', url: 'https://cdn.example.test/a.png' },
        ], 'auto');
        check('vision: buildBlocks 输出 image_url 块',
            blocks.length === 2
            && blocks[0].type === 'image_url'
            && blocks[0].image_url.url === 'data:image/jpeg;base64,AAAA'
            && blocks[1].image_url.url === 'https://cdn.example.test/a.png',
            JSON.stringify(blocks));
        check('vision: detail=auto 时不下发 detail 字段（部分厂商对未知字段 400）',
            blocks.every(b => b.image_url.detail === undefined),
            JSON.stringify(blocks.map(b => b.image_url.detail)));
        const lowBlocks = VS.buildBlocks([{ kind: 'inline', dataUrl: 'data:image/jpeg;base64,AAAA' }], 'low');
        check('vision: detail=low 时下发 detail',
            lowBlocks[0].image_url.detail === 'low');
        check('vision: 空图列表产出空 blocks',
            VS.buildBlocks([], 'auto').length === 0 && VS.buildBlocks(null, 'auto').length === 0);

        // (3) 链接通道校验
        const urlImg = VS.processUrl('https://cdn.akamai.steamstatic.com/steam/apps/730/header.jpg');
        check('vision: 合法图片链接被接受',
            urlImg.kind === 'url' && urlImg.url.indexOf('steamstatic.com') > 0 && urlImg.thumb === '',
            JSON.stringify(urlImg));
        let urlErr = '';
        try { VS.processUrl('ftp://x.test/a.png'); } catch (e) { urlErr = e.message; }
        check('vision: 非 http(s) 链接被拒', /http/.test(urlErr), urlErr);
        urlErr = '';
        try { VS.processUrl('https://x.test/' + 'a'.repeat(9000)); } catch (e) { urlErr = e.message; }
        check('vision: 超长链接被拒（服务端上限 8192 字符）', /过长/.test(urlErr), urlErr);

        // (4) 落盘白名单：只允许图片 base64，且限长
        check('vision: safeDataUrl 接受合法 png',
            VS.safeDataUrl('data:image/png;base64,AAAA') === 'data:image/png;base64,AAAA');
        check('vision: safeDataUrl 拒绝 javascript: 伪协议',
            VS.safeDataUrl('javascript:alert(1)') === '');
        check('vision: safeDataUrl 拒绝非图片 data URL',
            VS.safeDataUrl('data:text/html;base64,PHNjcmlwdD4=') === '');
        check('vision: safeDataUrl 拒绝超长 data URL',
            VS.safeDataUrl('data:image/png;base64,' + 'A'.repeat(500 * 1024)) === '');

        // (5) 落盘瘦身：历史只存缩略图，绝不存 base64 全量
        const storedOne = VS.toStored({ kind: 'inline', dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(1000), thumb: 'data:image/jpeg;base64,BBBB', name: 'a.jpg', w: 100, h: 80 });
        check('vision: toStored 不保留 base64 全量',
            storedOne.thumb === 'data:image/jpeg;base64,BBBB'
            && !JSON.stringify(storedOne).includes('A'.repeat(100)),
            JSON.stringify(storedOne));
        check('vision: toStored 链接图保留 url',
            VS.toStored({ kind: 'url', url: 'https://x.test/a.png', name: 'x' }).url === 'https://x.test/a.png');

        // (6) 单条消息的缩略图预算：超预算的丢掉缩略图，不撑爆 GM 存储
        const bigThumb = 'data:image/jpeg;base64,' + 'A'.repeat(40 * 1024);
        const storedList = VS.toStoredList([
            { kind: 'inline', dataUrl: 'd', thumb: bigThumb, name: '1' },
            { kind: 'inline', dataUrl: 'd', thumb: bigThumb, name: '2' },
        ]);
        check('vision: 缩略图预算生效（第二条被裁掉）',
            storedList[0].thumb.length > 0 && storedList[1].thumb === '',
            storedList.map(s => s.thumb.length).join(','));

        // (7) 图片 token 估算：按服务端规则每图上限 1024
        check('vision: 图片 token 按 1024/张 估算',
            VS.estimateTokens(3) === 3072 && VS.estimateTokens(0) === 0);

        // (7b) token 估算必须剔除 base64（否则一张图被算成几万 token）
        const b64Len = 'A'.repeat(200000);
        const stripped = api.stripImageDataUrls('前缀 data:image/jpeg;base64,' + b64Len + ' 后缀');
        check('vision: token 估算剔除 base64（20 万字符 → 不计入）',
            stripped.length < 50 && stripped.includes('[image]'),
            'len=' + stripped.length);

        // (8) 端到端：请求体里必须真的出现 image_url 块（不是只改了提示词）
        const imgDataUrl = 'data:image/jpeg;base64,' + 'A'.repeat(64);
        aiQueue.length = 0;
        aiBodies.length = 0;
        aiQueue.push((opts) => {
            opts.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: '这是一只猫。' } }] }) });
        });
        const vres = await api.runAgentLoop(
            '这只猫是什么品种？', [], 'agent_steam_general', () => {}, () => {},
            [{ id: 'v1', kind: 'inline', dataUrl: imgDataUrl, thumb: '', name: 'cat.jpg', w: 800, h: 600 }]
        );
        const vbody = aiBodies[0] || {};
        const vuser = (vbody.messages || []).find(m => m.role === 'user');
        check('vision: 请求体 user 消息是内容块数组',
            Array.isArray(vuser?.content) && vuser.content[0]?.type === 'text',
            JSON.stringify(vbody.messages?.[1]?.content).slice(0, 160));
        check('vision: 请求体带 image_url 块（base64 内联）',
            Array.isArray(vuser?.content)
            && vuser.content.some(c => c.type === 'image_url' && c.image_url?.url === imgDataUrl),
            JSON.stringify(vuser?.content?.map(c => c.type)));
        check('vision: 提示词里说明本轮附图（模型知道有图）',
            String(vuser?.content?.[0]?.text || '').includes('附加了 1 张图片'),
            String(vuser?.content?.[0]?.text || '').match(/附加了.{0,12}/)?.[0] || '');
        check('vision: 图片模式不影响正常回答', vres.completed === true && /猫/.test(vres.response), vres.response);

        // (9) URL 通道：服务端直取，零上传字节
        aiQueue.length = 0;
        aiBodies.length = 0;
        aiQueue.push((opts) => {
            opts.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: '看到了商店头图。' } }] }) });
        });
        await api.runAgentLoop(
            '这个游戏的头图是什么风格？', [], 'agent_steam_general', () => {}, () => {},
            [{ id: 'v2', kind: 'url', url: 'https://cdn.akamai.steamstatic.com/steam/apps/730/header.jpg', name: 'cdn' }]
        );
        const vbody2 = aiBodies[0] || {};
        const vuser2 = (vbody2.messages || []).find(m => m.role === 'user');
        check('vision: 链接图以 http(s) 直接下发',
            Array.isArray(vuser2?.content)
            && vuser2.content.some(c => c.type === 'image_url'
                && c.image_url?.url === 'https://cdn.akamai.steamstatic.com/steam/apps/730/header.jpg'),
            JSON.stringify(vuser2?.content?.map(c => c.image_url?.url || c.type)));

        // (10) 多轮迭代：每一轮都必须带图（无状态 API 少了就失明）
        aiQueue.length = 0;
        aiBodies.length = 0;
        aiQueue.push((opts) => {
            opts.onload({ status: 200, responseText: JSON.stringify({
                choices: [{ message: { content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'searchGames', arguments: '{"query":"dota"}' } }] } }]
            }) });
        });
        aiQueue.push((opts) => {
            opts.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: '综合图片与检索结果，这是 Dota 2。' } }] }) });
        });
        await api.runAgentLoop(
            '图里这个游戏值得买吗', [], 'agent_steam_general', () => {}, () => {},
            [{ id: 'v3', kind: 'inline', dataUrl: imgDataUrl, thumb: '', name: 'cat.jpg', w: 800, h: 600 }]
        );
        check('vision: 多轮迭代每轮都带图',
            aiBodies.length >= 2 && aiBodies.every(b => {
                const u = (b.messages || []).find(m => m.role === 'user');
                return Array.isArray(u?.content) && u.content.some(c => c.type === 'image_url');
            }),
            'bodies=' + aiBodies.length);

        // (11) 细节档位持久化
        api.setVisionDetail('low');
        check('vision: detail=low 可持久化并读回', api.getVisionDetail() === 'low');
        api.setVisionDetail('auto');
        check('vision: detail 可切回 auto', api.getVisionDetail() === 'auto');

        // (12) 失效模型 id 迁移
        const mm = api.ModelManager;
        const migModels = mm.getModels();
        check('vision: 失效模型 id 迁移表存在（deepseek-v4-flash → deepseek-flash）',
            migModels.every(m => m.model !== 'deepseek-v4-flash'),
            JSON.stringify(migModels.map(m => m.model)));

        // (13) 源码哨兵：图片入口与协议形状真的接上了
        check('vision: 输入区有图片按钮 / 附件条 / 文件选择器',
            src.indexOf('id="sa-img-btn"') >= 0
            && src.indexOf('id="sa-attachments"') >= 0
            && src.indexOf('id="sa-img-input"') >= 0, '');
        check('vision: 拖拽与粘贴通道已绑定',
            /addEventListener\('drop'/.test(src) && /addEventListener\('paste'/.test(src), '');

        // (14) 模型拒绝图片时给出可操作提示（而不是甩 400 原文）
        const vHint = api.explainVisionError(new Error('HTTP 400: model does not support image input'), 1);
        check('vision: 模型拒绝图片 → 提示切换到支持视觉的模型',
            !!vHint && /支持视觉/.test(vHint) && /deepseek-flash/.test(vHint),
            String(vHint));
        check('vision: 非图片相关错误不误报',
            api.explainVisionError(new Error('HTTP 429: rate limited'), 1) === null);
        check('vision: 无图时不做图片归因',
            api.explainVisionError(new Error('model does not support image input'), 0) === null);
    }

    // ═══ v2.0.0 已移除：data-hub 查询 / 登录 / PAT ═══
    console.log('\n── v2.0.0 data-hub 工具已移除 ──');
    check('searchLocalDb / listHubViews / runHubSql 均已移除',
        !api.ToolRegistry.get('searchLocalDb')
        && !api.ToolRegistry.get('listHubViews')
        && !api.ToolRegistry.get('runHubSql'));
    check('LLM 工具面不再出现 data-hub 工具',
        !api.ToolRegistry.toOpenAITools().some(t => /Hub|LocalDb/.test(t.function.name)),
        api.ToolRegistry.toOpenAITools().map(t => t.function.name).join(','));
    check('写端点白名单与 PAT 请求链路已移除',
        typeof api.pcHubPatRequest === 'undefined' && typeof api.pcHubRouteAllowed === 'undefined');
    const mainScriptText = fs.readFileSync(path.join(__dirname, '../steam-ai-agent.user.js'), 'utf8');
    check('主脚本不预置 hub 默认地址或 hub-endpoint 配置文件引用',
        !/hub\.leansoftx\.com|hub-endpoint\.json/.test(mainScriptText));

    // ═══ v2.0.0 readSkill（CDN 副本 → 内置索引）═══
    console.log('\n── v2.0.0 技能库（不再依赖 data-hub）──');
    skillsResourceText = skillsJsonSrc;

    // (1) 列出全部（来源 = CDN @resource）
    const skList = await rpc('readSkill', {});
    check('readSkill: 不传 name → 列出全部技能（来源 cdn）',
        skList.success === true && skList.data.source === 'cdn'
        && skList.data.skills.length === 1 && skList.data.skills[0].id === 'hub-skill',
        JSON.stringify(skList).slice(0, 200));

    // (2) 读全文
    const skFull = await rpc('readSkill', { name: 'hub-skill' });
    check('readSkill: 读全文取到正文',
        skFull.success === true && typeof skFull.data.content === 'string'
        && skFull.data.content.indexOf('何时用') >= 0 && skFull.data.sections.length === 12,
        JSON.stringify(skFull).slice(0, 220));

    // (3) 读单个小节
    const skSec = await rpc('readSkill', { name: 'hub-skill', section: '何时用' });
    check('readSkill: 读单个小节',
        skSec.success === true && skSec.data.sectionTitle === '何时用'
        && /本地库/.test(skSec.data.content || ''),
        JSON.stringify(skSec).slice(0, 200));

    // (4) 全文检索
    const skSearch = await rpc('readSkill', { query: '先探规模' });
    check('readSkill: 全文检索命中片段',
        skSearch.success === true && skSearch.data.hits.length >= 1,
        JSON.stringify(skSearch).slice(0, 200));

    // (5) 技能不存在
    const skMiss = await rpc('readSkill', { name: 'nope' });
    check('readSkill: 技能不存在时返回可用列表',
        skMiss.success === false && /不存在/.test(skMiss.error || '')
        && Array.isArray(skMiss.data.available), skMiss.error);

    // (6) 超长正文按预算截断并明说
    const skCdn = await rpc('readSkill', { name: 'hub-skill', force: true });
    check('readSkill: 超长正文按预算截断并明说（不假装读全了）',
        skCdn.success === true && skCdn.data.source === 'cdn'
        && skCdn.data.truncated === true
        && skCdn.data.contentChars > skCdn.data.content.length
        && skCdn.data.content.length <= 6000
        && /截断/.test(skCdn.data.hint || '')
        && Array.isArray(skCdn.data.sections) && skCdn.data.sections.length > 1,
        JSON.stringify({ t: skCdn.data.truncated, len: (skCdn.data.content || '').length, total: skCdn.data.contentChars }));

    // (7) CDN 不可用 → 内置最小索引
    skillsResourceText = null;
    const skFb = await rpc('readSkill', { force: true });
    check('readSkill: CDN 不可用时降级到内置最小索引（仍能列出技能）',
        skFb.success === true && skFb.data.source === 'fallback' && skFb.data.skills.length === 1,
        JSON.stringify(skFb).slice(0, 200));
    check('降级技能指向本地缓存而非 data-hub',
        skFb.data.skills[0].id === 'local-cache' && !/data-hub/.test(JSON.stringify(skFb.data.skills[0])));
    const skFbRead = await rpc('readSkill', { name: 'local-cache', force: true });
    check('readSkill: 降级索引态读正文给出明确说明（不返回空白冒充成功）',
        skFbRead.success === false && /正文暂时取不到/.test(skFbRead.error || ''),
        skFbRead.error);
    skillsResourceText = skillsJsonSrc;

    // ═══ v2.0.0 已移除：画像 / 结论回灌 / 时长上报 ═══
    console.log('\n── v2.0.0 数据回流工具已移除 ──');
    check('localDbProfile / pushInsight / pushObservation 均已移除',
        !api.ToolRegistry.get('localDbProfile')
        && !api.ToolRegistry.get('pushInsight')
        && !api.ToolRegistry.get('pushObservation'));

    // ═══ v1.26.0 AI 搜索浮窗库 ═══
    // ⚠️ 不做「实际渲染」断言：测试 DOM stub 的 querySelector 恒返回 null，
    //    渲染浮窗会 null 报错（与设置 pane 同样的 harness 限制）。
    //    故：库逻辑真跑 + 主脚本接入走源码哨兵。
    console.log('\n── v1.26.0 AI 搜索浮窗（saa-search.lib.js）──');
    const SS = sandbox.SAASearch;
    check('搜索库已加载并导出 API',
        !!SS && SS.VERSION === '1.1.0' && typeof SS.search === 'function'
        && typeof SS.openWindow === 'function' && typeof SS.setProviders === 'function',
        'VERSION=' + (SS && SS.VERSION));
    check('搜索库：关键字切分（多词 / 空白）',
        SS.splitQuery('Portal 传送门').length === 2 && SS.splitQuery('   ').length === 0, '');
    check('搜索库：匹配忽略大小写，多词需全部命中',
        SS.matchTokens('Portal 2', ['portal']) === true
        && SS.matchTokens('Portal 2', ['portal', '2']) === true
        && SS.matchTokens('Portal 2', ['portal', 'halo']) === false, '');
    const hostProviders = Object.assign({}, SS.providers);
    check('主脚本已向搜索库注入两个数据源 provider（游戏库 + 新闻）',
        typeof hostProviders.getLibrary === 'function' && typeof hostProviders.getNews === 'function', '');

    SS.setProviders({
        getLibrary: async () => [
            { appid: 730, name: 'Counter-Strike 2', playtime_forever: 12000, year: 2012, storyHours: 30.5 },
            { appid: 570, name: 'Dota 2', playtime_forever: 0, year: 2013, storyHours: 60 },
            { appid: 620, name: 'Portal 2', playtime_forever: 0, year: 2011, storyHours: 6.5 },
        ],
        getNews: async () => [
            { title: 'Portal 3 公布新情报', url: 'https://example.test/p3', source: '机核' },
            { title: 'Dota 2 更新', url: 'https://example.test/d2', source: '3DM' },
        ],
    });
    const ss1 = await SS.search('portal');
    check('搜索库：游戏库与新闻分组各自命中',
        ss1.library.items.length === 1 && ss1.library.items[0].appid === 620
        && ss1.news.items.length === 1 && /Portal 3/.test(ss1.news.items[0].title),
        JSON.stringify(ss1).slice(0, 240));
    const ss2 = await SS.search('dota');
    check('搜索库：跨源命中（游戏库 + 新闻各一条）',
        ss2.library.items.length === 1 && ss2.library.items[0].appid === 570
        && ss2.news.items.length === 1, JSON.stringify(ss2).slice(0, 240));
    const ss5 = await SS.search('portal 3');
    check('搜索库：多词需全部命中（portal 命中但 "portal 3" 不命中游戏库）',
        ss5.library.items.length === 0 && ss5.news.items.length === 1,
        JSON.stringify(ss5).slice(0, 200));
    const ss3 = await SS.search('zzzz');
    check('搜索库：无命中时两组都为空（不编造）',
        ss3.library.items.length === 0 && ss3.news.items.length === 0, JSON.stringify(ss3).slice(0, 160));
    const ss4 = await SS.search('');
    check('搜索库：空查询直接返回空结果（不触发数据源）',
        ss4.library.items.length === 0 && ss4.news.items.length === 0, '');

    // 主脚本接入的源码哨兵
    check('主脚本已挂搜索入口按钮（面板头部，热点按钮左侧）',
        src.indexOf('id="sa-btn-search"') >= 0 && /sa-btn-search/.test(src), '');
    check('搜索库缺失时优雅降级（有 warn 兜底、不挂按钮）',
        /未加载搜索浮窗库/.test(src) && /searchBtnEl\.remove\(\)/.test(src), '');
    check('搜索结果可一键带进对话（用 AI 深入分析）',
        /用 AI 深入分析/.test(searchLibSrc) && /onAnalyze/.test(src), '');

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
