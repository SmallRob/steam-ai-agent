// ==UserScript==
// @name         Steam AI Agent 已移除特性归档（版本清单 / 数据中枢 / 数据回流）
// @name:en      Steam AI Agent Removed Features (Archive)
// @namespace    https://github.com/steam-card-view
// @version      1.45.0-archive
// @author       SmallRob
// @description  归档脚本：保存 Steam AI Agent v1.45.0 中被移除的「插件版本清单检查 / data-hub 登录与查询 / 数据回流（版本上报、结论回灌、时长上报、记忆同步）」实现，供回溯与按需恢复。本脚本不注入任何 Steam 页面、不执行任何逻辑。
// @match        https://example.invalid/*
// @run-at       document-idle
// @grant        none
// @noframes
// @license      MIT
// ==/UserScript==

/*
 * ⚠️ 这是**归档备份**，不是可直接安装的功能脚本。
 *
 * 为什么单独存一份：
 *   v2.0.0 起 Steam AI Agent 只保留「本地缓存读取 + Steam 公开接口」能力，
 *   移除插件版本共享检查、data-hub 登录/PAT/绑定、以及所有数据回流。
 *
 * 恢复时需要的外部依赖（原文都在主脚本里，现已不存在）：
 *   · ToolRegistry / CONFIG / gmFetch / assertSafeRequestUrl / pcHash8 / resolveSteamId
 *   · @require https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@6789435/libs/sglv-plugin-host.lib.js
 *   · @require https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@6789435/libs/saa-auth.lib.js
 *   · shared/sglv-plugin-host.lib.js 的 registerPlugin 协议
 *   · data/plugin-contract.json、data/hub-endpoint.json
 *
 * 下列代码按原文摘录，整体包在永不调用的函数里：语法可检查，但不会执行。
 */
(function () {
    'use strict';

    function __archivedRemovedFeatures() {
    // ══════════════════════════════════════════════════════════════════
    // @require · 共享宿主（原文 L47-L48）
    // ══════════════════════════════════════════════════════════════════
// 插件版本清单注册用（共享宿主 v0.3.0）—— 让 Steam AI Agent 能读到本插件版本号。
// @require https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@main/libs/sglv-plugin-host.lib.js
    // ══════════════════════════════════════════════════════════════════
    // @require · saa-auth（原文 L50-L54）
    // ══════════════════════════════════════════════════════════════════
// 认证库（默认凭据客户端：设备私钥签名 + 会话管理）—— v1.30.2 起走 @require 分发，删除内联副本。
// ⚠️ 管「设备私钥/凭据」的库必须钉 commit hash（@main 有 12h 缓存且公开仓被改无法感知）；
//    换库内容 = 改 steam-namespace libs/saa-auth.lib.js → 推送 → 把下面的 hash 换成新 commit。
//    sha384（6789435 版本）：AzlxZQoyWl+ne2TwmV76DQDYvKSzlXjcS5EBVq6C+GNBbE7b5HQj9Y9uIE+H7lZA
// @require https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@6789435/libs/saa-auth.lib.js
    // ══════════════════════════════════════════════════════════════════
    // registerPlugin 注册块（原文 L64-L80）
    // ══════════════════════════════════════════════════════════════════
    // v2.32.0 插件版本清单注册（共享宿主 v0.3.0）—— 让 Steam AI Agent 能读到本插件版本号。

    // ⚠️ 共享宿主缺失时静默跳过，绝不影响本插件主流程。

    try {

        var __PH = (typeof unsafeWindow !== 'undefined' && unsafeWindow.__PLUGIN_HOST__)

              || (typeof window !== 'undefined' && window.__PLUGIN_HOST__);

        if (__PH && typeof __PH.registerPlugin === 'function') {

            __PH.registerPlugin({ id: 'ai-agent', name: 'Steam AI Agent 对话智能体', family: 'ai' });

        }

    } catch (e) { /* ignore */ }
    // ══════════════════════════════════════════════════════════════════
    // 消费桥 digest（原文 L5689-L5770）
    // ══════════════════════════════════════════════════════════════════
    // 消费历史桥摘要（Spending 分类器 v2.3.0+ 镜像）：分类聚合 + 月度趋势 + 明细切片。
    // 口径与 getSpendingHistory 对齐：净支出 = 直购+内购+送礼−退款，**仅统计主货币行**
    // （v1.34.0 修正：旧版把外币行金额直接加进总额，跨区消费会把 CNY 总额算爆）。
    // 宿主 v2.5.0 起即使明细因 localStorage 配额被丢弃，也会写 aggregate，这里直接采纳。
    function pcSpendBridgeDigest(value, ctx) {
        if (!value || typeof value !== 'object' || value.v == null) {
            return { drifted: true, bridgeFormat: 'unknown', keys: value && typeof value === 'object' ? Object.keys(value) : null };
        }
        const rows = Array.isArray(value.rows) ? value.rows : [];
        const primary = value.primaryCurrency || null;
        const out = {
            kind: 'spendBridge',
            bridgeVersion: value.v,
            updatedAt: value.updatedAt || null,
            primaryCurrency: primary,
            complete: value.complete === true,
            rowsPresent: rows.length,
            totalRows: value.totalRows != null ? value.totalRows : rows.length,
            rowsSkipped: value.rowsSkipped || null,
            truncated: value.truncated === true,
        };
        const hostAgg = value.aggregate && typeof value.aggregate === 'object' ? value.aggregate : null;

        // 只镜像了聚合（v2.5.0 的配额降级）：聚合仍可答总额/月度，但明细与逐笔不可得
        if (!rows.length) {
            if (hostAgg) {
                out.aggregate = hostAgg;
                out.aggregateFromHost = true;
                out.note = '宿主只镜像了聚合，未镜像逐笔明细'
                    + (value.rowsSkipped === 'quota' ? '（localStorage 配额超限）' : value.rowsSkipped ? `（${value.rowsSkipped}）` : '')
                    + (out.complete ? '；页面已加载全量，聚合可直接引用' : '；页面未加载全量，聚合只覆盖已加载部分，可能低估真实总额');
                return out;
            }
            out.note = value.rowsSkipped
                ? `宿主因 localStorage 配额未镜像明细（rowsSkipped=${value.rowsSkipped}）且无聚合兜底；请改用 getSpendingHistory（v1.34.0 起会自抓并可用桥兜底）`
                : '桥已写入但暂无消费记录：Spending 分类器可能尚未在该浏览器打开 /account/history 页面并完成分析';
            return out;
        }
        if (!out.complete) {
            out.note = `仅覆盖页面已加载的 ${rows.length} 条（Steam「加载更多」未点完），月度趋势以此为口径；可请用户在消费历史页点一次「加载更多」自动级联加载全量`;
        }
        const CATS = ['store', 'ingame', 'gift', 'refund', 'convert', 'market_buy', 'market_sell'];
        const CAT_LABEL = { store: '直购', ingame: '内购', gift: '送礼', refund: '退款', convert: '充值', market_buy: '买入', market_sell: '卖出' };
        const byCat = {}, byMonth = {};
        let gross = 0, refunded = 0;
        for (const r of rows) {
            const cat = CATS.includes(r.category) ? r.category : null;
            if (!cat) continue;
            const amt = Number(r.amount) || 0;
            const cnt = Number(r.marketCount) || 1;
            // 与自抓口径一致：非主货币行只计笔数、不计金额
            const isPrimary = !primary || r.currency === primary;
            if (!byCat[cat]) byCat[cat] = { count: 0, spend: 0 };
            byCat[cat].count += cnt;
            if (isPrimary) {
                if (cat === 'store' || cat === 'ingame' || cat === 'gift') { byCat[cat].spend += amt; gross += amt; }
                else if (cat === 'refund') { byCat[cat].spend -= amt; refunded += amt; }
            }
            const month = r.ts ? new Date(r.ts).toISOString().slice(0, 7) : null;
            if (month) {
                if (!byMonth[month]) byMonth[month] = { count: 0, net: 0 };
                byMonth[month].count += cnt;
                if (!isPrimary) continue;
                if (cat === 'store' || cat === 'ingame' || cat === 'gift') byMonth[month].net += amt;
                else if (cat === 'refund') byMonth[month].net -= amt;
            }
        }
        out.aggregate = {
            netSpend: Math.round((gross - refunded) * 100) / 100,
            grossSpend: Math.round(gross * 100) / 100,
            refundTotal: Math.round(refunded * 100) / 100,
            categories: CATS.filter(c => byCat[c]).map(c => ({ id: c, label: CAT_LABEL[c], count: byCat[c].count, spend: Math.round(byCat[c].spend * 100) / 100 })),
            monthly: Object.keys(byMonth).sort().reverse().slice(0, 12).map(k => ({ month: k, count: byMonth[k].count, net: Math.round(byMonth[k].net * 100) / 100 })),
        };
        const topN = Math.min(ctx.topN || 20, 50);
        out.recent = rows.slice(0, topN).map(r => ({
            date: r.date, item: r.item, category: r.category, amount: r.amount, currency: r.currency || null,
            ...(r.appid ? { appid: r.appid } : {}),
        }));
        if (rows.length > topN) out.recentNote = `仅返回最近 ${topN} 笔，明细可增大 topN（上限 50）`;
        return out;
    }
    // ══════════════════════════════════════════════════════════════════
    // 版本契约常量与说明（原文 L6476-L6494）
    // ══════════════════════════════════════════════════════════════════
    // ============================================================
    //  v1.23.0 插件版本清单（版本契约 / plugin-contract.json）
    // ============================================================
    //  三来源合并：
    //    ① 契约（远端 JSON）      → 期望装哪些、各自最低版本、探测信号
    //    ② 运行时注册（IDB）        → 实际装了哪些 + **精确版本号**
    //    ③ 探测（IDB 库名/localStorage）→ 没注册但装了的老插件也能识别
    //
    //  ⚠️ 为什么必须有 ①：GM 存储跨脚本沙箱隔离 → 读不到别人的 GM 值；
    //     只有接入 registerPlugin 的插件才能给出精确版本。契约提供兜底。
    // ⚠️ 2026-10-21：URL 钉在 commit 3ca0d82（数据源清单瘦身版）——
    //    实测 jsdelivr 对 @main 的 purge 当天不稳定（purge 受理但边缘仍吐旧缓存 ≤12h），
    //    按契约分发说明（data/plugin-contract.json 的 distribution.cdn.pinNote）钉 SHA 立即生效。
    //    ★ 将来更新契约清单：改源文件 → 推 steam-namespace → 把这里的 SHA 换成新 commit（或临时换回 @main）。
    const PC_CONTRACT_URL = 'https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@6789435/data/plugin-contract.json';
    // ⚠️ 缓存键带版本号（v2）：契约清单瘦身（2026-10-21）后要让所有用户立即拉到新清单，
    //    而不是等 12h TTL 自然过期 —— 改清单时同步把这里的 v2 递增即可强制刷新一次。
    const PC_CONTRACT_CACHE_KEY = 'saa_plugin_contract_v2';
    const PC_CONTRACT_TTL = 12 * 60 * 60 * 1000;   // 12h
    // ══════════════════════════════════════════════════════════════════
    // 版本契约读取 / 注册表 / getInstalledPlugins（原文 L6604-L6880）
    // ══════════════════════════════════════════════════════════════════
    function pcContractGetCached() {
        try {
            const raw = GM_getValue(PC_CONTRACT_CACHE_KEY, '');
            if (!raw) return null;
            const o = JSON.parse(raw);
            if (!o || !o.v) return null;
            if (Date.now() - (o.ts || 0) > PC_CONTRACT_TTL) return null;
            return o.data || null;
        } catch (e) { return null; }
    }

    function pcContractFetch() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET', url: PC_CONTRACT_URL, timeout: 15000,
                onload: (r) => {
                    if (r.status < 200 || r.status >= 300) { reject(new Error('HTTP ' + r.status)); return; }
                    try {
                        const data = JSON.parse(r.responseText);
                        try { GM_setValue(PC_CONTRACT_CACHE_KEY, JSON.stringify({ v: 1, ts: Date.now(), data })); } catch (e) { /* ignore */ }
                        resolve(data);
                    } catch (e) { reject(e); }
                },
                onerror: () => reject(new Error('网络错误')),
                ontimeout: () => reject(new Error('请求超时')),
            });
        });
    }

    /** v1.30.3 跨域注册镜像的 GM 存储键。
     *  背景：插件注册写在各自运行域的 IndexedDB（按域隔离），面板/工具只读当前域 →
     *  「市场系/账户系此消彼长」——社区域打开看不到账户系、商店域打开看不到好友系。
     *  本插件在 store / community 两域都有实例，而 GM 存储同一脚本**跨域共享** →
     *  把本域读到的注册表镜像进 GM 存储，另一域实例打开时合并显示。 */
    const PC_REG_MIRROR_KEY = 'sa_plugin_registry_mirror_v1';
    /** 镜像条目保鲜期：超过则视为「插件可能已卸载」，不再并入（本域注册表会自然回填） */
    const PC_REG_MIRROR_TTL = 14 * 864e5;

    /** 读运行时注册表：IDB sglv_plugin_host_storage / kv / shared:plugin:*（当前域）
     *  + GM 跨域镜像（另一域的注册）。本域数据权威优先；读取后把本域注册回写镜像。 */
    async function pcReadPluginRegistry() {
        const out = new Map();
        const curDom = pcPanelDomain();   // 'store' | 'community' | ''
        const localRecs = [];
        try {
            const db = await pcIdbOpen('sglv_plugin_host_storage');
            const rows = await pcIdbGetAll(db, 'kv');
            for (const row of (rows || [])) {
                const key = String(row && row.key || '');
                if (key.indexOf('shared:plugin:') !== 0) continue;
                const v = row.value;
                if (v && v.id) {
                    const rec = Object.assign({}, v, { registeredAt: row.updatedAt || 0, regDomain: curDom });
                    out.set(v.id, rec);
                    localRecs.push(rec);
                }
            }
            try { db.close(); } catch (e) { /* ignore */ }
        } catch (e) { /* 库不存在 → 没插件接入注册 */ }

        // ① 跨域镜像合并：镜像里有、本域没有的 → 并入（viaMirror 标记，面板/工具据此区分来源）
        let mirror = null;
        try {
            const raw = GM_getValue(PC_REG_MIRROR_KEY, null);
            mirror = (raw && typeof raw === 'object' && raw.v === 1 && raw.plugins && typeof raw.plugins === 'object')
                ? raw : { v: 1, updatedAt: 0, plugins: {} };
        } catch (e) { mirror = { v: 1, updatedAt: 0, plugins: {} }; }
        const now = Date.now();
        for (const id of Object.keys(mirror.plugins)) {
            if (out.has(id)) continue;
            const m = mirror.plugins[id];
            if (!m || m.id !== id || (now - (m.ts || 0)) > PC_REG_MIRROR_TTL) continue;
            out.set(id, Object.assign({}, m, { viaMirror: true, registeredAt: m.ts || 0 }));
        }

        // ② 本域注册回写镜像（同 id 取 ts 较新者；无变化不写，避免 GM 存储写放大）
        let dirty = false;
        for (const rec of localRecs) {
            const prev = mirror.plugins[rec.id];
            if (!prev || (rec.ts || rec.registeredAt || 0) >= (prev.ts || 0)) {
                mirror.plugins[rec.id] = {
                    id: rec.id, name: rec.name, family: rec.family,
                    version: rec.version, versionSource: rec.versionSource,
                    capabilities: rec.capabilities || null,
                    ts: rec.ts || rec.registeredAt || now,
                    regDomain: curDom,
                };
                dirty = true;
            }
        }
        if (dirty) {
            mirror.updatedAt = now;
            try { GM_setValue(PC_REG_MIRROR_KEY, mirror); } catch (e) { /* quota 等静默降级 */ }
        }
        return out;
    }

    /** 探测：按契约里的 detect 信号判断插件「装了没」 */
    async function pcDetectPlugin(sig) {
        if (!sig || !sig.type) return false;
        try {
            if (sig.type === 'idb') {
                const db = await pcIdbOpen(sig.db);
                const has = db.objectStoreNames.contains(sig.store);
                try { db.close(); } catch (e) { /* ignore */ }
                return has;
            }
            if (sig.type === 'localStorage') {
                const keys = pcLocalKeysWithPrefix(sig.prefix);
                return keys.length > 0;
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    /** 版本号比较：a < b → -1；a > b → 1；相等 → 0；无法解析 → null */
    function pcCompareVersion(a, b) {
        if (!a || !b) return null;
        const pa = String(a).split(/[.\-+]/).map(x => parseInt(x, 10));
        const pb = String(b).split(/[.\-+]/).map(x => parseInt(x, 10));
        if (!pa.length || pa.some(isNaN) || !pb.length || pb.some(isNaN)) return null;
        const n = Math.max(pa.length, pb.length);
        for (let i = 0; i < n; i++) {
            const x = pa[i] || 0, y = pb[i] || 0;
            if (x !== y) return x < y ? -1 : 1;
        }
        return 0;
    }

    /** v1.30.2 当前面板所在的域：'store'（商店域）/ 'community'（社区域）/ ''（未知）。
     *  插件注册写在各自运行域的 IndexedDB（按域隔离），跨域读不到 ——
     *  面板用它与契约的 plugin.domain 比对，把「未注册 + 注册在其他域」标成
     *  「需在对应域确认」而不是误导性的「未安装」。 */
    function pcPanelDomain() {
        try {
            const h = String((typeof location !== 'undefined' && location.hostname) || '');
            if (h === 'steamcommunity.com') return 'community';
            if (h.indexOf('steampowered.com') !== -1) return 'store';
        } catch (e) { /* ignore */ }
        return '';
    }

    ToolRegistry.register({
        name: 'getInstalledPlugins',
        description: '查询本机已安装的 Steam 油猴插件、它们的版本号，以及是否「装齐了」。'
            + '数据来自三处合并：① 版本契约（期望清单 + 最低版本）② 各插件通过共享宿主注册的真实版本号 ③ 本地存储探测。'
            + '适合回答「我的 steam 插件装齐了吗」「steamkit 系列装了哪些」「XX 插件版本过旧吗」「好友管理器装了没」这类问题——'
            + '不联网查商店，只看本机实际状态。'
            + '⚠️ 判读口径：只有「注册过」或「有本地存储探测信号」的插件才能确认状态；'
            + '未注册且无探测信号的会被标为 decidable=false（无法判断），'
            + '这类插件只是没在当前页面运行过，未必真没装——回答用户时不要把它们说成「未安装」。',
        parameters: {
            type: 'object',
            properties: {
                family: { type: 'string', description: '只看某个分组：core / social / market / account / badge / utility / steamdb / ai' },
                name: { type: 'string', description: '按名称/别名模糊匹配，如 "steamkit"、"市场"、"wishlist"' },
                outdatedOnly: { type: 'boolean', description: '只返回版本低于契约最低要求的插件' },
                missingOnly: { type: 'boolean', description: '只返回未检测到的插件（其中 decidable=false 的只是探测不到，未必真没装）' },
                refresh: { type: 'boolean', description: '强制重新拉取契约（默认走 12h 缓存）' },
            },
        },
        category: 'knowledge',
        async execute(params) {
            const family = params && params.family ? String(params.family).trim() : '';
            const nameQ = params && params.name ? String(params.name).trim().toLowerCase() : '';

            // ① 契约
            let contract = params && params.refresh ? null : pcContractGetCached();
            let contractErr = '';
            if (!contract) {
                try { contract = await pcContractFetch(); }
                catch (e) { contractErr = e.message || String(e); }
            }
            if (!contract) {
                return {
                    success: false,
                    error: '版本契约不可用（无法拉取 ' + PC_CONTRACT_URL + '）'
                        + (contractErr ? '：' + contractErr : '') + '；请检查网络或稍后重试',
                };
            }

            // ② 运行时注册的真实版本
            const registry = await pcReadPluginRegistry();

            // ③ 逐个插件：合并「注册版本」与「探测结果」
            const list = contract.plugins || [];
            const rows = [];
            for (const p of list) {
                if (family && p.family !== family) continue;
                if (nameQ && !((p.name || '').toLowerCase().includes(nameQ) || (p.id || '').includes(nameQ))) continue;

                const reg = registry.get(p.id) || null;
                // ⚠️ detect 为空 = 该插件没有任何「可跨脚本探测」的信号（要么零存储、要么只用 GM 存储——
                //    GM 存储跨脚本沙箱隔离，别的脚本读不到）。此时「未注册」只说明它没在本页面运行过，
                //    不能据此断言「未安装」，否则必然误报。故用 decidable 区分「确认未装」与「无法判断」。
                const hasDetect = Array.isArray(p.detect) && p.detect.length > 0;
                let probed = false;
                if (!reg && hasDetect) {
                    for (const sig of p.detect) {
                        if (await pcDetectPlugin(sig)) { probed = true; break; }
                    }
                }
                const installed = !!reg || probed;
                const decidable = !!reg || hasDetect;
                const version = reg ? (reg.version || null) : null;
                const cmp = (version && p.minVersion) ? pcCompareVersion(version, p.minVersion) : null;
                const outdated = cmp !== null && cmp < 0;
                rows.push({
                    id: p.id,
                    name: p.name,
                    family: p.family,
                    required: p.required === true,
                    installed,
                    decidable,
                    // v1.30.3 registry-mirror = 注册来自另一域的 GM 镜像（非本域 IndexedDB 实时读）
                    detectedBy: reg ? (reg.viaMirror ? 'registry-mirror' : 'registry') : (probed ? 'probe' : null),
                    regDomain: reg ? (reg.regDomain || null) : null,
                    version: version,
                    versionKnown: !!version,
                    minVersion: p.minVersion || null,
                    outdated,
                    lastSeen: reg ? (reg.registeredAt || null) : null,
                    note: (!version && installed)
                        ? '已检测到但未注册版本号（该插件尚未接入 registerPlugin）'
                        : (reg && reg.viaMirror
                            ? ('该插件注册在' + (reg.regDomain === 'community' ? '社区' : '商店') + '域（IndexedDB 按域隔离），版本号经跨域镜像读取')
                            : (!installed
                                ? (decidable
                                    ? '未检测到'
                                    : '未注册且无探测信号，无法判断是否安装（该插件未在本页面运行过、或只用 GM 存储时探测不到）')
                                : null)),
                });
            }

            const installedRows = rows.filter(r => r.installed);
            const missingRows = rows.filter(r => !r.installed);          // 保持二分语义（含「无法判断」）
            const absentRows = rows.filter(r => !r.installed && r.decidable);    // 确认未装
            const unknownRows = rows.filter(r => !r.installed && !r.decidable);  // 无探测信号，判断不了
            const outdatedRows = rows.filter(r => r.outdated);
            const byFamily = {};
            for (const r of rows) {
                const f = r.family || '_other';
                if (!byFamily[f]) byFamily[f] = { installed: 0, total: 0, missing: [], unknown: [], outdated: [] };
                byFamily[f].total++;
                if (r.installed) byFamily[f].installed++;
                else if (!r.decidable) byFamily[f].unknown.push(r.id);
                else byFamily[f].missing.push(r.id);
                if (r.outdated) byFamily[f].outdated.push(r.id);
            }

            const filtered = (params && params.outdatedOnly) ? outdatedRows
                : (params && params.missingOnly) ? missingRows : rows;

            return {
                success: true,
                data: {
                    contractVersion: contract.v,
                    contractUpdatedAt: contract.updatedAt,
                    summary: `契约 ${list.length} 个插件：已装 ${installedRows.length}，未装 ${absentRows.length}，`
                        + `无法判断 ${unknownRows.length}，版本过旧 ${outdatedRows.length}`,
                    installed: filtered.filter(r => r.installed),
                    missing: filtered.filter(r => !r.installed),
                    unknown: filtered.filter(r => !r.installed && !r.decidable),
                    outdated: outdatedRows,
                    byFamily,
                    versionKnownCount: installedRows.filter(r => r.versionKnown).length,
                },
                summary: `已装 ${installedRows.length}/${list.length} 个插件（其中 ${installedRows.filter(r => r.versionKnown).length} 个能读到版本号），`
                    + `未装 ${absentRows.length}`
                    + (unknownRows.length
                        ? `，另有 ${unknownRows.length} 个无法判断（未注册且无探测信号，未必真没装）：${unknownRows.map(r => r.name).join('、')}`
                        : '')
                    + `，版本过旧 ${outdatedRows.length}`
                    + (outdatedRows.length ? '：' + outdatedRows.map(r => r.name + ' ' + r.version + '<' + r.minVersion).join('、') : ''),
            };
        },
    });
    // ══════════════════════════════════════════════════════════════════
    // saa-auth 内联说明（原文 L7266-L7270）
    // ══════════════════════════════════════════════════════════════════
/* ==== saa-auth 认证库 v1.30.2 起改为 @require 分发（libs/saa-auth.lib.js，钉 commit 6789435）====
     * 内联副本已删除 —— 双副本必然漂移（历史教训：内联块缺 b72763a 的路径归一化修复，
     * 带中文/空格路径的签名请求必然 E_DEVICE_SIG）。会话/设备密钥/签名全由库管理，
     * 主脚本经 window.SAAAuth（pcHubAuthLib）访问，接口不变。 ==== */

    // ══════════════════════════════════════════════════════════════════
    // data-hub 配置 / 路由 / 认证库（原文 L7271-L7447）
    // ══════════════════════════════════════════════════════════════════
    // ============================================================
    //  v1.30.0 远程数据中枢（data-hub）查询
    // ============================================================
    // ⚠️ 安全约束（防 SSRF / 防越权，五条硬规矩）：
    //   1. **地址由用户在设置里配**，模型永远不能指定 URL；拼装时只认路由白名单。
    //   2. 默认只允许 https；明文 http 需要用户显式打开开关（远程必须 TLS —— 设备签名依赖私钥）。
    //   3. 内网/本机地址默认拦截（自建内网服务器可显式放行）。
    //   4. 凭据有两条路：① 默认「设备密钥 + Steam 身份认证」换来的会话（libs/saa-auth.lib.js 管理，
    //      设备私钥永不上传）；② **v1.45.0 起可选 PAT**（`hpat_…`，服务端 hub auth pat create 签发，
    //      最小权限 + 可吊销 + 可设过期），配了 PAT 就连 Steam 登录都不需要。
    //      两条路都只把凭据放请求头，绝不进 URL（防代理/日志泄漏）。
    //   5. 路由白名单：只认下面那几条；filters / sort / scope 走本地白名单解析器。
    const PC_HUB_CONFIG_KEY = 'sa_hub_config_v2';
    const PC_HUB_LEGACY_CONFIG_KEY = 'sa_hub_config';   // v1.26 的 {port, token} —— 主动丢弃
    // ★ v1.33.0 默认地址三级回落（§3.5.1）：用户显式设置 → 远程 data/hub-endpoint.json → 内置常量。
    //   baseUrl 为空 = 「回落默认」（用户不改即为默认）；想完全不用中枢用单独的 disabled 开关。
    const PC_HUB_DEFAULT_BASE_URL = 'https://hub.leansoftx.com';
    const PC_HUB_ENDPOINT_REMOTE_URL = 'https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@main/data/hub-endpoint.json';
    const PC_HUB_ENDPOINT_GM_KEY = 'sa_hub_endpoint_cache_v1';
    let _pcHubRemoteEndpoint = null;   // { baseUrl, fetchedAt }（内存缓存，GM 侧另有一份跨会话）
    const PC_HUB_FILTERS = {
        year: 'num', steam_year: 'num', story_hours: 'num', extra_hours: 'num',
        price: 'num', hltb_id: 'num',
        type: 'str', name: 'str', name_cn: 'str',
    };
    const PC_HUB_SORTABLE = ['year', 'steam_year', 'story_hours', 'extra_hours', 'price', 'hltb_id'];
    const PC_HUB_SCOPES = ['all', 'mine', 'unplayed', 'wishlist'];

    /** 读端点白名单（前缀匹配以支持 /app/:id 这类路径参数） */
    const PC_HUB_ROUTES = [
        '/health', '/whoami', '/search', '/app/', '/library/', '/owned/', '/profile/', '/report/',
        '/timeline', '/stats', '/sources', '/analysis', '/filters', '/bias', '/skills',
        '/accounts', '/tables', '/table/', '/columns/', '/count', '/vocab', '/link',
        '/memory', '/views', '/public/',
        // v1.45.0：只读 SQL 直连（需要 PAT query 权限；模型只能在 runHubSql 里触发）
        '/query',
    ];
    /** 写端点白名单（模型只能触发这几条；v1.33.0 加版本上报与撤销；v1.45.0 加只读 SQL） */
    const PC_HUB_WRITE_ROUTES = ['/push/agent', '/report/plugins', '/report/plugins/optout', '/memory/sync', '/query'];

    function pcHubConfig() {
        let raw = '';
        try { raw = GM_getValue(PC_HUB_CONFIG_KEY, ''); } catch (e) { /* ignore */ }
        let o = {};
        if (raw) { try { o = JSON.parse(raw) || {}; } catch (e) { o = {}; } }
        const disabled = !!o.disabled;
        const explicit = String(o.baseUrl || '').trim().replace(/\/+$/, '');
        // 三级回落：显式设置 → 远程缓存（已过 https 公网校验）→ 内置常量。disabled 时一律不可用。
        let baseUrl = explicit;
        if (!baseUrl && !disabled) {
            baseUrl = (_pcHubRemoteEndpoint && _pcHubRemoteEndpoint.baseUrl) || PC_HUB_DEFAULT_BASE_URL;
        }
        return {
            baseUrl: disabled ? '' : baseUrl,
            explicitBaseUrl: explicit,      // 空 = 从未设置 / 已清空（回落默认）
            disabled,
            isDefaultUrl: !explicit,        // 当前生效的是回落默认地址
            allowHttp: !!o.allowHttp,       // 允许明文 http（仅内网调试；默认地址走 https 不受影响）
            allowPrivate: !!o.allowPrivate, // 允许内网/本机地址（自建服务器）
            // v1.45.0：PAT 直连（没有 Steam 登录/设备绑定也能读库；优先级高于设备会话）
            pat: String(o.pat || '').trim(),
        };
    }
    /** 远程默认地址热更：拉 data/hub-endpoint.json（GM 缓存 24h + 失败保留旧值）。
     *  为什么远程可改：它是「装上就连哪里」的唯一开关点，写死意味着换地址必须发版。 */
    function pcHubResolveEndpointRemote() {
        return new Promise((resolve) => {
            let cached = null;
            try {
                const cachedRaw = GM_getValue(PC_HUB_ENDPOINT_GM_KEY, '');
                cached = cachedRaw ? JSON.parse(cachedRaw) : null;
            } catch (e) { cached = null; }
            if (cached && cached.baseUrl && (Date.now() - (cached.fetchedAt || 0)) < 24 * 3600 * 1000) {
                _pcHubRemoteEndpoint = cached;
                resolve(cached.baseUrl);
                return;
            }
            GM_xmlhttpRequest({
                method: 'GET', url: PC_HUB_ENDPOINT_REMOTE_URL, timeout: 15000,
                responseType: 'text',
                onload: (res) => {
                    try {
                        const j = JSON.parse(res.responseText || '{}');
                        const u = j && j.baseUrl ? new URL(String(j.baseUrl)) : null;
                        // 安全校验：远程配置只接受 https 公网地址（与 assertSafeRequestUrl 默认口径一致）
                        if (!u || u.protocol !== 'https:' || u.username || u.password) throw new Error('bad');
                        const rec = { baseUrl: String(j.baseUrl).replace(/\/+$/, ''), fetchedAt: Date.now() };
                        _pcHubRemoteEndpoint = rec;
                        try { GM_setValue(PC_HUB_ENDPOINT_GM_KEY, JSON.stringify(rec)); } catch (e) { /* ignore */ }
                        resolve(rec.baseUrl);
                    } catch (e) { resolve(null); }   // 载荷不合法 → 保留旧值/内置常量
                },
                onerror: () => resolve(null),
                ontimeout: () => resolve(null),
            });
        });
    }
    function pcSaveHubConfig(cfg) {
        try {
            GM_setValue(PC_HUB_CONFIG_KEY, JSON.stringify({
                baseUrl: String(cfg.baseUrl || '').trim().replace(/\/+$/, ''),   // 允许空串 = 回落默认
                disabled: !!cfg.disabled,
                allowHttp: !!cfg.allowHttp,
                allowPrivate: !!cfg.allowPrivate,
                pat: String(cfg.pat || '').trim(),
            }));
            // 老配置（端口 + 手填 token）主动清掉：token 已不需要，留着是隐患
            try { GM_setValue(PC_HUB_LEGACY_CONFIG_KEY, ''); } catch (e) { /* ignore */ }
            return true;
        } catch (e) { return false; }
    }

    /** 路由白名单：模型只能触发白名单里的端点 */
    function pcHubRouteAllowed(path, method) {
        const p = String(path || '');
        if (String(method || 'GET').toUpperCase() === 'POST') {
            return PC_HUB_WRITE_ROUTES.some((r) => p === r);
        }
        return PC_HUB_ROUTES.some((r) => (
            // 以 / 结尾 = 前缀匹配（/app/、/table/…）；否则精确匹配 + 其子路径（/skills、/skills/:id）
            r.endsWith('/') ? p.startsWith(r) : (p === r || p.startsWith(r + '/'))
        ));
    }

    /** 本地过滤串解析（白名单 + 数值/文本校验）——与服务端同一套口径 */
    function pcHubParseFilters(str) {
        const out = [];
        if (!str) return out;
        for (const raw of String(str).split(/[,;]/)) {
            const p = raw.trim();
            if (!p) continue;
            const m = p.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(>=|<=|!=|=|>|<)\s*(.+)$/);
            if (!m) throw new Error(`无法解析过滤条件 "${p}"（示例：year>=2020, story_hours>10）`);
            const [, field, op, valRaw] = m;
            const kind = PC_HUB_FILTERS[field];
            if (!kind) throw new Error(`未知过滤字段 "${field}"，可用：${Object.keys(PC_HUB_FILTERS).join(' / ')}`);
            let val = valRaw.trim();
            if (kind === 'num') {
                const n = Number(val);
                if (!Number.isFinite(n)) throw new Error(`字段 "${field}" 需要数值，收到 "${val}"`);
                val = n;
            } else if (/["'`;()\\]/.test(val)) {
                throw new Error(`字段 "${field}" 的值含不允许的字符："${val}"`);
            }
            out.push({ field, op, val });
        }
        return out;
    }

    /** 认证库（libs/saa-auth.lib.js，@require 注入）—— 缺失则远程中枢不可用 */
    function pcHubAuthLib() {
        try { return (typeof window !== 'undefined' && window.SAAAuth) ? window.SAAAuth : null; } catch (e) { return null; }
    }
    /** 把用户配置的地址同步给认证库（地址变了要同步，否则签名的是旧 host） */
    function pcHubSyncAuth() {
        const auth = pcHubAuthLib();
        if (!auth) return null;
        const cfg = pcHubConfig();
        if (cfg.baseUrl) {
            try { auth.configure({ baseUrl: cfg.baseUrl }); } catch (e) { /* ignore */ }
        }
        return auth;
    }
    /**
     * 已认证会话的账号（Steam OpenID 验签得来）。
     * ⭐ 这是**服务端认可的归属** —— 服务端会拿它跟上报载荷的 subject 比对，
     *    不一致直接 E_PUSH_SUBJECT 拒收。所以本地解析出的账号
     *    （cookie / 设置 / 库主账号回退）只作辅助，冲突时以它为准。
     * @returns {string} 空串 = 还没绑定账号
     */
    function pcHubSessionSubject() {
        try {
            const auth = pcHubAuthLib();
            const st = auth && typeof auth.getState === 'function' ? auth.getState() : null;
            return (st && st.subject) ? String(st.subject) : '';
        } catch (e) { return ''; }
    }
    // ══════════════════════════════════════════════════════════════════
    // 个人记忆同步开关 / 启动拉回（原文 L7457-L7490）
    // ══════════════════════════════════════════════════════════════════
    // ============================================================
    //  v1.39.0 同步开关 + 启动拉回（换设备 / 清站点数据后能找回）
    // ============================================================
    // 暂停 = **双向停**：不上送也不拉回，本机记忆照常读写（「暂停后仍用本机记忆」）。
    // 启动拉回带 30 分钟节流：Steam 每次导航都会注入脚本，没节流会每页打一次 /memory。
    // 节流标记只在**成功**后写 —— 失败静默（对齐 pcReportStartup 纪律），下个页面自然重试。
    const MEMORY_SYNC_KEY = 'sa_memory_sync_v1';
    const MEMORY_PULL_THROTTLE_MS = 30 * 60 * 1000;

    function memorySyncState() {
        try {
            const o = parseStored(GM_getValue(MEMORY_SYNC_KEY, null), null) || {};
            return { paused: !!o.paused, lastStartupPullAt: Number(o.lastStartupPullAt) || 0 };
        } catch (e) { return { paused: false, lastStartupPullAt: 0 }; }
    }

    function memorySyncSaveState(st) {
        try { GM_setValue(MEMORY_SYNC_KEY, JSON.stringify({ paused: !!st.paused, lastStartupPullAt: Number(st.lastStartupPullAt) || 0 })); } catch (e) { /* ignore */ }
    }

    /** 启动拉回：有绑定会话、未暂停、距上次成功拉回 ≥ 节流窗才真正跑。全部静默。 */
    async function memoryStartup() {
        const owner = memoryOwner();
        if (!owner.canSync) return { ok: false, reason: 'no-session' };
        const st = memorySyncState();
        if (st.paused) return { ok: false, reason: 'paused' };
        if (Date.now() - st.lastStartupPullAt < MEMORY_PULL_THROTTLE_MS) return { ok: false, reason: 'throttled' };
        const r = await memorySyncNow();
        if (r && r.ok) {
            st.lastStartupPullAt = Date.now();
            memorySyncSaveState(st);
        }
        return r;
    }
    // ══════════════════════════════════════════════════════════════════
    // 个人记忆同步到 data-hub（原文 L7656-L7709）
    // ══════════════════════════════════════════════════════════════════
    /** 有绑定会话才同步。失败留在本机，下次再送。暂停（v1.39）时双向停，本机记忆不受影响。 */
    async function memorySyncNow() {
        const owner = memoryOwner();
        if (!owner.canSync) return { ok: false, reason: 'no-session' };
        if (memorySyncState().paused) return { ok: false, reason: 'paused' };
        const store = memoryLoad(owner.steamId);
        const dirty = store.items.filter((x) => x.dirty);
        if (dirty.length) {
            const upserts = [];
            const deletes = [];
            for (const it of dirty) {
                const row = {
                    kind: it.kind,
                    key: it.key,
                    text: it.status === 'forgotten' ? (it.text || '已忘掉') : it.text,
                    source: it.source || 'user_said',
                    status: it.status || 'active',
                    revision: it.revision || 1,
                    updatedAt: it.updatedAt || Date.now(),
                    client: 'steam-ai-agent',
                    confidence: it.confidence == null ? 1 : it.confidence,
                };
                if (it.status === 'forgotten') deletes.push(row);
                else upserts.push(row);
            }
            await pcHubPost('/memory/sync', { subject: owner.steamId, upserts, deletes });
            for (const it of store.items) if (it.dirty) it.dirty = false;
        }
        const pulled = await pcHubRequest('/memory', { since: String(store.pulledAt || 0) });
        const remote = (pulled && pulled.items) || [];
        let maxAt = store.pulledAt || 0;
        for (const row of remote) {
            maxAt = Math.max(maxAt, Number(row.updatedAt) || 0);
            let it = store.items.find((x) => x.kind === row.kind && x.key === row.key);
            const remoteRev = Number(row.revision) || 0;
            if (it && it.dirty && (Number(it.revision) || 0) > remoteRev) continue;
            if (it && remoteRev < (Number(it.revision) || 0)) continue;
            if (!it) {
                it = { kind: row.kind, key: row.key };
                store.items.push(it);
            }
            it.text = row.text;
            it.source = row.source;
            it.status = row.status;
            it.revision = remoteRev;
            it.updatedAt = row.updatedAt;
            it.confidence = row.confidence;
            it.appid = row.appid;
            it.dirty = false;
        }
        store.pulledAt = maxAt;
        memorySave(store);
        return { ok: true, pulled: remote.length, pushed: dirty.length };
    }
    // ══════════════════════════════════════════════════════════════════
    // data-hub 请求 / PAT / 查询工具 / 错误翻译（原文 L7711-L8104）
    // ══════════════════════════════════════════════════════════════════
    /**
     * 连通性探测：直接打 /health（该端点免鉴权），**不要求先有会话**。
     * 用途：用户填完地址先测通不通，再去绑账号 —— 否则「测试连接」会一直报"没会话"。
     */
    function pcHubPing() {
        const cfg = pcHubConfig();
        if (!cfg.baseUrl) return Promise.reject(new Error('NO_BASE_URL'));
        const u = assertSafeRequestUrl(cfg.baseUrl + '/health', { allowPrivate: cfg.allowPrivate, allowAiEndpoint: true });
        if (u.protocol !== 'https:' && !cfg.allowHttp) return Promise.reject(new Error('INSECURE_BASE_URL'));
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET', url: cfg.baseUrl + '/health', timeout: 15000,
                headers: { 'Accept': 'application/json' },
                onload: (r) => {
                    let body = null;
                    try { body = JSON.parse(r.responseText); } catch (e) { body = null; }
                    if (r.status < 200 || r.status >= 300) {
                        reject(new Error((body && body.error) ? String(body.error) : ('HTTP ' + r.status)));
                        return;
                    }
                    if (!body) { reject(new Error('数据中枢返回的不是合法 JSON')); return; }
                    resolve(body);
                },
                onerror: () => reject(new Error('无法连接远程数据中枢（服务不可达？）')),
                ontimeout: () => reject(new Error('远程数据中枢请求超时')),
            });
        });
    }


    /**
     * PAT 直连（v1.45.0）
     * ------------------------------------------------------------------
     * 为什么单独一条路：设备会话要求「Steam 身份 + 设备私钥签名」，用户没绑账号时
     * searchLocalDb 这类工具直接不可用。PAT 是服务端 `hub auth pat create` 签发的
     * 最小权限令牌 —— 不登录 Steam、不绑定设备，也能按 scope 读库。
     *
     * 安全口径：地址仍然只认用户在设置里配的 baseUrl（模型不能指定 URL）；
     *           明文 http 仍需显式开关；令牌只进 Authorization 头，不进 URL（防日志泄漏）。
     */
    function pcHubPatRequest(method, fullPath, body) {
        const cfg = pcHubConfig();
        if (!cfg.baseUrl) return Promise.reject(new Error('NO_BASE_URL'));
        if (!cfg.pat) return Promise.reject(new Error('NO_PAT'));
        const u = assertSafeRequestUrl(cfg.baseUrl + fullPath, { allowPrivate: cfg.allowPrivate, allowAiEndpoint: true });
        if (u.protocol !== 'https:' && !cfg.allowHttp) return Promise.reject(new Error('INSECURE_BASE_URL'));
        const m = String(method || 'GET').toUpperCase();
        const headers = { 'Accept': 'application/json', 'Authorization': 'Bearer ' + cfg.pat };
        let data;
        if (body !== undefined && body !== null) {
            headers['Content-Type'] = 'application/json';
            data = typeof body === 'string' ? body : JSON.stringify(body);
        }
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: m, url: cfg.baseUrl + fullPath, timeout: 30000,
                headers, data, responseType: 'text',
                onload: (r) => {
                    let d = null;
                    try { d = JSON.parse(r.responseText || '{}'); } catch (e) { d = null; }
                    if (r.status < 200 || r.status >= 300) {
                        const o = d || {};
                        const code = o.code ? '[' + o.code + '] ' : '';
                        const hint = o.hint ? '（' + o.hint + '）' : '';
                        // 服务端 401 的 error 字段常与 code 同值（E_PAT_EXPIRED 之类），
                        // 直接拼会出现「[E_PAT_EXPIRED] E_PAT_EXPIRED」这种废话 ——
                        // 同值时优先用 message（那才是人话）。
                        const main = (o.message && (!o.error || o.error === o.code))
                            ? String(o.message)
                            : String(o.error || o.message || ('HTTP ' + r.status));
                        reject(new Error(code + main + hint));
                        return;
                    }
                    if (!d) { reject(new Error('数据中枢返回的不是合法 JSON')); return; }
                    resolve(d);
                },
                onerror: () => reject(new Error('无法连接远程数据中枢（服务不可达？）')),
                ontimeout: () => reject(new Error('远程数据中枢请求超时')),
            });
        });
    }

    /**
     * 请求远程数据中枢。
     * 会话 / 设备签名 / 自动刷新 / 401 重试 全部由 saa-auth 负责；
     * 这里只负责：路由白名单 + 地址安全校验 + 把业务错误翻译成人话。
     */
    async function pcHubRequest(path, query) {
        const cfg = pcHubConfig();
        if (!cfg.baseUrl) throw new Error('NO_BASE_URL');
        if (!pcHubRouteAllowed(path, 'GET')) throw new Error('ROUTE_NOT_ALLOWED');
        const qs = new URLSearchParams(query || {}).toString();
        const full = qs ? `${path}?${qs}` : path;
        const u = assertSafeRequestUrl(cfg.baseUrl + full, { allowPrivate: cfg.allowPrivate, allowAiEndpoint: true });
        if (u.protocol !== 'https:' && !cfg.allowHttp) throw new Error('INSECURE_BASE_URL');
        // PAT 优先：配置了 PAT 就完全不依赖 Steam 会话/设备签名
        if (cfg.pat) return await pcHubPatRequest('GET', full, null);
        const auth = pcHubSyncAuth();
        if (!auth) throw new Error('NO_AUTH_LIB');
        const res = await auth.request(full, { method: 'GET' });
        if (!res || res.status < 200 || res.status >= 300) {
            const d = (res && res.data) || null;
            const code = (d && d.code) ? String(d.code) : '';
            const hint = (d && d.hint) ? String(d.hint) : '';
            const msg = (d && (d.error || d.message)) ? String(d.error || d.message) : ('HTTP ' + (res && res.status));
            // ⭐ 与 pcHubPost 保持一致：带上 code / hint。
            //    少了它们，「[E_PUSH_OWNER] owner 不匹配」这类**可操作**的错误
            //    只剩一句干巴巴的文案，用户无从下手。
            throw new Error((code ? '[' + code + '] ' : '') + msg + (hint ? '（' + hint + '）' : ''));
        }
        if (!res.data) throw new Error('数据中枢返回的不是合法 JSON');
        return res.data;
    }

    ToolRegistry.register({
        name: 'searchLocalDb',
        description: '查询「数据中枢」(data-hub) 的个人游戏数据资产库 —— SQLite + FTS5 全文索引，支持关键字 + 结构化过滤 + 排序。'
            + '适合回答「我的库里剧情超过 20 小时的游戏有哪些」「2015 年后发售的独立游戏」「买过但一次没玩的游戏」「价格低于 XX 的游戏」这类**需要跨维度筛选**的问题'
            + '（readPluginCache 只能整读一个缓存键，做不了筛选）。'
            + '⚠️ 数据来自用户自己用 data-hub 工具链沉淀的库，**不是 Steam 实时数据**；'
            + '本工具只在用户已配置远程数据中枢地址时才会出现在工具列表里，届时若服务不可达请改用 readPluginCache / getOwnedGames，不要编造结果。'
            + '过滤字段是白名单：year / steam_year / story_hours / extra_hours / price / hltb_id（数值）+ type / name / name_cn（文本）；'
            + 'scope 取 all / mine / unplayed / wishlist。',
        parameters: {
            type: 'object',
            properties: {
                q: { type: 'string', description: '关键字（中英文均可；中文按二元组匹配，单个汉字自动降级为子串匹配）' },
                scope: { type: 'string', enum: ['all', 'mine', 'unplayed', 'wishlist'], description: '范围过滤，默认 all' },
                filters: { type: 'string', description: '结构化过滤，逗号分隔，如 "year>=2020, story_hours>20, type=game"' },
                sort: { type: 'string', description: '排序字段（可排序：year / steam_year / story_hours / extra_hours / price / hltb_id），加 - 前缀为倒序' },
                limit: { type: 'number', description: '返回条数，默认 20，最大 100' },
                offset: { type: 'number', description: '分页偏移，默认 0' },
                appid: { type: 'number', description: '查单款游戏的完整档案（发行年/剧情时长/价格历史/成就完成率）时用这个，不要与 q 混用' },
            },
        },
        category: 'knowledge',
        // ⚠️ 门槛在「配置」而不是「服务在线」：令牌没配 = 这台机器根本没搭 data-hub，喂给模型只会换来一条死路引导；
        //    配了令牌但服务临时掉线仍暴露（execute 的报错可引导用户去启动服务）。
        enabled: () => !!pcHubConfig().baseUrl,
        async execute(params) {
            const cfg = pcHubConfig();
            if (!cfg.baseUrl) {
                return {
                    success: false,
                    error: '远程数据中枢已停用。请在「设置 → 数据源 → 远程数据中枢」勾选启用，'
                        + '并点「绑定 Steam 账号」完成一次身份认证；或改用 readPluginCache / getOwnedGames 回答这类问题。',
                    needConfig: true,
                };
            }
            const limit = Math.max(1, Math.min(Number(params.limit) || 20, 100));
            const offset = Math.max(0, Number(params.offset) || 0);

            // ---- 单条档案 ----
            if (params.appid != null && params.appid !== '') {
                const appid = Number(params.appid);
                if (!Number.isFinite(appid)) return { success: false, error: `appid 非法：${params.appid}` };
                let r;
                try { r = await pcHubRequest(`/app/${appid}`, {}); }
                catch (e) {
                    return { success: false, error: pcHubErrorText(e, cfg) };
                }
                const app = r.app || {};
                return {
                    success: true,
                    data: {
                        mode: 'app',
                        appid,
                        name: app.name || null,
                        nameCn: app.name_cn || null,
                        year: app.hltb_year || app.release_year || null,
                        storyHours: app.story_hours || null,
                        extraHours: app.extra_hours || null,
                        priceCny: app.price_cny || null,
                        type: app.type || null,
                        owned: r.owned || null,
                        priceHistory: r.priceHistory || [],
                        rarestAchievements: r.rarestAchievements || [],
                    },
                    summary: `${app.name || appid}：${app.hltb_year || app.release_year || '—'} 年，`
                        + `主线 ${app.story_hours || '—'} 小时，支线 ${app.extra_hours || '—'} 小时`,
                };
            }

            // ---- 搜索 ----
            const scope = String(params.scope || 'all').trim().toLowerCase();
            if (PC_HUB_SCOPES.indexOf(scope) < 0) {
                return { success: false, error: `未知 scope "${scope}"，可选：${PC_HUB_SCOPES.join(' / ')}` };
            }
            let sort = String(params.sort || '').trim();
            if (sort) {
                const key = sort.charAt(0) === '-' ? sort.slice(1) : sort;
                if (PC_HUB_SORTABLE.indexOf(key) < 0) {
                    return { success: false, error: `不可排序字段 "${key}"，可排序：${PC_HUB_SORTABLE.join(' / ')}` };
                }
            }
            let filters = '';
            try { pcHubParseFilters(params.filters); filters = String(params.filters || '').trim(); }
            catch (e) { return { success: false, error: String(e && e.message || e) }; }

            const query = { q: String(params.q || '').trim(), scope, filters, sort, limit, offset };
            let r;
            try { r = await pcHubRequest('/search', query); }
            catch (e) { return { success: false, error: pcHubErrorText(e, cfg) }; }

            const items = (r.items || []).map((it) => ({
                appid: it.appid,
                name: it.name || null,
                nameCn: it.name_cn || null,
                year: it.hltb_year || it.release_year || null,
                storyHours: it.story_hours || null,
                extraHours: it.extra_hours || null,
                priceCny: it.price_cny || null,
                type: it.type || null,
            }));
            // 库里有几个 Steam 账号？（未登录时也能让模型知道 scope=all 是**全库**数据）
            let accInfo = null;
            try {
                const acc = await pcHubAccounts();
                if (acc && acc.accounts && acc.accounts.length) {
                    const pm = acc.accounts.find((x) => x.steamid === acc.primary) || {};
                    accInfo = {
                        accountCount: acc.accounts.length,
                        primary: acc.primary || null,
                        primaryName: pm.displayName || null,
                        accounts: acc.accounts.map((x) => ({ steamid: x.steamid, displayName: x.displayName || null, isPrimary: x.isPrimary })),
                    };
                }
            } catch (e) { /* 拿不到就算了，不影响查询本身 */ }
            return {
                success: true,
                data: {
                    mode: 'search',
                    total: r.total || 0,
                    limit, offset,
                    scope,
                    q: r.q || '',
                    matchMode: r.mode || 'fts',
                    items,
                    note: r.total > items.length ? `共 ${r.total} 条，本次返回 ${items.length} 条，可用 offset 翻页` : null,
                    library: accInfo,
                    libraryNote: (accInfo && accInfo.accountCount > 1)
                        ? `库里共有 ${accInfo.accountCount} 个 Steam 账号（主账号：${accInfo.primaryName || accInfo.primary}）。`
                          + 'scope=all / scope=mine 都是**全库口径**（mine=库内任何人拥有），不是某个人的；'
                          + '要按人查请用 localDbProfile，或在 localDbProfile / pushObservation 里指定 steamid。'
                        : null,
                },
                summary: `命中 ${r.total || 0} 条（scope=${scope}${r.q ? '，q=' + r.q : ''}），返回前 ${items.length} 条`
                    + (accInfo && accInfo.accountCount > 1 ? `｜库内 ${accInfo.accountCount} 个账号，本次为全库口径` : ''),
            };
        },
    });

    /**
     * 公共视图目录（v1.45.0）
     * 让模型先看「有什么视图/列」，而不是凭印象写 SQL —— 这是少走弯路的唯一关键。
     */
    ToolRegistry.register({
        name: 'listHubViews',
        description: '列出数据中枢（data-hub）的**公共视图**：v_public_app / v_public_app_price / v_public_itad_price / '
            + 'v_public_hltb / v_public_freebie / v_public_bundle / v_public_award / v_public_stats，含中文说明与列名。'
            + '写 runHubSql 之前先调它，避免猜表名/列名。',
        parameters: { type: 'object', properties: {} },
        category: 'knowledge',
        enabled: () => !!pcHubConfig().baseUrl,
        async execute() {
            try {
                const r = await pcHubRequest('/views', {});
                const views = (r.views || []).map((v) => ({
                    name: v.name, title: v.title, description: v.description, columns: v.columns || [],
                }));
                return { success: true, data: { views }, summary: `共 ${views.length} 个公共视图` };
            } catch (e) {
                return { success: false, error: pcHubErrorText(e) };
            }
        },
    });

    /**
     * 只读 SQL 直连（v1.45.0，需 PAT）
     * ⚠️ 只在「具名工具/公共视图都表达不了」时才用：模型写 SQL 的自由度越大，
     *    出错面也越大。服务端只放行 SELECT/WITH/VALUES，且超时（默认 5s）会被硬杀。
     */
    ToolRegistry.register({
        name: 'runHubSql',
        description: '对数据中枢执行**一条只读 SQL**（SELECT / WITH / VALUES），用于具名工具与公共视图覆盖不到的查询。'
            + '需要用户在设置里配置 PAT（服务端 `hub auth pat create --scopes=read,query`）。'
            + '先调 listHubViews 看公共视图；查个人数据时也优先用 searchLocalDb / localDbProfile。'
            + '不要写 INSERT/UPDATE/DELETE/PRAGMA，也不要一次拼多条语句。',
        parameters: {
            type: 'object',
            properties: {
                sql: { type: 'string', description: '单条只读 SQL（示例：SELECT appid,name_cn,cn_price FROM v_public_app WHERE discount_pct>=50 LIMIT 10）' },
                params: { type: 'array', items: { type: ['string', 'number', 'null'] }, description: '可选参数数组，对应 SQL 里的 ? 占位符' },
                limit: { type: 'number', description: '最多返回行数，默认 50，最大 200' },
                offset: { type: 'number', description: '分页偏移，默认 0' },
            },
            required: ['sql'],
        },
        category: 'knowledge',
        enabled: () => !!pcHubConfig().baseUrl && !!pcHubConfig().pat,
        async execute(params) {
            const cfg = pcHubConfig();
            if (!cfg.baseUrl) return { success: false, error: '远程数据中枢未配置地址', needConfig: true };
            if (!cfg.pat) {
                return {
                    success: false, needConfig: true,
                    error: '未配置 PAT，无法直连 SQL。请在「设置 → 数据源 → 远程数据中枢」填入 PAT'
                        + '（服务端执行 `hub auth pat create --name=agent --scopes=read,query` 获取），或改用 searchLocalDb。',
                };
            }
            const sql = String(params.sql || '').trim();
            if (!sql) return { success: false, error: 'sql 不能为空' };
            if (!/^(select|with|values)\b/i.test(sql)) {
                return { success: false, error: '只允许只读 SQL（SELECT / WITH / VALUES）' };
            }
            const limit = Math.max(1, Math.min(Number(params.limit) || 50, 200));
            const offset = Math.max(0, Number(params.offset) || 0);
            const body = { sql, limit, offset };
            if (Array.isArray(params.params)) body.params = params.params;
            let r;
            try { r = await pcHubPost('/query', body); }
            catch (e) { return { success: false, error: pcHubErrorText(e, cfg) }; }
            const rows = r.rows || [];
            return {
                success: true,
                data: {
                    columns: r.columns || [], rows, count: r.count != null ? r.count : rows.length,
                    truncated: !!r.truncated, offset,
                    note: r.truncated ? `结果被截断，可用 offset=${offset + rows.length} 继续翻页` : null,
                },
                summary: `SQL 返回 ${r.count != null ? r.count : rows.length} 行` + (r.truncated ? '（已截断）' : ''),
            };
        },
    });

    /** 把中枢的底层错误翻译成人话 */
    function pcHubErrorText(e, cfg) {
        const msg = String(e && e.message || e);
        const c = cfg || pcHubConfig();
        if (msg === 'NO_BASE_URL') return '远程数据中枢已停用 —— 请到「设置 → 数据源 → 远程数据中枢」勾选启用（默认地址 hub.leansoftx.com）。';
        if (msg === 'NO_PAT') return '这个功能需要 PAT 直连 —— 请到「设置 → 数据源 → 远程数据中枢」填入 PAT（服务端执行 hub auth pat create --scopes=read,query）。';
        if (msg === 'NO_AUTH_LIB') return '认证库未加载（saa-auth.lib.js）—— 远程数据中枢不可用，请更新插件。';
        if (msg === 'ROUTE_NOT_ALLOWED') return '请求的接口不在白名单内（已拦截）。';
        if (msg === 'INSECURE_BASE_URL') return '远程地址必须用 https（或在设置里显式允许明文 HTTP）。';
        if (/已拦截对内网/.test(msg)) return '远程地址指向内网/本机 —— 请在设置里勾选「允许内网地址」。';
        if (/已拦截非 http/.test(msg)) return '远程地址协议不合法（只支持 http/https）。';
        if (/无法连接|连接失败|网络错误|请求超时/.test(msg)) {
            return `无法连接远程数据中枢（${c.baseUrl || '未配置'}）—— 请检查地址与服务器状态。`;
        }
        // ---- PAT（v1.45.0）：令牌类错误必须给出「下一步做什么」，否则用户只会以为插件坏了 ----
        if (/E_PAT_FORMAT/.test(msg)) return 'PAT 格式不对（应为 hpat_ 开头的一串）—— 请重新粘贴完整令牌。';
        if (/E_PAT_UNKNOWN/.test(msg)) return 'PAT 无效或已被轮换 —— 请用最新签发的令牌（hub auth pat list 可查）。';
        if (/E_PAT_REVOKED/.test(msg)) return 'PAT 已被吊销 —— 请重新签发（hub auth pat create --scopes=read,query）。';
        if (/E_PAT_EXPIRED/.test(msg)) return 'PAT 已过期 —— 请重新签发，或签发时指定更长的 --ttl。';
        if (/E_PAT_SCOPE/.test(msg)) {
            return '当前 PAT 权限不足（需要 query / write 之类更高 scope）—— '
                + '请用 hub auth pat create --scopes=read,query 重新签发后替换设置里的令牌。';
        }
        if (/E_PAT_SUBJECT/.test(msg)) {
            return '这个 PAT 没有绑定 Steam 账号，只能读公共数据（公共视图/公共表）；'
                + '问个人游戏库、愿望单、游玩时长需要绑定账号的令牌（签发时加 --subject=<steamid>），'
                + '或在设置里改用「绑定 Steam 账号」的会话。';
        }
        // ---- 只读 SQL（v1.45.0）----
        if (/E_QUERY_TIMEOUT/.test(msg)) {
            return 'SQL 跑太久被服务端中止（默认 5 秒）—— 请加 WHERE 条件或缩小 LIMIT；'
                + '别写递归 CTE / 全表交叉连接。';
        }
        if (/E_SQL_READONLY/.test(msg)) return '只允许只读查询（SELECT / WITH / VALUES）—— 写操作已被拦截。';
        if (/E_PUBLIC_OBJECT|E_PUBLIC_VIEW/.test(msg)) {
            return '查询触碰了公共域之外的存储对象 —— 未绑定账号的 PAT 只能查 v_public_* 视图与公共表；'
                + '先调 listHubViews 看可用视图。';
        }
        if (/E_SQL_ARGS|E_BATCH_BUDGET/.test(msg)) return 'SQL 请求参数不合法：' + msg;
        if (/未授权|E_UNAUTHORIZED|E_SESSION|E_DEVICE|E_PROOF|E_REFRESH|E_STEAM/.test(msg)) {
            return '会话未认证或已失效 —— 请到「设置 → 数据源 → 远程数据中枢」重新「绑定 Steam 账号」。';
        }
        if (/NEEDS_STEAM_LOGIN/.test(msg)) {
            return '还没有可用会话 —— 请到「设置 → 数据源 → 远程数据中枢」点「绑定 Steam 账号」完成一次身份认证。';
        }
        // 推送侧的账号/库归属问题：给可操作的指引，别只把服务端原文丢给用户
        if (/E_PUSH_SUBJECT/.test(msg)) {
            return '上报的账号与当前认证账号不一致，已被服务端拒绝 —— '
                + '请确认浏览器登录的 Steam 账号与「绑定 Steam 账号」的账号是同一个。';
        }
        if (/E_PUSH_OWNER/.test(msg)) {
            return '连到的不是插件预期的那个库（owner 不匹配）—— '
                + '请在「设置 → 数据源 → 远程数据中枢」确认服务地址指向的是你的 data-hub。';
        }
        if (/E_PUSH_RATE/.test(msg)) {
            return '上报过于频繁（服务端限流）—— 请稍候再试，别连续重复上报同一批结论。';
        }
        return '数据中枢查询失败：' + msg;
    }
    // ══════════════════════════════════════════════════════════════════
    // localDbProfile（画像）（原文 L8372-L8490）
    // ══════════════════════════════════════════════════════════════════
    // ============================================================
    //  v1.27.0 玩家画像（走 data-hub 的 /profile 与 /report）
    // ============================================================
    ToolRegistry.register({
        name: 'localDbProfile',
        description: '从「数据中枢」(data-hub) 取**玩家数据画像**与画像报告。'
            + '画像含：未开封率、时长阶梯（7 档）、清灰倒计时、被冷落的神作、最亏/最值、每小时价值、人格称号+稀有度。'
            + '适合回答「我的游戏库是什么画像」「我是不是囤货党」「我买的东西值不值」「给我一份库存盘点报告」。'
            + '⚠️ 回答前必看 data.library.durationEvidence：为 "missing" 表示库内没有游玩时长数据，'
            + '正确答案是「算不了」而不是「你 100% 没玩过」；价格类指标是**当前折后价**不是实付价；'
            + '好评率只覆盖部分游戏，榜单要带覆盖率。'
            + 'format=markdown 返回可读的 Markdown 报告正文；format=html 返回报告的**落盘路径**（完整版含内联 SVG 图表、零外链，'
            + '适合给用户直接打开看），模型解读请依据 profile 字段。',
        parameters: {
            type: 'object',
            properties: {
                steamid: { type: 'string', description: 'SteamID64；不传则用设置里配置的账号' },
                format: { type: 'string', enum: ['json', 'html', 'markdown'], description: 'json=结构化画像；html=带图表的报告；markdown=纯文本报告。默认 json' },
                topN: { type: 'number', description: '榜单条数（最亏/最值/沉默库存），默认 5，最大 20' },
                minReviews: { type: 'number', description: '「被冷落的神作」的最低评价数，默认 1000' },
                minRating: { type: 'number', description: '「被冷落的神作」的最低好评率，默认 90' },
            },
        },
        category: 'knowledge',
        enabled: () => !!pcHubConfig().baseUrl,
        async execute(params) {
            const cfg = pcHubConfig();
            if (!cfg.baseUrl) {
                return {
                    success: false,
                    error: '远程数据中枢已停用。请在「设置 → 数据源 → 远程数据中枢」勾选启用，并点「绑定 Steam 账号」完成身份认证。',
                    needConfig: true,
                };
            }
            const p = params || {};
            // 身份解析：显式参数 > 设置配置 > cookie 检测 > 库主账号回退（未登录也能出画像）
            const identity = await pcHubResolveIdentity(p.steamid);
            const sid = identity.steamId;
            if (!sid) {
                return { success: false, error: identity.note || '缺少 steamid —— 请让用户在问题里给出 SteamID，或在设置里配置默认账号。' };
            }
            const format = String(p.format || 'json').toLowerCase();
            let r;
            try {
                r = await pcHubRequest(`/profile/${encodeURIComponent(sid)}`, {
                    top: p.topN || 5,
                    minReviews: p.minReviews || 1000,
                    minRating: p.minRating || 90,
                });
            } catch (e) {
                return { success: false, error: pcHubErrorText(e, cfg) };
            }
            const pf = r.profile || r.data || r;
            const lib = pf.library || {};
            const ld = pf.ladder || {};
            const cn = pf.countdown || {};
            const profileData = {
                steamid: sid,
                identitySource: identity.identitySource || null,
                identityNote: identity.note || null,
                headline: pf.headline || null,
                persona: pf.persona || null,
                library: lib,
                ladder: (ld.tiers || []).map((t) => ({ label: t.label, count: t.count, pct: t.pct })),
                neverPlayedPct: ld.neverPlayedPct,
                durationEvidence: lib.durationEvidence || null,
                valuePerHourCny: (pf.value || {}).valuePerHourCny,
                stockValueCny: (pf.value || {}).stockValueCny,
                countdown: { status: cn.status, reason: cn.reason, etaDate: cn.etaDate, etaDays: cn.etaDays, dailyMinutes: cn.dailyMinutes },
                neglectedCount: (pf.neglected || {}).count,
                worst: ((pf.ranks || {}).worst || []).map((x) => ({ appid: x.appid, name: x.name, priceCny: x.priceCny, playtimeMinutes: x.playtimeMinutes, costPerHourCny: x.costPerHourCny })),
                best: ((pf.ranks || {}).best || []).map((x) => ({ appid: x.appid, name: x.name, priceCny: x.priceCny, playtimeHours: x.playtimeHours, costPerHourCny: x.costPerHourCny })),
                disclaimer: pf.disclaimer || [],
            };

            // ---- json：结构化画像（默认）----
            if (format === 'json') {
                return {
                    success: true,
                    data: profileData,
                    summary: `${(pf.headline || {}).text || ''}`
                        + (identity.note ? `｜⚠️ ${identity.note}` : ''),
                };
            }

            // ---- 报告（markdown / html）----
            try {
                const wantHtml = format === 'html';
                const rr = await pcHubRequest(`/report/${encodeURIComponent(sid)}`, {
                    format: wantHtml ? 'html' : 'markdown',
                    save: wantHtml ? 1 : 0,
                });
                const content = (rr && rr.content) || '';
                if (wantHtml) {
                    // HTML 报告是「给人看」的（内联 SVG 图表、零外链），体积大 ——
                    // 不整份塞进模型上下文，改为落盘给路径，模型依据 profile 字段解读。
                    return {
                        success: true,
                        data: {
                            steamid: sid, format: 'html',
                            bytes: (rr && rr.bytes) || content.length,
                            savedPath: (rr && rr.savedPath) || null,
                            profile: profileData,
                            note: 'HTML 报告是给人看的完整版（含内联 SVG 图表、零外链），已落盘；模型解读请依据 profile 字段。',
                        },
                        summary: `已生成 HTML 画像报告（${(rr && rr.bytes) || content.length} 字节）`
                            + ((rr && rr.savedPath) ? `，已存盘：${rr.savedPath}` : ''),
                    };
                }
                return {
                    success: true,
                    data: { steamid: sid, format: 'markdown', bytes: content.length, content, profile: profileData },
                    summary: `已生成 Markdown 画像报告（${content.length} 字符）`,
                };
            } catch (e) {
                return { success: false, error: pcHubErrorText(e, cfg) };
            }
        },
    });
    // ══════════════════════════════════════════════════════════════════
    // 身份层（账号清单 / 身份解析 / actor）（原文 L8492-L8593）
    // ══════════════════════════════════════════════════════════════════
    // ============================================================
    //  v1.29.0 身份层：未登录降级 + actor 标识
    // ============================================================
    /** 库内账号清单的缓存（TTL 60s —— 库可能随时被同步工具加账号） */
    let _accountsCache = null;
    let _accountsAt = 0;
    let _accountsBase = '';
    const ACCOUNTS_TTL_MS = 60 * 1000;

    /**
     * 取库内 Steam 账号清单（含 owner 与主账号）
     * @returns {object|null} { owner, primary, accounts[] } —— 服务不可达时返回 null
     */
    async function pcHubAccounts(force) {
        const cfg = pcHubConfig();
        if (!cfg.baseUrl) return null;
        // 换地址 = 换一台服务器的库 → 缓存必须失效（owner 都不一样）
        if (cfg.baseUrl !== _accountsBase) { _accountsCache = null; _accountsBase = cfg.baseUrl; }
        if (!force && _accountsCache && (Date.now() - _accountsAt) < ACCOUNTS_TTL_MS) return _accountsCache;
        try {
            const r = await pcHubRequest('/accounts', {});
            const d = (r && r.data) || r;
            _accountsCache = {
                owner: d.owner || null,
                primary: d.primary || null,
                accounts: d.accounts || [],
            };
            _accountsAt = Date.now();
            return _accountsCache;
        } catch (e) {
            return null;   // 服务不可达 / 版本太旧 → 走「拿不到就明说」
        }
    }

    /**
     * 身份解析（异步，带库主账号回退）
     *
     * ⚠️ 返回对象的身份字段名是 **steamId**（大写 I），调用侧别写成 steamid。
     *
     * @returns {object} { steamId, source, identified, identitySource, note }
     *   identified=true  → cookie 检测到当前登录用户，或用户主动声明的默认账号
     *   identified=false → 系统兜底猜的（库主账号）—— **不谎称**是当前用户
     */
    async function pcHubResolveIdentity(explicit) {
        const fromParam = String(explicit || '').trim();
        if (fromParam) {
            return { steamId: fromParam, source: '参数', identified: true, identitySource: 'param', note: null };
        }
        const configured = getConfiguredSteamId();
        if (configured) {
            return { steamId: configured, source: '设置', identified: true, identitySource: 'settings', note: null };
        }
        const detected = detectSteamId();
        if (detected) {
            return { steamId: detected, source: '自动检测', identified: true, identitySource: 'cookie', note: null };
        }
        // ⭐ 回退：库里的主账号（account.is_primary=1）
        const acc = await pcHubAccounts();
        if (acc && acc.primary) {
            const name = (acc.accounts.find((x) => x.steamid === acc.primary) || {}).displayName || acc.primary;
            return {
                steamId: acc.primary,
                source: '库主账号',
                identified: false,
                identitySource: 'library-primary',
                note: '未检测到当前登录的 Steam 用户（未登录且未配置 SteamID）—— 已回退到库里的主账号 '
                    + name + '（' + acc.primary + '）。数据归属该账号，但发起者身份未标识。',
            };
        }
        return {
            steamId: '',
            source: '',
            identified: false,
            identitySource: '',
            note: '未检测到当前登录的 Steam 用户（未登录且未配置 SteamID），库里也没有主账号。'
                + '请在「设置 → 接口服务」配置 SteamID，或在问题里直接给出账号。',
        };
    }

    /** 本机 agent 实例标识（持久化 —— 区分「哪个客户端实例在调」） */
    function saaInstanceId() {
        try {
            let id = String(GM_getValue('sa_agent_instance', '') || '');
            if (!id) {
                id = pcHash8(String(Date.now()) + ':' + Math.random()).slice(0, 6);
                GM_setValue('sa_agent_instance', id);
            }
            return id;
        } catch (e) {
            return 'tmp';
        }
    }

    /** 构造 actor 段（谁在调 / 什么身份） */
    function saaActor(identity) {
        return {
            client: 'steam-ai-agent',
            instance: saaInstanceId(),
            identity: (identity && identity.identified) ? 'identified' : 'unidentified',
            identitySource: (identity && identity.identitySource) || null,
        };
    }
    // ══════════════════════════════════════════════════════════════════
    // pcHash8 / pcHubPost / 版本上报 / pushInsight / pushObservation（原文 L8595-L9079）
    // ══════════════════════════════════════════════════════════════════
    // ============================================================
    //  v1.27.0 结论回灌（把 agent 的洞察写回 data-hub）
    // ============================================================
    /** 稳定 hash：同样的内容 → 同样的 runId → 幂等 */
    function pcHash8(text) {
        let h = 0x811c9dc5;
        const s = String(text || '');
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
        }
        return h.toString(16).padStart(8, '0');
    }

    /** POST 请求（推送用）—— 与 GET 走同一套会话 + 设备签名 */
    async function pcHubPost(pathname, body) {
        const cfg = pcHubConfig();
        if (!cfg.baseUrl) throw new Error('NO_BASE_URL');
        if (!pcHubRouteAllowed(pathname, 'POST')) throw new Error('ROUTE_NOT_ALLOWED');
        const u = assertSafeRequestUrl(cfg.baseUrl + pathname, { allowPrivate: cfg.allowPrivate, allowAiEndpoint: true });
        if (u.protocol !== 'https:' && !cfg.allowHttp) throw new Error('INSECURE_BASE_URL');
        if (cfg.pat) return await pcHubPatRequest('POST', pathname, body || {});
        const auth = pcHubSyncAuth();
        if (!auth) throw new Error('NO_AUTH_LIB');
        const res = await auth.request(pathname, { method: 'POST', body: body || {} });
        if (!res || res.status < 200 || res.status >= 300) {
            const d = (res && res.data) || null;
            const code = (d && d.code) ? String(d.code) : '';
            const hint = (d && d.hint) ? String(d.hint) : '';
            const msg = (d && (d.error || d.message)) ? String(d.error || d.message) : ('HTTP ' + (res && res.status));
            throw new Error((code ? '[' + code + '] ' : '') + msg + (hint ? '（' + hint + '）' : ''));
        }
        if (!res.data) throw new Error('数据中枢返回的不是合法 JSON');
        return res.data;
    }

    // ============================================================
    //  v1.33.0 插件版本上报（D10 运营面板数据通道，docs §3.4–§3.5）
    // ============================================================
    // 口径纪律：
    //   · 只报**事实**（id/version/versionKnown/detectedBy/regDomain/lastSeen），
    //     不放 outdated / minVersion —— 契约会变，采信客户端会让历史样本口径全错，
    //     过旧判定由服务端按当前契约算。
    //   · 版本号来自 registerPlugin 注册表（@version 同源，不漂移），不做指纹采集。
    //   · 每日一次（当日首次运行时），失败静默不写「已报」标记，下次补传。
    //   · 唯一例外：绑定 Steam 账号成功后必报一次（reason='bind'，与开关无关）。
    //   · optout 是「失败静默降级」纪律的唯一例外：撤销失败 = 用户以为已删实际仍在，
    //     置 pendingOptout 重试并在设置面板可见。
    const PC_REPORT_KEY = 'sa_hub_plugin_report_v1';

    function pcReportState() {
        try {
            const raw = GM_getValue(PC_REPORT_KEY, '');
            const o = raw ? JSON.parse(raw) : {};
            return {
                enabled: o.enabled !== false,          // 默认勾选（§3.5.3 已拍板）
                lastReportDay: String(o.lastReportDay || ''),
                pendingOptout: !!o.pendingOptout,
            };
        } catch (e) {
            return { enabled: true, lastReportDay: '', pendingOptout: false };
        }
    }
    function pcReportSaveState(st) {
        try { GM_setValue(PC_REPORT_KEY, JSON.stringify(st)); } catch (e) { /* ignore */ }
    }
    /** 本地日期串（每日一次的「当日」口径） */
    function pcReportToday() {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    /** 构造上报清单：只含事实。不复用 getInstalledPlugins（那是给模型看的，含契约口径字段）。
     *  来源 = pcReadPluginRegistry()（本域 IDB + GM 跨域镜像）；探测型信号不进上报
     *  （12 插件全部已接入 registerPlugin，探测兜底只服务没有注册表的异常场景）。 */
    async function pcBuildVersionManifest(reason) {
        const registry = await pcReadPluginRegistry();
        const plugins = [];
        for (const [id, rec] of registry) {
            const version = rec && rec.version ? String(rec.version).trim() : '';
            plugins.push({
                id: String(id),
                version: version || null,                       // versionKnown=0 时为 null（不是空串）
                versionKnown: !!version,
                detectedBy: rec && rec.viaMirror ? 'registry-mirror' : 'registry',
                regDomain: (rec && rec.regDomain) || null,
                lastSeen: (rec && (rec.ts || rec.registeredAt)) || null,
            });
        }
        return {
            agentVersion: _v,
            domain: pcPanelDomain() || null,
            reason: reason === 'bind' ? 'bind' : 'scheduled',
            plugins,
        };
    }

    /**
     * 发送版本清单。失败抛错（调用方决定是否静默）。
     * 门禁：scheduled 只在开关勾选时发；bind 不看开关（§3.5.4 排障通道）。
     * scheduled 成功才写 lastReportDay（失败不写 → 下次补传）；bind 不写（每次绑定都报）。
     */
    async function pcSendVersionReport(reason) {
        const st = pcReportState();
        if (reason !== 'bind' && !st.enabled) return { skipped: true, reason: 'disabled' };
        const manifest = await pcBuildVersionManifest(reason);
        if (!manifest.plugins.length) return { skipped: true, reason: 'empty-registry' };
        await pcHubPost('/report/plugins', manifest);
        if (reason !== 'bind') {
            st.lastReportDay = pcReportToday();
            pcReportSaveState(st);
        }
        return { ok: true, count: manifest.plugins.length };
    }

    /** 撤销上报：删服务端该设备的全部版本记录。成功返回 true；失败置 pendingOptout。 */
    async function pcOptoutVersionReport() {
        const st = pcReportState();
        try {
            await pcHubPost('/report/plugins/optout', {});
            st.pendingOptout = false;
            pcReportSaveState(st);
            return true;
        } catch (e) {
            st.pendingOptout = true;
            pcReportSaveState(st);
            return false;
        }
    }

    /** 插件启动时的上报维护（每日一次 + 撤销重试；全部静默，绝不影响面板初始化） */
    async function pcReportStartup() {
        try { await pcHubResolveEndpointRemote(); } catch (e) { /* 回落常量 */ }
        const st = pcReportState();
        // ① 撤销重试：用户以为已删而实际仍在，必须补送达（静默纪律的唯一例外）
        if (st.pendingOptout) {
            try { await pcOptoutVersionReport(); } catch (e) { /* 下次再试 */ }
        }
        // ② 每日周期上报：当日已报过 → 跳过；失败不写标记，下次机会补传
        if (st.enabled && st.lastReportDay !== pcReportToday()) {
            try { await pcSendVersionReport('scheduled'); } catch (e) { /* 静默 */ }
        }
    }

    ToolRegistry.register({
        name: 'pushInsight',
        description: '把你分析出来的**结论**回灌到「数据中枢」(data-hub) —— 落进 insight / analysis_* 表，'
            + '成为可复算、可追溯的库资产（而不是只留在聊天记录里）。'
            + '适合：分析出「某厂商集中度偏高」「某系列还差 3 款」「这款每小时成本极低」这类**可复用的结论**时调用。'
            + '⚠️ 只上报**有依据的结论**，不要上报过程性废话；'
            + '同一份内容重复上报是幂等的（不会重复堆积），但换措辞会被当成新结论。'
            + 'runId 由工具自动生成（ai.insight:<账号>:<内容指纹>），调用方不用关心；'
            + '指纹覆盖标题/正文/类别/强度/指标/总结，**改了任何一项都算新结论**。'
            + '归属以「已认证的 Steam 账号」为准 —— 服务端只认它。'
            + '拿不准要不要落库时先用 dryRun 预演。',
        parameters: {
            type: 'object',
            properties: {
                steamid: { type: 'string', description: '结论所属账号 SteamID64；不传则用设置里的默认账号' },
                insights: {
                    type: 'array',
                    description: '结论列表（建议 1~10 条）',
                    items: {
                        type: 'object',
                        properties: {
                            title: { type: 'string', description: '结论标题（一句话，会进 insight 表）' },
                            message: { type: 'string', description: '结论正文：数据依据 + 口径说明' },
                            kind: { type: 'string', enum: ['value', 'warning', 'recommendation', 'library', 'playtime', 'wishlist', 'collection', 'profile', 'insight', 'risk', 'price', 'other'], description: '类别，默认 insight（取值域与服务端白名单一致）' },
                            severity: { type: 'string', enum: ['info', 'warn', 'strong'], description: '强度，默认 info' },
                            appid: { type: 'number', description: '关联的 appid（可选）' },
                        },
                    },
                },
                summary: { type: 'string', description: '本次结论的一句话总结（会写进 analysis_report.summary）' },
                metrics: { type: 'object', description: '本次分析算出的数值指标（键值对，如 {"never_played_pct":57.5}）' },
                dryRun: { type: 'boolean', description: '只预览将要上报的内容（runId / 条目 / 归属），不真正落库' },
            },
        },
        category: 'knowledge',
        enabled: () => !!pcHubConfig().baseUrl,
        async execute(params) {
            const cfg = pcHubConfig();
            if (!cfg.baseUrl) {
                return {
                    success: false,
                    error: '远程数据中枢已停用，本工具不可用。请在「设置 → 数据源 → 远程数据中枢」勾选启用。',
                    needConfig: true,
                };
            }
            const p = params || {};
            const list = Array.isArray(p.insights) ? p.insights : [];
            if (!list.length) {
                return { success: false, error: '没有要上报的结论（insights 为空）—— 没有结论就不要调用本工具' };
            }
            // 身份解析：显式参数 > 设置配置 > cookie 检测 > 库主账号回退
            const identity = await pcHubResolveIdentity(p.steamid);
            const acc = await pcHubAccounts();
            const sid = identity.steamId || 'global';
            // ⭐ 已认证会话的账号（服务端认可的归属）
            const sessSubject = pcHubSessionSubject();
            // ⭐ 内容指纹：**覆盖全部会落库的字段**。
            //    原来只算 [title, message, appid] → 改了 kind/severity、换了 metrics 或 summary，
            //    指纹不变 → 还是同一个 runId → 旧行被覆盖（类别/强度/指标被悄悄改写）。
            //    现在 kind/severity/metrics/summary 都在指纹里：内容真变了才算新结论。
            const fingerprint = JSON.stringify({
                items: list.map((x) => [
                    String(x.title || ''), String(x.message || ''), x.appid || 0,
                    String(x.kind || 'insight'), String(x.severity || 'info'),
                ]),
                metrics: (p.metrics && typeof p.metrics === 'object') ? p.metrics : {},
                summary: p.summary ? String(p.summary) : '',
            });
            // ⭐ 幂等键的身份维度：**会话账号优先**。
            //    sid 兜底成 'global' 时所有账号的同名结论共用一个 runId
            //    → 共享库里后写的覆盖先写的（跨用户覆盖）。
            const idKey = sessSubject || (/^\d{17}$/.test(sid) ? sid : 'global');
            const runId = `ai.insight:${idKey}:${pcHash8(fingerprint)}`;
            // payload.subject 以会话账号为准（服务端会拿它再比一次，必须一致）
            const subject = sessSubject || (/^\d{17}$/.test(sid) ? sid : null);
            const items = list.map((x) => ({
                kind: x.kind || 'insight',
                severity: x.severity || 'info',
                appid: x.appid || null,
                title: String(x.title || '').slice(0, 200),
                message: String(x.message || '').slice(0, 4000),
            }));
            const metrics = (p.metrics && typeof p.metrics === 'object') ? p.metrics : {};
            const report = p.summary ? { summary: String(p.summary).slice(0, 2000), payload: { source: 'steam-ai-agent' } } : null;
            // 身份冲突提示：本地解析出的账号与会话账号不一致时如实说明（不静默改写归属）
            const identityNote = identity.note
                || (sessSubject && /^\d{17}$/.test(sid) && sessSubject !== sid
                    ? `本地识别到的账号 ${sid} 与已认证会话账号 ${sessSubject} 不一致 —— 已按已认证账号归属上报`
                    : null);
            if (p.dryRun) {
                return {
                    success: true,
                    data: {
                        dryRun: true, runId, subject, items, metrics, report,
                        identitySource: identity.identitySource || null,
                        identityNote: identityNote || null,
                    },
                    summary: `预演：将上报 ${items.length} 条结论（run ${runId}）`
                        + (identityNote ? `｜⚠️ ${identityNote}` : ''),
                };
            }
            const payload = {
                runId,
                kind: 'ai.insight',
                subject,
                source: 'steam-ai-agent',
                agentVersion: _v,
                actor: saaActor(identity),
                owner: (acc && acc.owner) || null,
                items,
                metrics,
                report,
            };
            try {
                const r = await pcHubPost('/push/agent', payload);
                return {
                    success: true,
                    data: {
                        runId: r.runId, inserted: r.inserted, replaced: !!r.replaced, source: r.source,
                        subject: payload.subject,
                        identitySource: identity.identitySource || null,
                        identityNote: identityNote || null,
                    },
                    summary: `已回灌 ${payload.items.length} 条结论（run ${r.runId}）`
                        + (r.replaced ? '，同名 run 已覆盖（幂等）' : '')
                        + (identityNote ? `｜⚠️ ${identityNote}` : ''),
                };
            } catch (e) {
                return { success: false, error: pcHubErrorText(e, cfg) };
            }
        },
    });

    // ============================================================
    //  v1.28.0 观测上报（关键指标 + 游玩时长明细 → data-hub）
    // ============================================================
    // ⭐ 数据来源是 **Steam 官方 API**，不是从库里搬：
    //    · playtime_forever / playtime_2weeks 取原始分钟，零精度损失；
    //    · 库里缺的 playtime_2weeks（实测覆盖 0%）这里能补上；
    //    · 「未知」不会被折算成 0 —— 官方给了才算数。
    ToolRegistry.register({
        name: 'pushObservation',
        description: '把**游玩时长明细 + 关键指标**上报到「数据中枢」(data-hub) —— 落进 analysis_app / '
            + 'library_metric_daily（可复算、可追溯的库资产），供后续分析与趋势回看。'
            + '数据取自 Steam 官方 API（GetOwnedGames），因此是**当前最权威的时长**。'
            + '适合：用户说「把这次的时长/指标也存下来」「之后按周回看我的游玩变化」「导一份我的时长明细进库」。'
            + '⚠️ scope=partial（默认）只落分析产物区，安全；scope=full 才会尝试刷新事实表，'
            + '但服务端会校验「条目数不得少于库内已有快照」，数据不全时会自动降级并说明原因。'
            + '上报是幂等的：幂等键 = **内容指纹**（不含时间戳）—— 同一份时长数据重复上报走同一个 runId，'
            + '覆盖而不堆积；时长真的变了才会新增一行。'
            + '⚠️ lastPlayed 一律传「未知」（GetOwnedGames 不提供该字段），服务端会沿用库里的历史值，'
            + '不会把「从未游玩」写进事实表。',
        parameters: {
            type: 'object',
            properties: {
                steamid: { type: 'string', description: '账号 SteamID64；不传则用当前登录用户' },
                scope: { type: 'string', enum: ['partial', 'full'], description: 'partial=只落分析产物区（默认，安全）；full=尝试刷新事实表 owned_game（需通过服务端护栏）' },
                includeProfile: { type: 'boolean', description: '是否顺带上报画像级标量（未开封率/人格称号等，走 metrics → analysis_result）。默认 true' },
                dryRun: { type: 'boolean', description: '只预览将要上报的内容，不真正落库' },
            },
        },
        category: 'knowledge',
        enabled: () => !!pcHubConfig().baseUrl,
        async execute(params) {
            const cfg = pcHubConfig();
            if (!cfg.baseUrl) {
                return {
                    success: false,
                    error: '远程数据中枢已停用，本工具不可用。请在「设置 → 数据源 → 远程数据中枢」勾选启用。',
                    needConfig: true,
                };
            }
            const p = params || {};
            const scope = String(p.scope || 'partial').toLowerCase() === 'full' ? 'full' : 'partial';

            // ---- 取 Steam 官方时长（权威来源）----
            const apiKey = getSteamApiKey();
            if (!apiKey) {
                return {
                    success: false,
                    needsApiKey: true,
                    error: '此工具需要 Steam Web API Key。请引导用户点击对话中的「配置 Steam API Key」按钮，或打开设置面板填写 Key（可在 steamcommunity.com/dev 免费申请），配置完成后用户回复"已配置"，再重新调用本工具',
                };
            }
            // 身份解析：显式参数 > 设置配置 > cookie 检测 > **库主账号回退**
            //  ⭐ GetOwnedGames 是**公开 API**（只需 API Key，不需要浏览器登录态），
            //    所以回退到库主账号后照样能拉官方时长。
            const identity = await pcHubResolveIdentity(p.steamid);
            const steamId = identity.steamId;
            if (!steamId) {
                return { success: false, error: identity.note || '未提供也未检测到 SteamID：请在设置中心「接口服务」中配置 SteamID，或在参数中提供 steamid' };
            }
            let id64 = steamId;
            if (!/^\d{17}$/.test(steamId)) {
                try { id64 = await resolveVanityToId64(steamId, apiKey); }
                catch (e) { return { success: false, error: '自定义 ID 解析失败: ' + (e && e.message || e) }; }
                if (!id64) return { success: false, error: '自定义 ID "' + steamId + '" 解析失败（可能不存在）' };
            }

            let games = [];
            try {
                const resp = await gmFetch('https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=' + apiKey
                    + '&steamid=' + id64 + '&include_appinfo=0&format=json');
                const data = JSON.parse(resp);
                games = (data && data.response && data.response.games) || [];
            } catch (e) {
                return { success: false, error: '拉取 Steam 官方游戏列表失败：' + String(e && e.message || e) };
            }
            if (!games.length) {
                return {
                    success: false,
                    error: 'Steam 官方返回的游戏列表为空 —— 可能是资料隐私设置为「不公开游戏详情」。'
                        + '请到 Steam 资料 → 隐私设置 → 游戏详情改为「公开」后重试。',
                };
            }

            // ---- 组装观测段 ----
            const acc = await pcHubAccounts();
            const capturedAt = Date.now();
            const playtime = games.map((g) => ({
                appid: Number(g.appid),
                playtimeMin: Math.max(0, Math.round(Number(g.playtime_forever) || 0)),
                playtime2weeksMin: Math.max(0, Math.round(Number(g.playtime_2weeks) || 0)),
                // ⭐ lastPlayed = null（**未知**），不是 0。
                //    GetOwnedGames 不返回 last_played（那是 GetRecentlyPlayedGames）；
                //    而 0 在 data-hub 里有真实语义「从未游玩」——
                //    写 0 等于凭空造一个事实，覆盖事实表时还会把库里真实的 last_played 冲掉。
                //    服务端收到 null 会**沿用历史值**（不冲列）。
                lastPlayed: null,
            })).filter((g) => Number.isInteger(g.appid) && g.appid > 0);

            const totalMin = playtime.reduce((a, g) => a + g.playtimeMin, 0);
            const twoWeeksMin = playtime.reduce((a, g) => a + g.playtime2weeksMin, 0);
            const playedCount = playtime.filter((g) => g.playtimeMin > 0).length;
            const obsMetrics = {
                games_owned: playtime.length,
                games_played: playedCount,
                playtime_min_total: totalMin,
                playtime_min_2weeks: twoWeeksMin,
            };

            // ---- 画像级标量（走既有 metrics → analysis_result）----
            let profileMetrics = {};
            let profileNote = null;
            if (p.includeProfile !== false) {
                try {
                    const pr = await pcHubRequest('/profile/' + encodeURIComponent(id64), {});
                    const pf = pr.profile || pr.data || pr;
                    const lib = pf.library || {};
                    const ld = pf.ladder || {};
                    profileMetrics = {
                        profile_never_played_pct: ld.neverPlayedPct === undefined ? null : ld.neverPlayedPct,
                        profile_duration_evidence: lib.durationEvidence || null,
                        profile_games_measured: ld.measuredGames === undefined ? null : ld.measuredGames,
                        profile_total_hours: lib.totalHours === undefined ? null : lib.totalHours,
                        profile_value_per_hour_cny: (pf.value || {}).valuePerHourCny === undefined ? null : (pf.value || {}).valuePerHourCny,
                    };
                    if (lib.durationEvidence === 'missing') {
                        profileNote = '库内没有游玩时长数据（durationEvidence=missing）—— 未开封率类指标不可算，'
                            + '本次上报的时长来自 Steam 官方 API，是可信的';
                    }
                } catch (e) {
                    profileNote = '画像标量拉取失败（不影响时长上报）：' + String(e && e.message || e);
                }
            }

            if (p.dryRun) {
                return {
                    success: true,
                    data: {
                        dryRun: true, steamid: id64, scope,
                        playtimeItems: playtime.length,
                        obsMetrics, profileMetrics, profileNote,
                        identitySource: identity.identitySource || null,
                        identityNote: identity.note || null,
                        sample: playtime.slice(0, 5),
                    },
                    summary: '预演：将上报 ' + playtime.length + ' 款游戏的时长明细 + '
                        + Object.keys(obsMetrics).length + ' 个关键指标（scope=' + scope + '）'
                        + (identity.note ? `｜⚠️ ${identity.note}` : ''),
                };
            }

            // ---- 上报 ----
            const observations = {
                scope,
                steamid: id64,
                capturedAt,
                itemCount: playtime.length,
                metrics: obsMetrics,
                playtime,
            };
            // ⭐ 幂等键 = **内容指纹**，**必须剔除 capturedAt**：
            //    含了它，每次调用都是新 runId → analysis_run / analysis_app 每次新增一行，
            //    「重复上报不增长行数」就是假的（上一版正是这个坑，表会一路膨胀）。
            //    剔除后：同一份时长重复上报 → 同一 runId → 覆盖而非堆积；
            //    时长真的变了 → 指纹变了 → 新 runId（新一次观测，确实该新行）。
            const obsFingerprint = JSON.stringify({
                scope, steamid: id64, itemCount: observations.itemCount,
                metrics: obsMetrics, playtime,
            });
            const payload = {
                runId: 'ai.observation:' + id64 + ':' + pcHash8(obsFingerprint),
                kind: 'ai.observation',
                subject: id64,
                source: 'steam-ai-agent',
                agentVersion: _v,
                actor: saaActor(identity),
                owner: (acc && acc.owner) || null,
                items: [],
                metrics: profileMetrics,
                observations,
            };
            try {
                const r = await pcHubPost('/push/agent', payload);
                const ob = r.observations || {};
                const facts = ob.facts || {};
                return {
                    success: true,
                    data: {
                        runId: r.runId,
                        playtimeItems: ob.apps || 0,
                        metricsApplied: ob.metrics || 0,
                        factsApplied: !!facts.applied,
                        factsRows: facts.rows || 0,
                        factsReason: facts.reason || null,
                        profileNote,
                        identitySource: identity.identitySource || null,
                        identityNote: identity.note || null,
                    },
                    summary: '已上报 ' + (ob.apps || 0) + ' 条时长明细 + ' + (ob.metrics || 0) + ' 个关键指标'
                        + (facts.applied
                            ? '，并刷新了事实表（' + facts.rows + ' 行）'
                            : '（事实表未刷新：' + (facts.reason || '未声明 full scope') + '）')
                        + (identity.note ? `｜⚠️ ${identity.note}` : ''),
                };
            } catch (e) {
                return { success: false, error: pcHubErrorText(e, cfg) };
            }
        },
    });
    // ══════════════════════════════════════════════════════════════════
    // 消费桥读取 / 聚合适配（原文 L9557-L9607）
    // ══════════════════════════════════════════════════════════════════
    // ---- 宿主桥镜像（Steam-Spending-History-Classifier 写入 localStorage）---------
    // 仅 store 域同源可读：community 域是另一份 localStorage（按源隔离），读不到不是 bug。
    function spendBridgeRead() {
        if (pcCurrentDomain() !== PC_DOMAIN_STORE) return null;
        let raw = null;
        try { raw = pcLocalGet(SPEND_BRIDGE_KEY); } catch { return null; }
        if (!raw || typeof raw !== 'object' || raw.v == null) return null;
        const rows = Array.isArray(raw.rows)
            ? raw.rows.filter(r => r && r.category && r.category !== 'other').map(r => ({
                key: `${r.ts || r.date}|${r.total || ''}|${String(r.item || '').slice(0, 60)}`,
                ts: Number(r.ts) || null,
                date: r.date || '',
                item: r.item || '',
                type: r.type || '',
                category: r.category,
                currency: r.currency || null,
                amount: Number(r.amount) || 0,
                total: r.total || '',
                walletChange: r.walletChange || '',
                payment: r.payment || '',
                appid: r.appid || null,
                marketCount: Number(r.marketCount) || 1,
            }))
            : [];
        return {
            at: Number(raw.updatedAt) || 0,
            rows,
            complete: raw.complete === true,
            totalRows: Number(raw.totalRows) || rows.length,
            rowsSkipped: raw.rowsSkipped || null,
            truncated: raw.truncated === true,
            primaryCurrency: raw.primaryCurrency || null,
            aggregate: raw.aggregate && typeof raw.aggregate === 'object' ? raw.aggregate : null,
        };
    }

    /** 宿主只镜像了聚合（quota 降级）时的口径适配 */
    function spendBridgeAggregate(bridge) {
        const a = bridge && bridge.aggregate;
        if (!a) return null;
        const cur = SPEND_CURRENCIES.find(c => c.id === bridge.primaryCurrency) || null;
        return {
            currency: cur ? { id: cur.id, label: cur.label, symbol: cur.symbol } : null,
            netSpend: Math.round((Number(a.netSpend) || 0) * 100) / 100,
            grossSpend: Math.round((Number(a.grossSpend) || 0) * 100) / 100,
            refundTotal: Math.round((Number(a.refundTotal) || 0) * 100) / 100,
            categories: Array.isArray(a.categories) ? a.categories : [],
            otherCount: Number(a.otherCount) || 0,
            monthly: Array.isArray(a.monthly) ? a.monthly : [],
        };
    }
    // ══════════════════════════════════════════════════════════════════
    // 设置页：版本契约 + 插件列表 + 数据中枢 UI（原文 L13862-L14187）
    // ══════════════════════════════════════════════════════════════════
            const render = () => {
                const am = pcDataSourceAuthMap();
                // v1.30.2 域感知：注册表按域隔离，跨域读不到是正常现象而非「未安装」
                const curDom = pcPanelDomain();
                const domChip = curDom
                    ? `<span style="display:inline-block;margin-left:8px;padding:1px 8px;border-radius:8px;font-size:10px;font-weight:600;background:#1e293b;color:#7dd3fc;border:1px solid #334155;">当前面板：${curDom === 'store' ? '商店域 store' : '社区域 community'}</span>`
                    : '';
                let html = `<div class="sa-set-pane-header">
                    <div>
                        <div class="sa-set-pane-title">数据源授权${domChip}</div>
                        <div class="sa-set-pane-desc">选择 AI 可以读取哪些插件的本地缓存。数据仅存于本机，不做任何上传。</div>
                    </div>
                </div>`;

                // 套件完整性
                let famHtml = '';
                for (const [fam, list] of byFamily) {
                    const inst = list.filter(p => registry.has(p.id)).length;
                    const okAll = inst === list.length;
                    famHtml += `<div style="display:flex;align-items:center;gap:6px;margin-bottom:3px;">
                        <span style="font-size:11px;color:#94a3b8;">${escapeHtml((famLabels[fam] && famLabels[fam].label) || fam)}</span>
                        <span style="font-size:10px;font-weight:700;color:${okAll ? '#4ade80' : '#fbbf24'};">${inst}/${list.length}</span>
                        <span style="font-size:10px;color:#64748b;">${okAll ? '已装齐' : '未装齐'}</span>
                    </div>`;
                }
                html += `<div class="sa-settings-section">
                    <div class="sa-settings-section-title">${getIcon('stats', 15)} 套件完整性</div>
                    ${famHtml}
                    <div class="sa-form-hint" style="margin-top:6px;">「已装齐」按插件注册表的实际版本判定；未注册的插件只能探测到「存在」，版本显示为 —。注册表按域隔离（账户系/核心系在商店域、好友系/徽章系在社区域），跨域注册经 GM 存储镜像自动合并显示为「来自 XX 域 · 镜像」。</div>
                </div>`;

                // 插件列表
                html += `<div class="sa-settings-section">
                    <div class="sa-settings-section-title" style="display:flex;align-items:center;">
                        ${getIcon('gamepad', 15)} 插件数据源
                        <span style="margin-left:auto;display:flex;gap:6px;">
                            <button class="sa-btn sa-btn-secondary" id="sa-src-all-on" style="padding:3px 10px;font-size:10px;">全部共享</button>
                            <button class="sa-btn sa-btn-secondary" id="sa-src-all-off" style="padding:3px 10px;font-size:10px;">全部关闭</button>
                        </span>
                    </div>`;

                for (const [fam, list] of byFamily) {
                    html += `<div class="sa-src-group">
                        <div class="sa-src-group-title">${escapeHtml((famLabels[fam] && famLabels[fam].label) || fam)}
                            <span class="sa-src-count">${list.filter(p => registry.has(p.id)).length}/${list.length} 已装</span>
                        </div>`;
                    for (const p of list) {
                        const reg = registry.get(p.id);
                        const installed = !!reg;
                        const viaMirror = !!(reg && reg.viaMirror);
                        const version = reg ? reg.version : null;
                        const outdated = version && p.minVersion ? pcCompareVersion(version, p.minVersion) < 0 : false;
                        const allowed = am[p.id] ? am[p.id].allowed : true;
                        let badge = '';
                        if (installed && viaMirror) {
                            // v1.30.3 跨域镜像：注册来自另一域的 IndexedDB，经 GM 存储镜像合并显示
                            const dn = reg.regDomain === 'community' ? '社区域' : (reg.regDomain === 'store' ? '商店域' : '他域');
                            badge = `<span class="sa-src-badge off" title="该插件在${dn}页面运行时注册，注册表经 GM 存储跨域镜像到本面板显示（版本号取自注册记录）。">来自${dn} · 镜像</span>`;
                        }
                        else if (!installed) {
                            // v1.30.2 域感知：未注册且契约标明注册在其他域 → 提示去对应域确认，不误报「未安装」
                            const pd = p.domain;
                            if (pd && pd !== 'both' && curDom && pd !== curDom) {
                                const domName = ({ store: '商店域', community: '社区域', steamdb: 'SteamDB 域' })[pd] || pd;
                                badge = `<span class="sa-src-badge off" title="该插件运行在${domName}，注册写在${domName}的 IndexedDB（按域隔离），当前域读不到，且跨域镜像里也没有（可能还没在该域运行过）。到${domName}页面打开一次插件页面即可。">需在${domName}确认</span>`;
                            } else {
                                badge = '<span class="sa-src-badge none">未安装</span>';
                            }
                        }
                        else if (outdated) badge = `<span class="sa-src-badge old">版本过旧（需 ${escapeHtml(p.minVersion)}）</span>`;
                        else if (version) badge = '<span class="sa-src-badge ok">已启用</span>';
                        else badge = '<span class="sa-src-badge off">已检测 · 版本未知</span>';
                        html += `<div class="sa-src-row${allowed ? '' : ' is-off'}" data-id="${escapeHtml(p.id)}">
                            <span class="sa-src-name">${escapeHtml(p.name)}</span>
                            <span class="sa-src-ver">${version ? 'v' + escapeHtml(version) : '—'}</span>
                            ${badge}
                            <label class="sa-src-switch" title="允许 AI 读取该插件的数据">
                                <input type="checkbox" data-src="${escapeHtml(p.id)}"${allowed ? ' checked' : ''}>
                                <span class="sa-src-track"><span class="sa-src-thumb"></span></span>
                            </label>
                        </div>`;
                    }
                    html += '</div>';
                }
                html += `<div class="sa-form-hint" style="margin-top:4px;">关闭后 AI 读取该插件数据会被明确拒绝并提示你回来开启；其他插件不受影响。</div>
                </div>`;

                // ═══ v1.30.0 远程数据中枢（data-hub）═══
                // v1.26 的做法是「端口 + 手填 token」（token 从 C:/sqlite-data/token 复制粘贴）——
                // 远程托管后这个体验不合理：地址填一次即可，身份与凭据由插件自己搞定
                // （设备密钥 + Steam 身份认证 → 换会话），**不再让用户接触任何 token**。
                const hub = pcHubConfig();
                const hubReport = (function () { try { return pcReportState(); } catch (e) { return { enabled: true, pendingOptout: false }; } })();
                const hubState = (function () {
                    try {
                        const a = pcHubAuthLib();
                        return a ? a.getState() : null;
                    } catch (e) { return null; }
                })();
                html += `<div class="sa-settings-section">
                    <div class="sa-settings-section-title">${getIcon('download', 15)} 远程数据中枢（data-hub）</div>
                    <div class="sa-form-group">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                            <input type="checkbox" id="sa-hub-enabled" ${hub.disabled ? '' : 'checked'}> 启用远程数据中枢（默认开启，使用默认地址）
                        </label>
                    </div>
                    <div class="sa-form-group">
                        <label>服务地址</label>
                        <input class="sa-form-input" id="sa-hub-url" type="text" value="${escapeHtml(hub.explicitBaseUrl)}" placeholder="默认：${escapeHtml(PC_HUB_DEFAULT_BASE_URL)}（留空即用默认）" autocomplete="off" spellcheck="false">
                        <div class="sa-form-hint">${hub.isDefaultUrl
                            ? `当前使用默认地址 <code>${escapeHtml(hub.baseUrl)}</code>（留空即为默认；默认地址支持远程热更）`
                            : `当前使用自定义地址 <code>${escapeHtml(hub.baseUrl)}</code>`}。填一次即可；不再需要手动复制令牌 —— 插件会用设备密钥 + Steam 身份认证自动换取会话。</div>
                    </div>
                    <div class="sa-form-group">
                        <label>个人访问令牌 PAT（可选）</label>
                        <input class="sa-form-input" id="sa-hub-pat" type="text" value="${escapeHtml(hub.pat)}" placeholder="hpat_…（留空则走 Steam 账号绑定会话）" autocomplete="off" spellcheck="false">
                        <div class="sa-form-hint">填了 PAT 就用令牌查库，<b>不需要登录 Steam、也不需要绑定设备</b>（令牌由服务端 <code>hub auth pat create --scopes=read,query</code> 签发）。权限按令牌走：不带 steamid 的令牌只能读公共数据（<code>v_public_*</code> 视图与公共表），问个人库会明确提示「令牌未绑定账号」；带 <code>--subject</code> 的令牌才能读个人数据。令牌只放请求头，不进 URL、不写日志。</div>
                    </div>
                    <div class="sa-form-group">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                            <input type="checkbox" id="sa-hub-allow-http" ${hub.allowHttp ? 'checked' : ''}> 允许明文 HTTP（仅内网调试）
                        </label>
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-top:4px;">
                            <input type="checkbox" id="sa-hub-allow-private" ${hub.allowPrivate ? 'checked' : ''}> 允许内网 / 本机地址（自建服务器）
                        </label>
                    </div>
                    <div class="sa-form-group">
                        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                            <input type="checkbox" id="sa-hub-report" ${hubReport.enabled ? 'checked' : ''}> 上报插件版本信息（默认开启）
                        </label>
                        <div class="sa-form-hint" style="margin-top:4px;">开启后每日上报一次本机已装插件的版本号，用于统计版本分布与排查问题。关闭后不再每日上报，服务端已存的记录会一并删除。<b>但每次绑定 Steam 账号时仍会附带一次版本清单</b>，用于绑定问题的排查。</div>
                        ${hubReport.pendingOptout
                            ? `<div class="sa-form-hint" style="margin-top:2px;"><span style="color:#fbbf24;">⚠ 服务端版本记录尚未删除（上次撤销未送达），下次启动自动重试</span></div>`
                            : ''}
                    </div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        <button class="sa-btn sa-btn-secondary" id="sa-hub-save" style="flex:1;justify-content:center;">保存</button>
                        <button class="sa-btn sa-btn-secondary" id="sa-hub-test" style="flex:1;justify-content:center;">测试连接</button>
                        <button class="sa-btn sa-btn-secondary" id="sa-hub-reset" style="flex:1;justify-content:center;">恢复默认地址</button>
                        <button class="sa-btn sa-btn-primary" id="sa-hub-bind" style="flex:1;justify-content:center;">绑定 Steam 账号</button>
                    </div>
                    <div id="sa-hub-status" class="sa-form-hint" style="margin-top:6px;"></div>
                    <div class="sa-form-hint" style="margin-top:4px;">
                        账号状态：${hub.pat
                            ? `已配置 PAT <code>${escapeHtml(hub.pat.slice(0, 9))}…</code>（走令牌，不依赖 Steam 登录与设备绑定）`
                            : hubState && hubState.subject
                                ? `已绑定 <code>${escapeHtml(hubState.subject)}</code>`
                                : '<span style="color:#fbbf24;">未绑定（点「绑定 Steam 账号」走一次 Steam 登录，或直接填上面的 PAT）</span>'}
                    </div>
                </div>`;
                pane.innerHTML = html;

                // 事件：勾选即写 GM
                pane.querySelectorAll('input[data-src]').forEach((input) => {
                    input.addEventListener('change', () => {
                        const auth = pcLoadAuth();
                        const id = input.getAttribute('data-src');
                        auth.sources[id] = input.checked;
                        pcSaveAuth(auth);
                        const row = input.closest('.sa-src-row');
                        if (row) row.classList.toggle('is-off', !input.checked);
                        toast(input.checked ? '已允许共享该插件数据' : '已关闭该插件数据共享', 'success');
                    });
                });
                const setAll = (on) => {
                    const auth = pcLoadAuth();
                    for (const p of (contract.plugins || [])) auth.sources[p.id] = on;
                    pcSaveAuth(auth);
                    render();
                    toast(on ? '已允许全部插件数据共享' : '已关闭全部插件数据共享', 'success');
                };
                const allOn = pane.querySelector('#sa-src-all-on');
                const allOff = pane.querySelector('#sa-src-all-off');
                if (allOn) allOn.addEventListener('click', () => setAll(true));
                if (allOff) allOff.addEventListener('click', () => setAll(false));

                // ---- 远程数据中枢：保存 + 测试连接 + 绑定 Steam 账号 ----
                const hubUrlEl = pane.querySelector('#sa-hub-url');
                const hubPatEl = pane.querySelector('#sa-hub-pat');
                const hubEnabledEl = pane.querySelector('#sa-hub-enabled');
                const hubHttpEl = pane.querySelector('#sa-hub-allow-http');
                const hubPrivateEl = pane.querySelector('#sa-hub-allow-private');
                const hubReportEl = pane.querySelector('#sa-hub-report');
                const hubStatusEl = pane.querySelector('#sa-hub-status');
                const hubSaveBtn = pane.querySelector('#sa-hub-save');
                const hubTestBtn = pane.querySelector('#sa-hub-test');
                const hubResetBtn = pane.querySelector('#sa-hub-reset');
                const hubBindBtn = pane.querySelector('#sa-hub-bind');
                const readHubForm = () => ({
                    baseUrl: String(hubUrlEl && hubUrlEl.value || '').trim(),
                    pat: String(hubPatEl && hubPatEl.value || '').trim(),
                    disabled: !(hubEnabledEl && hubEnabledEl.checked),
                    allowHttp: !!(hubHttpEl && hubHttpEl.checked),
                    allowPrivate: !!(hubPrivateEl && hubPrivateEl.checked),
                    report: !!(hubReportEl && hubReportEl.checked),
                });
                const hubStatus = (text, color) => {
                    if (hubStatusEl) hubStatusEl.innerHTML = `<span style="color:${color};">${escapeHtml(text)}</span>`;
                };
                /** 地址合法性（保存前先挡一道，别等请求时才炸）。空地址合法 = 回落默认。 */
                const validateHubUrl = (form) => {
                    if (form.disabled) return '';   // 整体停用：地址随便填都不生效
                    if (!form.baseUrl) return '';   // 空 = 回落默认地址（§3.5.1「不改」与「显式清空」同义）
                    let u;
                    try { u = new URL(form.baseUrl); } catch (e) { return '地址不合法（要带 https://）'; }
                    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '只支持 http / https';
                    if (u.protocol === 'http:' && !form.allowHttp) return '明文 HTTP 需要先勾选「允许明文 HTTP」';
                    if (u.username || u.password) return '地址里不要带账号密码';
                    if (/\/(search|app|push|ingest|query|table)\b/.test(u.pathname)) return '地址只填到根路径（不要带接口路径）';
                    return '';
                };
                /** PAT 形状校验（不做网络校验 —— 那一步交给「测试连接」）。
                 *  只挡明显贴错的：忘了带 hpat_ 前缀、把整行命令贴上来了。 */
                const validateHubPat = (form) => {
                    if (!form.pat) return '';   // 空 = 走 Steam 绑定会话
                    if (!/^hpat_/.test(form.pat)) return 'PAT 应以 hpat_ 开头（在服务端执行 hub auth pat create 取得）';
                    if (form.pat.length < 40) return 'PAT 长度不对（应为 hpat_ + 40 位）；粘贴时可能被截断了';
                    if (/[\s]/.test(form.pat)) return 'PAT 里不能有空格 / 换行';
                    return '';
                };
                /** 上报开关变化处理：关闭 → 立即发 optout（撤销必须送达，失败置 pendingOptout） */
                const applyReportToggle = async (on) => {
                    const st = pcReportState();
                    st.enabled = !!on;
                    pcReportSaveState(st);
                    if (!on) {
                        hubStatus('正在删除服务端版本记录…', '#94a3b8');
                        const ok = await pcOptoutVersionReport();
                        hubStatus(ok ? '已停止每日上报，服务端记录已删除（绑定时仍会附带一次）' : '撤销请求失败：服务端记录尚未删除，下次启动自动重试', ok ? '#4ade80' : '#fbbf24');
                    } else {
                        hubStatus('已开启每日版本上报', '#4ade80');
                    }
                };
                if (hubSaveBtn) {
                    hubSaveBtn.addEventListener('click', async () => {
                        const form = readHubForm();
                        const bad = validateHubUrl(form) || validateHubPat(form);
                        if (bad) { hubStatus(bad, '#fbbf24'); return; }
                        pcSaveHubConfig(form);
                        pcHubSyncAuth();
                        // 上报开关独立保存（不随地址保存失败而丢）
                        const prev = pcReportState();
                        if (prev.enabled !== form.report) await applyReportToggle(form.report);
                        const eff = pcHubConfig();
                        hubStatus(eff.disabled
                            ? '已停用远程数据中枢'
                            : `已保存（当前生效：${eff.baseUrl}${eff.isDefaultUrl ? ' · 默认地址' : ''}${eff.pat ? ' · PAT 直连' : ' · Steam 绑定会话'}）`, '#4ade80');
                        toast('远程数据中枢配置已保存', 'success');
                    });
                }
                if (hubResetBtn) {
                    hubResetBtn.addEventListener('click', () => {
                        // 恢复默认 = 清空显式地址（回落默认：远程热更 → 内置常量）
                        if (hubUrlEl) hubUrlEl.value = '';
                        const form = readHubForm();
                        pcSaveHubConfig(form);
                        pcHubSyncAuth();
                        const eff = pcHubConfig();
                        hubStatus(`已恢复默认地址（${eff.baseUrl}）`, '#4ade80');
                    });
                }
                if (hubReportEl) {
                    // 上报开关即时生效：关闭 → 立即发 optout（撤销必须送达，失败置 pendingOptout）
                    hubReportEl.addEventListener('change', () => {
                        applyReportToggle(hubReportEl.checked).catch(() => { /* 静默 */ });
                    });
                }
                if (hubTestBtn) {
                    hubTestBtn.addEventListener('click', async () => {
                        const form = readHubForm();
                        const bad = validateHubUrl(form) || validateHubPat(form);
                        if (bad) { hubStatus(bad, '#fbbf24'); return; }
                        pcSaveHubConfig(form);
                        hubStatus('正在连接…', '#94a3b8');
                        try {
                            // 用免鉴权的 /health 探测：还没绑账号也能先确认地址通不通
                            const r = await pcHubPing();
                            // 配了 PAT 就顺带验一次令牌（/whoami 是最便宜的自检：能一次看出
                            // 令牌有效期、scope、有没有绑定 steamid —— 这三样决定了模型能问什么）
                            if (form.pat) {
                                const who = await pcHubRequest('/whoami', {});
                                const scopes = (who.scopes || []).join(',') || '无';
                                hubStatus(`连接正常：schema v${r.schemaVersion} · PAT 有效`
                                    + `（scope=${scopes}${who.subject ? ' · 已绑定 ' + who.subject : ' · 未绑定账号，仅公共数据'}）`, '#4ade80');
                                return;
                            }
                            const hubSt = (function () { try { const a = pcHubAuthLib(); return a ? a.getState() : null; } catch (e) { return null; } })();
                            hubStatus(`连接正常：schema v${r.schemaVersion}${hubSt && hubSt.subject
                                ? ` · 已绑定 ${hubSt.subject}，链路与账号状态均正常`
                                : '（地址连通；还没绑定账号，点「绑定 Steam 账号」完成认证）'}`, '#4ade80');
                        } catch (e) {
                            hubStatus(pcHubErrorText(e, form), '#fbbf24');
                        }
                    });
                }
                if (hubBindBtn) {
                    hubBindBtn.addEventListener('click', async () => {
                        const form = readHubForm();
                        const bad = validateHubUrl(form);
                        if (bad) { hubStatus(bad, '#fbbf24'); return; }
                        pcSaveHubConfig(form);
                        const auth = pcHubSyncAuth();
                        if (!auth) { hubStatus('认证库未加载（saa-auth.lib.js）—— 请更新插件', '#fbbf24'); return; }
                        hubStatus('请在弹窗里登录 Steam…', '#94a3b8');
                        try {
                            const r = await auth.loginWithSteam({
                                onStatus: (st) => {
                                    if (st === 'waiting-steam') hubStatus('请在弹窗里完成 Steam 登录…', '#94a3b8');
                                    else if (st === 'exchanging') hubStatus('正在换取会话…', '#94a3b8');
                                },
                            });
                            hubStatus(`已绑定 Steam 账号 ${r.steamid}`, '#4ade80');
                            toast('Steam 账号绑定成功', 'success');
                            // ★ v1.33.0 绑定时附带一次版本清单（reason='bind'）：与开关状态无关，
                            //   绑定是用户明确发起的中枢交互，附版本快照用于绑定排障；静默失败不影响绑定结果。
                            try { pcSendVersionReport('bind').catch(() => {}); } catch (e) { /* ignore */ }
                            // ★ v1.39.0 绑定成功立即推拉一次（不绕暂停开关）：
                            //   清掉站点数据后本机记忆为空，重新绑定同一账号要能从 data-hub 找回 active 记忆。
                            try { memorySyncNow().catch(() => {}); } catch (e) { /* ignore */ }
                            try { render(); } catch (e) { /* ignore */ }
                        } catch (e) {
                            hubStatus(pcHubErrorText(e, form), '#fbbf24');
                        }
                    });
                }
            };
    }

    // 归档内容保持“只定义不调用”，避免误装时与主脚本重复请求/重复注册。
    void __archivedRemovedFeatures;
})();
