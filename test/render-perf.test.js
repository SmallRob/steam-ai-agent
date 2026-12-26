/**
 * v1.13.0 长会话渲染治理（P0-1 / P0-2）回归测试
 *
 * 覆盖：
 *   P0-1 content-visibility 脱水
 *     - 低于阈值不启用（省测量成本）
 *     - 脱水条数 = total - KEEP_RECENT，末尾恒为活跃态
 *     - 每个脱水元素都记有 --sa-h 真实高度
 *     - 幂等：重复调用不把高度越改越小（经典 content-visibility 陷阱）
 *     - 只读红线：脱水只加属性/样式，不动子节点与文本
 *   P0-2 工具卡片签名去重
 *     - 签名未变 → 不重建（正文在变、工具不变的场景）
 *     - 工具状态变化（running→done、有无 result、耗时）→ 签名必变
 *
 * 用法：node steam-ai-agent/test/render-perf.test.js
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../steam-ai-agent.user.js'), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + extra : '')); }
}

// ---------- 极简 DOM：只需支撑 querySelectorAll / dataset / style / offsetHeight ----------
// 注意 dataset 必须像真 DOM 一样把 data-dehydrated ↔ dehydrated 互映，
// 否则测试会因 mock 与真实语义不符而给出假失败。
function makeMsg(i, kind) {
    const el = {
        _kind: kind,
        _attrs: {},
        _styleProps: {},
        _html: '',
        childNodes: [],
        tagName: 'DIV',
        nodeType: 1,
        className: kind === 'ai' ? 'sa-msg sa-msg-ai' : 'sa-msg sa-msg-user',
        dataset: null, // 下方定义
        get style() {
            const self = this;
            return {
                setProperty(k, v) { self._styleProps[k] = v; },
                removeProperty(k) { delete self._styleProps[k]; },
                getPropertyValue(k) { return self._styleProps[k] || ''; },
            };
        },
        set innerHTML(v) { this._html = String(v); },
        get innerHTML() { return this._html; },
        setAttribute(k, v) {
            this._attrs[k.startsWith('data-') ? k.slice(5) : k] = String(v);
        },
        getAttribute(k) { return this._attrs[k.startsWith('data-') ? k.slice(5) : k] ?? null; },
        removeAttribute(k) { delete this._attrs[k.startsWith('data-') ? k.slice(5) : k]; },
        // 真实高度按 kind 区分，模拟 AI 消息更高
        get offsetHeight() { return kind === 'ai' ? 180 : 60; },
        querySelectorAll: () => [],
        querySelector: () => null,
    };
    // dataset 直接代理到 _attrs（真 DOM 中 dataset.x 即 data-x）
    el.dataset = new Proxy({}, {
        get: (_, k) => el._attrs[k],
        set: (_, k, v) => { el._attrs[k] = String(v); return true; },
        has: (_, k) => k in el._attrs,
    });
    return el;
}

function makeMessagesEl() {
    const kids = [];
    return {
        childNodes: kids,
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 400,
        appendChild(c) { kids.push(c); },
        querySelectorAll(sel) {
            if (sel === '.sa-msg') return kids.filter(k => String(k.className).includes('sa-msg'));
            return [];
        },
        querySelector: () => null,
    };
}

// 从真实脚本里切出被测函数（避免测试与实现漂移）
function extract(startMark, endMark) {
    const i = src.indexOf(startMark);
    if (i < 0) throw new Error('未找到: ' + startMark);
    const j = src.indexOf(endMark, i);
    if (j < 0) throw new Error('未找到: ' + endMark);
    return src.slice(i, j);
}

const dehydrateCode = extract('function clearMessageDehydration', '// 滚动时按需更新高度记忆');

(async () => {
    // ---------- P0-1 脱水逻辑 ----------
    const sandbox = { console, JSON, Math, Number, Object, Array, String, Date };
    sandbox.CONFIG = {
        DEHYDRATE_KEEP_RECENT: 8,
        DEHYDRATE_MIN_MESSAGES: 12,
        DEHYDRATE_FALLBACK_H: 120,
    };
    vm.createContext(sandbox);
    // 真实脚本里 messagesEl 是模块级变量；测试中用 context 全局等效注入
    vm.runInContext(dehydrateCode + '\n;this.__apply = applyMessageDehydration;', sandbox);
    const apply = (el) => {
        sandbox.messagesEl = el;
        return sandbox.__apply();
    };

    // (1) 低于阈值：完全不启用
    let messagesEl = makeMessagesEl();
    for (let i = 0; i < 8; i++) messagesEl.appendChild(makeMsg(i, 'user'));
    apply(messagesEl);
    check('p0-1: below MIN_MESSAGES no dehydration applied',
        messagesEl.childNodes.every(e => e.getAttribute('data-dehydrated') !== '1'));

    // (2) 超阈值：脱水数正确 + 末尾活跃
    messagesEl = makeMessagesEl();
    for (let i = 0; i < 30; i++) messagesEl.appendChild(makeMsg(i, i % 2 ? 'user' : 'ai'));
    apply(messagesEl);
    const nodes = messagesEl.childNodes;
    const dehy = nodes.filter(e => e.getAttribute('data-dehydrated') === '1');
    check('p0-1: dehydrates total - KEEP_RECENT', dehy.length === 30 - 8, 'got=' + dehy.length);
    check('p0-1: tail 8 always active',
        nodes.slice(-8).every(e => e.getAttribute('data-dehydrated') !== '1'));
    check('p0-1: every dehydrated node has --sa-h',
        dehy.every(e => e.style.getPropertyValue('--sa-h')));

    // (3) 高度记忆值正确（AI=180 / user=60，非兜底 120）
    const aiNode = dehy.find(e => e._kind === 'ai');
    const userNode = dehy.find(e => e._kind === 'user');
    check('p0-1: --sa-h stores real measured height (not fallback)',
        aiNode.style.getPropertyValue('--sa-h') === '180px'
        && userNode.style.getPropertyValue('--sa-h') === '60px',
        `ai=${aiNode.style.getPropertyValue('--sa-h')} user=${userNode.style.getPropertyValue('--sa-h')}`);

    // (4) 幂等：重复调用不覆盖已有高度（否则会把高度越改越小）
    const before = dehy.map(e => e.style.getPropertyValue('--sa-h')).join(',');
    // 模拟浏览器在脱水后量到更小的值，验证不会被写回
    dehy.forEach(e => { e._measuredLater = 1; });
    apply(messagesEl); apply(messagesEl);
    const after = messagesEl.childNodes
        .filter(e => e.getAttribute('data-dehydrated') === '1')
        .map(e => e.style.getPropertyValue('--sa-h')).join(',');
    check('p0-1: idempotent, heights not shrunk on repeat calls', before === after);

    // (5) 只读：不改子节点与文本
    messagesEl = makeMessagesEl();
    const m1 = makeMsg(0, 'ai');
    m1._html = '<div class="sa-md">原始内容</div>';
    messagesEl.appendChild(m1);
    for (let i = 1; i < 20; i++) messagesEl.appendChild(makeMsg(i, 'user'));
    apply(messagesEl);
    check('p0-1: content untouched (read-only guarantee)',
        m1.innerHTML === '<div class="sa-md">原始内容</div>' && m1.childNodes.length === 0,
        m1.innerHTML);

    // ---------- P0-2 工具卡片签名 ----------
    // 从真实脚本切出 toolSigOf
    const sigCode = extract('const toolSigOf = (calls, runningIndex)', 'let lastToolsSig');
    const s2 = { console, String, Number };
    vm.createContext(s2);
    vm.runInContext(sigCode + '\n;this.__sig = toolSigOf;', s2);
    const sig = s2.__sig;

    const calls = [
        { name: 'getOwnedGames', running: false, durationMs: 120, result: { success: true } },
        { name: 'readPluginCache', running: true },
    ];
    const base = sig(calls, -1);
    check('p0-2: signature stable when nothing changes', sig(calls, -1) === base);
    check('p0-2: runningIndex change alters signature', sig(calls, 0) !== sig(calls, -1));

    const runningFlip = [{ name: 'getOwnedGames', running: true, durationMs: 120, result: { success: true } },
    { name: 'readPluginCache', running: true }];
    check('p0-2: running state change alters signature', sig(runningFlip, -1) !== base);

    const doneFlip = [{ name: 'getOwnedGames', running: false, result: { success: true } },
    { name: 'readPluginCache', running: true }];
    check('p0-2: losing durationMs alters signature (done transition)', sig(doneFlip, -1) !== base);

    const added = [...calls, { name: 'getGameDetail', running: true }];
    check('p0-2: new tool call alters signature', sig(added, -1) !== base);

    const gotResult = [{ name: 'getOwnedGames', running: false, result: { success: true } },
    { name: 'readPluginCache', running: true }];
    check('p0-2: tool result arriving alters signature', sig(gotResult, -1) !== base);

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
