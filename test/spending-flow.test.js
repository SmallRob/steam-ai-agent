/**
 * 消费数据链路回归测试（v1.34.0）。
 *
 * 背景：v1.22.0~v1.33.0 的 getSpendingHistory 请求了并不存在的
 *   GET /account/history/?ajax=1
 * Steam 只会返回整页 HTML → JSON.parse 失败 → 被误判成「未登录」，
 * 于是消费工具 100% 不可用，还会误导用户去重新登录。
 *
 * 本测试用假 Steam 响应跑真实脚本，锁住三件事：
 *   1. 首屏 GET 整页 HTML + POST /account/AjaxLoadMoreHistory/ 表单翻页能拿到全量；
 *   2. 只有被重定向到登录页才判未登录；页面结构异常不得误报；
 *   3. v2.0.0 起消费桥已随宿主移除：旧 localStorage 镜像不得再被读取/兜底；
 *   4. getSteamLoginStatus 的 true/false 判定。
 *
 * 用法：node steam-ai-agent/test/spending-flow.test.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../steam-ai-agent.user.js'), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}

function makeEl(tag) {
    const el = {
        tagName: (tag || 'div').toUpperCase(), nodeType: 1, children: [], style: {}, dataset: {}, id: '',
        classList: { _s: new Set(), add(...c) { c.forEach(x => this._s.add(x)); }, remove(...c) { c.forEach(x => this._s.delete(x)); }, toggle() {}, contains(c) { return this._s.has(c); } },
        addEventListener() {}, removeEventListener() {},
        appendChild(c) { this.children.push(c); return c; }, removeChild(c) { return c; }, remove() {},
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

function loadAgent({ ls = makeLocalStorage(), steamId = '', net } = {}) {
    const store = new Map();
    const requests = [];
    const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        setTimeout, clearTimeout, setInterval() { return 0; }, clearInterval() {},
        Date, Math, JSON, Promise, Object, Array, String, Number, Boolean, RegExp, Error,
        Map, Set, Symbol, Proxy, Reflect, parseInt, parseFloat, isNaN,
        encodeURIComponent, decodeURIComponent,
        URL, URLSearchParams, AbortController,
        MutationObserver: class { observe() {} disconnect() {} },
        navigator: { userAgent: 'node' },
        location: { href: 'https://store.steampowered.com/account/history/', hostname: 'store.steampowered.com', pathname: '/account/history/' },
        GM_info: { script: { version: '1.34.0' } },
        GM_addStyle() {},
        GM_setValue(k, v) { store.set(k, v); },
        GM_getValue(k, d) { return store.has(k) ? store.get(k) : d; },
        GM_deleteValue(k) { store.delete(k); },
        GM_xmlhttpRequest(opts) {
            requests.push({ url: opts.url, method: opts.method || 'GET', data: opts.data || '' });
            setTimeout(() => {
                try {
                    const r = net ? net(opts.url, opts.method || 'GET', opts.data || '') : null;
                    if (!r) { opts.onerror && opts.onerror(new Error('no route')); return; }
                    opts.onload({ status: r.status || 200, responseText: r.body || '', finalUrl: r.finalUrl || opts.url });
                } catch (e) { opts.onerror && opts.onerror(e); }
            }, 0);
        },
        localStorage: ls,
        __SAA_TEST_ENABLE__: true,
        g_steamID: steamId,
    };
    sandbox.document = {
        readyState: 'complete', title: '', cookie: 'sessionid=abc123',
        addEventListener() {}, removeEventListener() {},
        createElement: (t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: t }),
        querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
        contains: () => false, body: makeEl('body'), documentElement: makeEl('html'), head: makeEl('head'),
    };
    sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox;
    sandbox.globalThis = sandbox; sandbox.unsafeWindow = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox, { filename: 'steam-ai-agent.user.js' });
    return { api: sandbox.__SAA_TEST__, requests };
}

const historyRow = (dt, date, type, item, total, change, balance) => `
<tr class="wallet_table_row" data-datetime="${dt}">
<td class="wht_date">${date}</td>
<td class="wht_type"><div>${type}</div><div class="wth_payment"><div>钱包</div></div></td>
<td class="wht_items"><div>${item}</div><div>Sub</div></td>
<td class="wht_total">${total}</td>
<td class="wht_wallet_change">${change}</td>
<td class="wht_wallet_balance">${balance}</td>
</tr>`;

const FIRST_PAGE = `<html><script>g_sessionID = "sess-123"; g_historyCursor = "CUR-1";</script>
<table class="wallet_history_table"><tbody>
${historyRow(1760000000, '2026年10月16日', '购买', 'LoveChoice 拣爱', '¥6.00', '-¥6.00', '¥257.98')}
${historyRow(1759000000, '2026年10月1日', '礼物购买', 'Gift Game', '¥50.00', '-¥50.00', '¥263.98')}
</tbody></table></html>`;

const SECOND_PAGE = JSON.stringify({
    html: historyRow(1758000000, '2026年9月20日', '退款', 'Refund Game', '¥10.00', '+¥10.00', '¥273.98'),
    cursor: null,
});

const LOGIN_PAGE = { body: '<html><body><div id="login_form">登录</div></body></html>', finalUrl: 'https://store.steampowered.com/login/?redir=account%2Fhistory' };

(async () => {
    console.log('\n── v1.34.0 消费历史：真实翻页链路 ──');
    {
        const { api, requests } = loadAgent({
            steamId: '76561198142011559',
            net: (url, method) => {
                if (method === 'GET' && url.includes('/account/history/')) {
                    return { body: FIRST_PAGE, finalUrl: 'https://store.steampowered.com/account/history/?l=schinese' };
                }
                if (method === 'POST' && url.includes('/account/AjaxLoadMoreHistory/')) return { body: SECOND_PAGE };
                return null;
            },
        });
        const res = await api.ToolRegistry.execute('getSpendingHistory', { mode: 'summary' });
        check('fetch: 抓取成功', res.success === true, JSON.stringify(res).slice(0, 200));
        check('fetch: 首屏 + 翻页共 3 条', res.data && res.data.totalRows === 3, String(res.data && res.data.totalRows));
        check('fetch: source=fetch', res.data && res.data.source === 'fetch', res.data && res.data.source);
        check('fetch: 净支出 6+50-10=46', res.data && res.data.netSpend === 46, String(res.data && res.data.netSpend));
        check('fetch: 退款总额 10', res.data && res.data.refundTotal === 10, String(res.data && res.data.refundTotal));
        const post = requests.find(r => r.method === 'POST');
        check('fetch: POST 带 cursor + sessionid',
            !!post && /cursor=CUR-1/.test(post.data) && /sessionid=sess-123/.test(post.data), post && post.data);
        check('fetch: 不再请求不存在的 ?ajax=1', !requests.some(r => /ajax=1/.test(r.url)));
    }

    console.log('\n── v1.34.0 登录态判定（不得误报）──');
    {
        const { api } = loadAgent({ net: () => LOGIN_PAGE });
        const res = await api.ToolRegistry.execute('getSpendingHistory', { mode: 'summary' });
        check('登录墙: needLogin=true', res.success === false && res.needLogin === true, JSON.stringify(res).slice(0, 200));
        check('登录墙: loginState.loggedIn=false', res.loginState && res.loginState.loggedIn === false, JSON.stringify(res.loginState));
    }
    {
        const { api } = loadAgent({
            net: () => ({ body: '<html><body>系统繁忙</body></html>', finalUrl: 'https://store.steampowered.com/account/history/?l=schinese' }),
        });
        const res = await api.ToolRegistry.execute('getSpendingHistory', { mode: 'summary' });
        check('结构异常: 不得判成未登录', res.success === false && !res.needLogin, JSON.stringify(res).slice(0, 200));
        check('结构异常: loggedIn=null（无法判定）', res.loginState && res.loginState.loggedIn === null, JSON.stringify(res.loginState));
    }
    {
        const { api } = loadAgent({ steamId: '76561198142011559', net: () => null });
        const res = await api.ToolRegistry.execute('getSteamLoginStatus', {});
        check('登录工具: g_steamID 判定已登录', res.data.loggedIn === true, JSON.stringify(res.data).slice(0, 200));
        check('登录工具: 返回 SteamID', res.data.steamId === '76561198142011559', res.data.steamId);
    }
    {
        const { api } = loadAgent({ net: () => LOGIN_PAGE });
        const res = await api.ToolRegistry.execute('getSteamLoginStatus', {});
        check('登录工具: 登录墙判定未登录', res.data.loggedIn === false && res.data.verdict === '未登录', JSON.stringify(res.data).slice(0, 200));
    }

    console.log('\n── v2.0.0 消费桥已移除：旧镜像不得再被读取 ──');
    {
        // 即便 localStorage 里还留着旧版消费桥，也不得再被 getSpendingHistory 当作兜底
        const ls = makeLocalStorage();
        ls.setItem('__saa_bridge_spend__', JSON.stringify({
            v: 2, updatedAt: Date.now() - 120000, primaryCurrency: 'CNY', complete: true, totalRows: 400,
            aggregate: { netSpend: 13360.5, grossSpend: 13410.5, refundTotal: 50, categories: [], monthly: [] },
            rows: [
                { date: '2026年10月16日', ts: 1760000000000, item: 'LoveChoice', type: '购买', category: 'store', currency: 'CNY', amount: 6, total: '¥6.00', walletChange: '-¥6.00', marketCount: 1 },
            ],
        }));
        const { api, requests } = loadAgent({ ls, net: () => LOGIN_PAGE });
        const res = await api.ToolRegistry.execute('getSpendingHistory', { mode: 'summary' });
        check('消费桥: 不再兜底旧镜像（登录墙仍如实报 needLogin）',
            res.success === false && res.needLogin === true, JSON.stringify(res).slice(0, 200));
        check('消费桥: 不得把旧镜像当数据返回', !res.data, JSON.stringify(res.data));
        check('消费桥: 仍会真实请求历史页（没有直接读 localStorage 短路）',
            requests.some(r => /\/account\/history\//.test(r.url)), 'requests=' + requests.length);

        const cacheRes = await api.ToolRegistry.execute('readPluginCache', {
            plugin: 'bridge', mode: 'query', key: '__saa_bridge_spend__',
        });
        check('消费桥: readPluginCache 已不声明该键',
            cacheRes.success === false && /没有缓存键/.test(cacheRes.error || ''), JSON.stringify(cacheRes).slice(0, 200));
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
