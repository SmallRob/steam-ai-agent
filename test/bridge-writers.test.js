/**
 * 宿主插件桥（saa-bridge）写入逻辑的隔离验证。
 *
 * SGLV / FA 都是 4 万行级别的巨石脚本，无法在 node 里整体加载（强依赖 DOM）。
 * 这里把桥函数的源码片段抽出来、在最小沙箱里跑，验证三件事：
 *   1. 正常路径：GM 数据 → localStorage['__saa_bridge_*__'] 结构正确
 *   2. 降级路径：localStorage QuotaExceeded → 写最小包（rates/names=null）而非抛错
 *   3. 防抖路径：连续多次触发只落盘一次，且内容是最后一次的数据
 *
 * 用法：node steam-ai-agent/test/bridge-writers.test.js
 */
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '../..');
const SGLV = path.join(REPO, 'steam-game-library-viewer/steam-game-library-viewer.user.js');
const FA = path.join(REPO, 'steam-family-analysis/steam-family-game-analysis.user.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}

// 从宿主脚本里切出桥函数源码（起止标记与真实实现一致，避免复制粘贴漂移）
function extract(src, startMarker, endMarker) {
    const i = src.indexOf(startMarker);
    if (i < 0) throw new Error('未找到起始标记: ' + startMarker);
    const j = src.indexOf(endMarker, i);
    if (j < 0) throw new Error('未找到结束标记: ' + endMarker);
    return src.slice(i, j);
}

function makeLocalStorage(opts = {}) {
    const m = new Map();
    const quota = opts.quotaBytes ?? Infinity;
    return {
        m,
        get length() { return m.size; },
        key(i) { return Array.from(m.keys())[i] ?? null; },
        getItem: (k) => (m.has(k) ? m.get(k) : null),
        setItem(k, v) {
            // 模拟：写入超过配额即抛 QuotaExceededError
            if (String(v).length > quota) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
            m.set(k, String(v));
        },
        removeItem: (k) => m.delete(k),
    };
}

function runBridge(code, ctx) {
    // 桥实现依赖 SGLV 的 lsSet 辅助函数；FA 直接用 window.localStorage
    const lsSet = ctx.lsSet || ((k, v) => { try { ctx.localStorage.setItem(k, v); return true; } catch { return false; } });
    const wrapped = `
        const GM_getValue = arguments[0];
        const GM_setValue = arguments[1];
        const lsSet = arguments[2];
        const window = arguments[3];
        const localStorage = window.localStorage;
        const console = { log(){}, warn(){}, error(){} };
        const setTimeout = arguments[4], clearTimeout = arguments[5];
        // 切片起点上方的宿主常量（真实脚本里已定义，这里补上以还原运行期环境）
        ${ctx.consts || ''}
        ${code}
        ;return { write: typeof writeSaaBridge !== 'undefined' ? writeSaaBridge
            : (typeof writeSaaFaBridge !== 'undefined' ? writeSaaFaBridge : null),
          schedule: typeof scheduleSaaBridge !== 'undefined' ? scheduleSaaBridge
            : (typeof scheduleSaaFaBridge !== 'undefined' ? scheduleSaaFaBridge : null) };
    `;
    // eslint-disable-next-line no-new-func
    const factory = new Function(wrapped);
    return factory(ctx.GM_getValue, ctx.GM_setValue || (() => {}), lsSet, { localStorage: ctx.localStorage }, setTimeout, clearTimeout);
}

(async () => {
    // ================= SGLV 桥 =================
    const sglvSrc = fs.readFileSync(SGLV, 'utf8');
    const sglvBridge = extract(sglvSrc,
        'const SAA_BRIDGE_KEY =',
        '// 启动补调一次');
    check('extract: SGLV bridge source located', sglvBridge.includes('function writeSaaBridge'), 'len=' + sglvBridge.length);
    const SGLV_CONSTS = `const SGLV_GAME_NAME_KEY = 'sglv_game_name_cache';`;

    // (1) 正常路径
    {
        const ls = makeLocalStorage();
        const gm = new Map([
            ['sgis-rates', { USD: 7.1, EUR: 7.8, CNY: 1 }],
            ['sgis-rates-ts', Date.now() - 60000],
            ['sglv_game_name_cache', { 730: '反恐精英 2', 570: { name: 'DOTA 2' } }],
        ]);
        const ctx = { consts: SGLV_CONSTS, localStorage: ls, GM_getValue: (k, d) => (gm.has(k) ? gm.get(k) : d) };
        const fns = runBridge(sglvBridge, ctx);
        fns.write();
        const raw = ls.getItem('__saa_bridge_sglv__');
        check('sglv bridge: writes localStorage key', !!raw);
        const b = JSON.parse(raw);
        check('sglv bridge: v=1 + updatedAt', b.v === 1 && typeof b.updatedAt === 'number');
        check('sglv bridge: rates passed through', b.rates && b.rates.map.USD === 7.1 && typeof b.rates.ts === 'number',
            JSON.stringify(b.rates));
        check('sglv bridge: names normalized to string values',
            b.names && b.names['730'] === '反恐精英 2' && b.names['570'] === 'DOTA 2',
            JSON.stringify(b.names));
        check('sglv bridge: namesSkipped null when fits', b.namesSkipped === null);
    }

    // (2) 体积超限降级（names 超阈值 → namesSkipped='quota'，rates 仍保留）
    {
        const ls = makeLocalStorage();
        const bigNames = {};
        for (let i = 0; i < 60000; i++) bigNames[100000 + i] = '中文游戏名称'.repeat(6) + i;
        const gm = new Map([
            ['sgis-rates', { USD: 7.1 }],
            ['sgis-rates-ts', Date.now()],
            ['sglv_game_name_cache', bigNames],
        ]);
        const ctx = { consts: SGLV_CONSTS, localStorage: ls, GM_getValue: (k, d) => (gm.has(k) ? gm.get(k) : d) };
        const fns = runBridge(sglvBridge, ctx);
        fns.write();
        const b = JSON.parse(ls.getItem('__saa_bridge_sglv__'));
        check('sglv bridge: oversized names skipped, rates kept',
            b.names === null && b.namesSkipped === 'quota' && b.rates.map.USD === 7.1,
            JSON.stringify({ names: b.names, skipped: b.namesSkipped, rates: b.rates }));
    }

    // (3) QuotaExceeded：localStorage 拒绝写入 → 不抛错，宿主不受影响
    {
        const ls = makeLocalStorage({ quotaBytes: 50 }); // 极小配额
        const gm = new Map([
            ['sgis-rates', { USD: 7.1 }],
            ['sgis-rates-ts', Date.now()],
            ['sglv_game_name_cache', { 730: '反恐精英 2' }],
        ]);
        const ctx = { consts: SGLV_CONSTS, localStorage: ls, GM_getValue: (k, d) => (gm.has(k) ? gm.get(k) : d) };
        const fns = runBridge(sglvBridge, ctx);
        let threw = false;
        try { fns.write(); } catch { threw = true; }
        check('sglv bridge: QuotaExceeded never throws to host', threw === false);
    }

    // (4) 防抖：连续触发只落盘一次
    {
        const ls = makeLocalStorage();
        let writes = 0;
        const ctx = {
            consts: SGLV_CONSTS,
            localStorage: ls,
            GM_getValue: (k, d) => (k === 'sgis-rates' ? { USD: 7.1 } : d),
            // 统计 lsSet 实际被调用的次数
            lsSet: (k, v) => { writes++; ctx._realSet(k, v); return true; },
            _realSet: (k, v) => { try { ls.setItem(k, v); } catch {} },
        };
        const fns = runBridge(sglvBridge, ctx);
        for (let i = 0; i < 10; i++) fns.schedule();
        await new Promise(r => setTimeout(r, 2600)); // 等 2s 防抖窗口
        check('sglv bridge: debounced write landed', !!ls.getItem('__saa_bridge_sglv__'));
        check('sglv bridge: 10 triggers -> exactly 1 write', writes === 1, 'lsSet calls=' + writes);
    }

    // ================= FA 桥 =================
    const faSrc = fs.readFileSync(FA, 'utf8');
    const faBridge = extract(faSrc,
        'var SAA_FA_BRIDGE_KEY =',
        "// 启动补调一次");
    check('extract: FA bridge source located', faBridge.includes('function writeSaaFaBridge'), 'len=' + faBridge.length);
    const FA_CONSTS = `var FA_WL_DATA_KEY = 'faWishlistDataCache';`;

    // (1) 正常路径：GameList + GameInfo 完整镜像
    {
        const ls = makeLocalStorage();
        const gm = new Map([['faWishlistDataCache', {
            data: { GameList: [730, 570], GameInfo: { 730: { appid: 730, name: 'CS2', wishers: ['u1'], discountPct: 50 } } },
            updatedAt: Date.now() - 1800000,
            gid: 'FG-777',
        }]]);
        const ctx = { consts: FA_CONSTS, localStorage: ls, GM_getValue: (k) => gm.get(k) };
        const fns = runBridge(faBridge, ctx);
        fns.write();
        const b = JSON.parse(ls.getItem('__saa_bridge_fa__'));
        check('fa bridge: writes localStorage key', !!b);
        check('fa bridge: gid passthrough', b.gid === 'FG-777');
        check('fa bridge: wishlist GameList mirrored', Array.isArray(b.wishlist.GameList) && b.wishlist.GameList.length === 2);
        check('fa bridge: GameInfo mirrored', b.wishlist.GameInfo['730'].name === 'CS2');
        check('fa bridge: v=1 + updatedAt', b.v === 1 && typeof b.updatedAt === 'number');
    }

    // (2) 无数据：写 wishlist=null（AI 据此区分"桥在但无数据" vs "桥不存在"）
    {
        const ls = makeLocalStorage();
        const ctx = { consts: FA_CONSTS, localStorage: ls, GM_getValue: () => null };
        const fns = runBridge(faBridge, ctx);
        fns.write();
        const b = JSON.parse(ls.getItem('__saa_bridge_fa__'));
        check('fa bridge: null data still writes bridge with wishlist=null',
            b.v === 1 && b.wishlist === null && b.gid === null, JSON.stringify(b));
    }

    // (3) 空 GameList（数组为空）也应判为无数据
    {
        const ls = makeLocalStorage();
        const gm = new Map([['faWishlistDataCache', { data: { GameList: [], GameInfo: {} }, updatedAt: Date.now(), gid: '' }]]);
        const ctx = { consts: FA_CONSTS, localStorage: ls, GM_getValue: (k) => gm.get(k) };
        const fns = runBridge(faBridge, ctx);
        fns.write();
        const b = JSON.parse(ls.getItem('__saa_bridge_fa__'));
        check('fa bridge: empty GameList -> wishlist null', b.wishlist === null);
    }

    // (4) QuotaExceeded：退化为最小包，不抛错
    {
        const ls = makeLocalStorage({ quotaBytes: 30 });
        const gm = new Map([['faWishlistDataCache', { data: { GameList: [1, 2, 3], GameInfo: {} }, updatedAt: Date.now(), gid: 'FG-1' }]]);
        const ctx = { consts: FA_CONSTS, localStorage: ls, GM_getValue: (k) => gm.get(k) };
        const fns = runBridge(faBridge, ctx);
        let threw = false;
        try { fns.write(); } catch { threw = true; }
        check('fa bridge: QuotaExceeded never throws to host', threw === false);
    }

    // (5) 体积超限：只带 GameList + truncated 标记
    {
        const ls = makeLocalStorage();
        const gameInfo = {};
        for (let i = 0; i < 40000; i++) gameInfo[1000 + i] = { appid: 1000 + i, name: 'x'.repeat(40) };
        const gm = new Map([['faWishlistDataCache', {
            data: { GameList: Array.from({ length: 40000 }, (_, i) => 1000 + i), GameInfo: gameInfo },
            updatedAt: Date.now(), gid: 'FG-BIG',
        }]]);
        const ctx = { consts: FA_CONSTS, localStorage: ls, GM_getValue: (k) => gm.get(k) };
        const fns = runBridge(faBridge, ctx);
        fns.write();
        const b = JSON.parse(ls.getItem('__saa_bridge_fa__'));
        check('fa bridge: oversized payload degraded with truncated flag',
            b.wishlist && b.wishlist.truncated === true && Object.keys(b.wishlist.GameInfo).length === 0
            && b.wishlist.GameList.length === 40000,
            JSON.stringify({ truncated: b.wishlist && b.wishlist.truncated, gi: b.wishlist ? Object.keys(b.wishlist.GameInfo).length : null }));
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
