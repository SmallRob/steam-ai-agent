/* =====================================================================
 * Steam 插件缓存探针（community 域）—— 好友等级数据排障用
 * =====================================================================
 * 用法：在 steamcommunity.com 任意页面按 F12 打开控制台，整段粘贴回车。
 * 输出：各插件 IDB 的关键缓存存在性 / 条数 / 信封 TTL / 时间戳 / 值形态。
 * 把控制台输出发回给 AI 即可定位「好友等级查不到」卡在哪一环。
 *
 * 排障背景（2026-10-21）：
 *   「好友谁等级超过 200」三轮测试的结论——
 *   · v1.31.0 已修 digest bug（sfd_level_cache 错用数组 digest 只吐键名）
 *   · 现存问题 = 数据可用性：sbc_friends_leaderboard_v1 与 sfd_level_cache
 *     在本机缺失/过期，AI 路由正确但无米下锅
 * ===================================================================== */
(async function probeSteamPluginCaches() {
    'use strict';
    if (location.hostname !== 'steamcommunity.com') {
        console.warn('%c[缓存探针] 请在 steamcommunity.com 页面运行（当前：' + location.hostname + '）', 'color:#fbbf24');
        return;
    }
    console.log('%c[缓存探针] community 域插件缓存巡检开始…', 'color:#4ade80;font-weight:bold');

    // ⚠️ 门禁（勿放宽）：绝不带版本号盲开——open(name) 在库不存在时会以 version=1
    // 建出零 object store 的空壳（sglv_kv / sffa_kv 事故根因）。
    // 先 indexedDB.databases() 确认存在，再以当前版本号打开（同版本不触发 upgradeneeded）。
    const openDb = async (name) => {
        if (typeof indexedDB.databases !== 'function') {
            console.warn('[缓存探针] indexedDB.databases() 不可用，拒绝盲开:', name);
            return null;
        }
        const dbs = await indexedDB.databases();
        const hit = Array.isArray(dbs) && dbs.find(d => d && d.name === name);
        if (!hit) return null;
        return new Promise((resolve) => {
            let req;
            try { req = indexedDB.open(name, hit.version); } catch (e) { return resolve(null); }
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        });
    };
    const getAllKeys = (db, store) => new Promise((resolve) => {
        if (!db || !db.objectStoreNames.contains(store)) return resolve(null);
        try {
            const r = db.transaction(store, 'readonly').objectStore(store).getAllKeys();
            r.onsuccess = () => resolve(r.result || []);
            r.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
    });
    const getKey = (db, store, key) => new Promise((resolve) => {
        try {
            const r = db.transaction(store, 'readonly').objectStore(store).get(key);
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => resolve(undefined);
        } catch (e) { resolve(undefined); }
    });

    // 值形态摘要：裸值 / 信封 / 条数 / 时间戳
    function brief(v) {
        if (v === undefined) return { present: false, note: '键不存在' };
        if (v === null) return { present: true, note: '值为 null' };
        const isEnv = typeof v === 'object' && v !== null && ('data' in v || 'expiresAt' in v) && !Array.isArray(v);
        const payload = isEnv ? v.data : v;
        const out = {
            present: true,
            shape: isEnv ? 'TTL信封{data,expiresAt}' : (Array.isArray(payload) ? '裸数组' : (typeof payload === 'object' ? '裸对象' : typeof payload)),
        };
        if (isEnv) {
            out.updatedAt = v.updatedAt || null;
            out.expiresAt = v.expiresAt || null;
            if (out.expiresAt) out.expired = out.expiresAt < Date.now();
        }
        if (payload && typeof payload === 'object') {
            if (Array.isArray(payload)) { out.count = payload.length; }
            else {
                const keys = Object.keys(payload);
                out.keyCount = keys.length;
                out.sampleKeys = keys.slice(0, 6);
                if (payload.rows) out.rowsCount = Array.isArray(payload.rows) ? payload.rows.length : null;
                if (payload.fetchedAt) out.fetchedAt = payload.fetchedAt;
                if (payload.updatedAt) out.payloadUpdatedAt = payload.updatedAt;
                // 等级映射抽样（脱敏：只看数值形态，不输出完整 SteamID）
                const sample = keys.slice(0, 3).map(k => {
                    const lv = payload[k];
                    return { valType: typeof lv, level: Number((lv && typeof lv === 'object') ? lv.level : lv) || 0 };
                });
                out.valueSamples = sample;
            }
        } else if (payload != null) {
            out.scalar = String(payload).slice(0, 50);
        }
        return out;
    }

    const report = {};
    // [库名, store, 关注键（null=只列全部键名）]
    const targets = [
        ['sfd_storage', 'kv', ['sfd_cached_friends_data', 'sfd_level_cache', 'sfd_family_cache', 'sfd_vac_cache', 'sfd_cached_own_profile']],
        ['sbc_pro_cache', 'gameData', ['sbc_friends_leaderboard_v1', 'cardDatabase']],
        ['steam_social_db', 'kv', ['level', 'roster', 'fcount', 'snaps', 'libpriv', 'vac']],
        ['sf_activity_db', 'kv', null],
        ['sglv_plugin_host_storage', 'kv', null],   // 插件注册表（跨域镜像对照）
    ];
    for (const [dbName, store, watchKeys] of targets) {
        const db = await openDb(dbName);
        if (!db) { report[dbName] = { error: 'DB 打不开或不存在' }; continue; }
        const allKeys = await getAllKeys(db, store);
        if (allKeys == null) { report[dbName] = { error: 'store "' + store + '" 不存在' }; continue; }
        const entry = { store, totalKeys: allKeys.length, keysSample: allKeys.slice(0, 20).map(String) };
        if (watchKeys) {
            entry.watched = {};
            for (const k of watchKeys) {
                if (!allKeys.map(String).includes(k)) { entry.watched[k] = { present: false, note: '键不存在（缓存从未生成或已被清理）' }; continue; }
                entry.watched[k] = brief(await getKey(db, store, k));
            }
        }
        report[dbName] = entry;
        try { db.close(); } catch (e) {}
    }

    // localStorage 桥（SAA 桥键）
    const bridges = {};
    for (const k of Object.keys(localStorage)) {
        if (k.indexOf('__saa_bridge_') === 0) {
            let meta = null;
            try {
                const v = JSON.parse(localStorage.getItem(k));
                meta = { updatedAt: v.updatedAt || null, complete: v.complete, partial: v.partial, rows: Array.isArray(v.rows) ? v.rows.length : null };
            } catch (e) { meta = { parse: '失败' }; }
            bridges[k] = meta;
        }
    }
    report['__localStorage__'] = { saaBridgeKeys: bridges };

    console.log('%c[缓存探针] 结果如下（JSON，可直接复制发回）：', 'color:#4ade80;font-weight:bold');
    console.log(JSON.stringify(report, null, 2));
    window.__CACHE_PROBE_RESULT__ = report;
    return '探针完成：结果已存 window.__CACHE_PROBE_RESULT__，控制台已打印 JSON';
})();
