/* =====================================================================
 * 增强搜索测试（saa-game-news.lib.js v1.3.0 标题栏搜索框 + 宿主注入）
 * =====================================================================
 * 覆盖：
 *   ① 检索能力注入（setSearchProviders）与 search() 的三组产出
 *   ② 模型输出解析（代码围栏 / 前后夹带 / 截断 / 非 JSON）
 *   ③ URL 白名单与「点条目在浏览器打开原文」
 *   ④ 同 query 缓存、竞态守卫、本地热点匹配
 *   ⑤ 浮窗标题栏结构 + CSS 断言
 *   ⑥ 宿主侧注入与降级（能力判空）
 * ===================================================================== */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const libPath = path.join(ROOT, 'libs', 'saa-game-news.lib.js');
const mainPath = path.join(ROOT, 'steam-ai-agent.user.js');

let pass = 0, fail = 0;
function ok(cond, name) {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`FAIL  ${name}`); }
}

/* ---------- 最小 DOM mock（支持选择器缓存，便于断言 innerHTML） ---------- */
class FakeEl {
    constructor(tag) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.style = {};
        this.dataset = {};
        this.className = '';
        this.textContent = '';
        this.value = '';
        this._html = '';
        this._listeners = {};
        this._sel = new Map();
    }
    get innerHTML() { return this._html; }
    set innerHTML(v) { this._html = String(v); }
    get classList() {
        const self = this;
        const set = new Set(String(this.className).split(/\s+/).filter(Boolean));
        const sync = () => { self.className = [...set].join(' '); };
        return {
            add: (...c) => { c.forEach(x => set.add(x)); sync(); },
            remove: (...c) => { c.forEach(x => set.delete(x)); sync(); },
            contains: (c) => set.has(c),
            toggle: (c, f) => { ((f === undefined ? !set.has(c) : f) ? set.add(c) : set.delete(c)); sync(); },
        };
    }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains() { return false; }
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
    removeEventListener() {}
    setAttribute() {}
    getAttribute() { return null; }
    /** 同一选择器永远返回同一个元素 —— 这样才能断言库写进去的 innerHTML */
    querySelector(sel) {
        if (!this._sel.has(sel)) this._sel.set(sel, new FakeEl('div'));
        return this._sel.get(sel);
    }
    querySelectorAll() { return []; }
    closest() { return null; }
    focus() {}
    blur() {}
    click() {}
    /** 测试辅助：手动触发监听器（直接用传入的 event 对象，便于断言 preventDefault） */
    fire(type, evt) {
        const list = this._listeners[type] || [];
        const e = evt || {};
        if (!e.target) e.target = this;
        if (typeof e.preventDefault !== 'function') e.preventDefault = () => {};
        if (typeof e.stopPropagation !== 'function') e.stopPropagation = () => {};
        for (const fn of list) fn(e);
        return e;
    }
}
const documentMock = {
    head: new FakeEl('head'),
    body: new FakeEl('body'),
    documentElement: new FakeEl('html'),
    createElement: (t) => new FakeEl(t),
    addEventListener() {},
    contains() { return false; },
};

/* ---------- 加载库 ---------- */
const opened = [];
const sandbox = {
    window: null,
    globalThis: null,
    document: documentMock,
    open: (url, target, features) => { opened.push(url); return { opener: null }; },
    GM_xmlhttpRequest: (opt) => {
        setTimeout(() => opt.onload({
            status: 200,
            responseText: '<rss><item><title>测试标题甲乙丙丁</title><link>https://example.com/a</link></item></rss>',
        }), 5);
    },
    setTimeout, clearTimeout, console, URL, Promise, Date, Math, JSON, RegExp,
    String, Number, Array, Set, Map, Boolean, isFinite, parseInt, parseFloat,
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(libPath, 'utf8'), sandbox, { filename: 'saa-game-news.lib.js' });
const GN = sandbox.window.SAAGameNews;

/* ================= ① 库加载 & 导出面 ================= */
ok(GN && GN.VERSION === '1.3.0', '库加载成功且版本 1.3.0');
ok(typeof GN.setSearchProviders === 'function', '导出 setSearchProviders');
ok(typeof GN.search === 'function', '导出 search');
ok(typeof GN.runHeaderSearch === 'function', '导出 runHeaderSearch');
ok(typeof GN.extractJson === 'function', '导出 extractJson');
ok(typeof GN.safeHttpUrl === 'function', '导出 safeHttpUrl');
ok(typeof GN.openExternal === 'function', '导出 openExternal');
ok(GN.DEFAULTS.SEARCH_DEBOUNCE_MS > 0, 'DEFAULTS 含搜索防抖配置');

/* ================= ② URL 白名单 ================= */
ok(GN.safeHttpUrl('https://a.com/x') === 'https://a.com/x', '白名单放行 https');
ok(GN.safeHttpUrl('http://a.com/x') === 'http://a.com/x', '白名单放行 http');
ok(GN.safeHttpUrl('javascript:alert(1)') === '', '拦截 javascript: 协议');
ok(GN.safeHttpUrl('data:text/html,<script>') === '', '拦截 data: 协议');
ok(GN.safeHttpUrl('/relative/path') === '', '拦截相对路径（无协议）');
ok(GN.safeHttpUrl('') === '', '空串返回空');

/* ================= ③ 模型输出解析 ================= */
const fenced = '```json\n{"answer":"速览内容","items":[{"title":"条目甲","url":"https://a.com/1"}]}\n```';
let o1 = GN.parseModelResult(fenced, []);
ok(o1 && o1.answer === '速览内容', '解析：代码围栏 JSON');
ok(o1 && o1.items.length === 1 && o1.items[0].url === 'https://a.com/1', '解析：围栏内 items 正常');

const noisy = '好的，结果如下：{"answer":"速览二","items":[]} 以上。';
let o2 = GN.parseModelResult(noisy, []);
ok(o2 && o2.answer === '速览二', '解析：前后夹带说明文字');

const trunc = '{"answer":"被截断的速览","items":[{"title":"甲","url":"https://a.com/1"';
let o3 = GN.parseModelResult(trunc, []);
ok(o3 && o3.answer === '被截断的速览', '解析：截断 JSON 能抢救回来');
ok(o3 && o3.items.length === 1, '解析：截断 JSON 的 items 也能抢救');

const plain = '这是纯文本速览，详情见 https://a.com/page 这里';
let o4 = GN.parseModelResult(plain, []);
ok(o4 && o4.answer.includes('这是纯文本速览'), '解析：非 JSON 当作速览正文');
ok(o4 && o4.items.length === 1 && o4.items[0].url === 'https://a.com/page', '解析：非 JSON 时从正文刮出链接');

ok(GN.extractJson('```json\n{"a":1}\n```').a === 1, 'extractJson：围栏');
ok(GN.extractJson('{"a":2}').a === 2, 'extractJson：纯 JSON');
ok(GN.extractJson('没有 JSON') === null, 'extractJson：无 JSON 返回 null');

/* ================= ④ 条目清洗 ================= */
const norm = GN.normalizeItems([
    { title: '甲', url: 'https://a.com/1', site: '站点A', date: '2026-10-20', summary: '摘要' },
    { title: '甲重复', url: 'https://a.com/1' },
    { title: '危险', url: 'javascript:alert(1)' },
    { title: '', url: 'https://a.com/2' },
    { title: '乙', url: 'https://a.com/3' },
]);
ok(norm.length === 2, 'normalizeItems：去重 + 丢弃非法协议 + 丢弃空标题');
ok(norm[0].site === '站点A' && norm[0].date === '2026-10-20', 'normalizeItems：保留站点与日期');
const ctxFill = GN.normalizeItems([{ title: '甲', url: 'https://a.com/1' }], [{ url: 'https://a.com/1', site: '站点A', date: '2026-10-20', summary: '上下文摘要' }]);
ok(ctxFill[0].site === '站点A' && ctxFill[0].summary === '上下文摘要', 'normalizeItems：用上下文补齐缺失字段');

/* ================= ⑤ 提示词 ================= */
const prompt = GN.buildSearchPrompt('博德之门3 补丁', [{ title: '补丁说明', url: 'https://a.com/1', site: '站点A', date: '2026-10-20', summary: '内容' }]);
ok(prompt.includes('博德之门3 补丁'), '提示词含用户查询');
ok(prompt.includes('https://a.com/1'), '提示词含检索结果链接（模型据此作答，避免编造）');
ok(prompt.includes('补丁说明'), '提示词含检索结果标题');

/* ================= ⑥ 注入 + search() 三组产出 ================= */
let webCalls = 0, chatCalls = 0, lastPrompt = '';
GN.setSearchProviders({
    webSearch: async () => {
        webCalls++;
        return {
            ok: true,
            items: [
                { title: '网页新闻甲标题', url: 'https://news.example.com/1', site: '新闻站', date: '2026-10-20', summary: '网页检索摘要' },
                { title: '网页新闻乙标题', url: 'https://news.example.com/2', site: '新闻站', date: '2026-10-19', summary: '' },
            ],
        };
    },
    chat: async (p) => {
        chatCalls++;
        lastPrompt = p;
        return {
            ok: true,
            text: JSON.stringify({
                answer: '这是模型速览。',
                items: [{ title: '选中页面', url: 'https://news.example.com/1', summary: '页面摘要' }],
            }),
        };
    },
});
ok(typeof GN.searchProviders.webSearch === 'function', 'setSearchProviders 注入 webSearch 成功');
ok(typeof GN.searchProviders.chat === 'function', 'setSearchProviders 注入 chat 成功');

(async () => {
    const res = await GN.search('博德之门');
    ok(res.groups.length === 2, 'search() 产出「网页检索 + AI 速览」两组');
    ok(res.groups[0].key === 'web' && res.groups[0].items.length === 2, '第一组是网页检索，含 2 条');
    ok(res.groups[1].key === 'ai' && res.groups[1].answer === '这是模型速览。', '第二组是 AI 速览，含总结正文');
    ok(res.groups[1].items.length === 1 && res.groups[1].items[0].url === 'https://news.example.com/1', 'AI 组里的条目可点开原文');
    ok(res.groups[1].items[0].site === '新闻站', 'AI 组条目用上下文补齐来源站');
    ok(lastPrompt.includes('https://news.example.com/1'), '模型提示词里带了网页检索结果当上下文');
    ok(webCalls === 1 && chatCalls === 1, 'webSearch / chat 各调用一次');

    // 同 query 缓存：10 分钟内不再打接口
    await GN.search('博德之门');
    ok(webCalls === 1 && chatCalls === 1, '同 query 命中缓存，不重复打接口');

    // 强制刷新绕过缓存
    await GN.search('博德之门', { force: true });
    ok(webCalls === 2 && chatCalls === 2, 'force=true 绕过缓存');

    /* ---------- 注入缺失时优雅降级 ---------- */
    GN.setSearchProviders({ webSearch: null, chat: null });
    const res2 = await GN.search('降级测试');
    ok(res2.groups.length === 0, '未注入检索能力时不产出网络结果');
    ok(res2.errors.length === 1 && res2.errors[0].includes('未注入'), '未注入检索能力时给出明确错误提示');

    /* ---------- 注入报错时错误可见、且不缓存 ---------- */
    GN.setSearchProviders({
        webSearch: async () => ({ ok: false, error: '未配置联网工具 API Key' }),
        chat: async () => ({ ok: false, error: 'AI API Key 未配置' }),
    });
    const res3 = await GN.search('报错测试');
    ok(res3.errors.length === 2, '检索与模型报错都进 errors 列表');
    ok(res3.errors[0].includes('联网工具'), '错误信息保留宿主原文');
    GN.setSearchProviders({ webSearch: null, chat: null });

    /* ================= ⑦ 浮窗结构 + 搜索框渲染 ================= */
    GN.setFetcher(async () => ({ ok: true, text: '占位' }));
    GN.setSearchProviders({
        webSearch: async () => ({
            ok: true,
            items: [{ title: '网页新闻甲标题', url: 'https://news.example.com/1', site: '新闻站', date: '2026-10-20', summary: '网页检索摘要' }],
        }),
        chat: async () => ({ ok: true, text: '{"answer":"速览正文","items":[]}' }),
    });
    GN.openWindow();
    await new Promise(r => setTimeout(r, 40));

    const overlay = documentMock.body.children.find(c => String(c.className).split(/\s+/).includes('sa-news-overlay'));
    ok(!!overlay, 'openWindow 创建遮罩');
    const head = overlay.innerHTML;
    ok(head.includes('sa-news-hs'), '标题栏含增强搜索框容器');
    ok(head.includes('sa-news-hs-input'), '标题栏含搜索输入框');
    ok(head.includes('sa-news-hs-drop'), '标题栏含下拉面板');
    ok(head.indexOf('sa-news-hs') < head.indexOf('sa-news-refresh'), '搜索框排在刷新按钮左侧（标题栏右侧区域）');

    const drop = overlay.querySelector('.sa-news-hs-drop');
    const input = overlay.querySelector('.sa-news-hs-input');
    ok(!!input && !!drop, '搜索框 DOM 已绑定');

    // 输入 → 防抖 → 渲染下拉
    input.value = '测试标题';
    input.fire('input', { target: input });
    await new Promise(r => setTimeout(r, 600));
    ok(drop.classList.contains('sa-show'), '输入后下拉面板展开');
    ok(drop.innerHTML.includes('网页检索'), '下拉含「网页检索」分组');
    ok(drop.innerHTML.includes('网页新闻甲标题'), '下拉含检索条目标题');
    ok(drop.innerHTML.includes('sa-news-sr-item'), '下拉含条目化卡片');
    ok(drop.innerHTML.includes('data-sa-news-url="https://news.example.com/1"'), '条目带原文链接（data-sa-news-url）');
    ok(drop.innerHTML.includes('target="_blank"'), '条目以新标签打开');
    ok(drop.innerHTML.includes('rel="noopener noreferrer"'), '条目带 noopener noreferrer');
    ok(drop.innerHTML.includes('AI 速览'), '下拉含「AI 速览」分组');
    ok(drop.innerHTML.includes('速览正文'), '下拉含模型总结正文');

    /* ---------- 点条目 → 在浏览器打开原文 ---------- */
    opened.length = 0;
    const fakeAnchor = {
        getAttribute: (k) => (k === 'data-sa-news-url' ? 'https://news.example.com/1' : null),
    };
    const ev = { target: { closest: (sel) => (sel === 'a[data-sa-news-url]' ? fakeAnchor : null) }, preventDefault() { this.prevented = true; } };
    drop.fire('click', ev);
    ok(opened.length === 1 && opened[0] === 'https://news.example.com/1', '点条目 → 在浏览器新标签打开原始页面');
    ok(ev.prevented === true, '点条目拦截默认跳转（自行开新标签，避免被页面点击拦截吞掉）');

    /* ---------- 本地热点匹配 ---------- */
    const local = GN.matchLocal('测试标题甲乙丙丁');
    ok(local.length >= 1, '本地热点匹配命中已聚合条目');
    ok(local[0].url === 'https://example.com/a', '本地匹配条目带原文链接');

    /* ---------- 竞态守卫：后发请求覆盖先发 ---------- */
    GN.setSearchProviders({
        webSearch: async (q) => {
            await new Promise(r => setTimeout(r, q === '慢' ? 200 : 10));
            return { ok: true, items: [{ title: q === '慢' ? '慢结果标题' : '快结果标题', url: 'https://news.example.com/' + (q === '慢' ? 'slow' : 'fast') }] };
        },
        chat: null,
    });
    const p1 = GN.runHeaderSearch('慢');
    await new Promise(r => setTimeout(r, 30));
    const p2 = GN.runHeaderSearch('快');
    await Promise.all([p1, p2]);
    await new Promise(r => setTimeout(r, 260));
    ok(!drop.innerHTML.includes('慢结果标题'), '竞态守卫：过期请求的结果不渲染');
    ok(drop.innerHTML.includes('快结果标题'), '竞态守卫：只渲染最后一次请求');

    /* ================= ⑧ CSS 断言 ================= */
    const css = GN.CSS;
    ok(/\.sa-news-hs\{position:relative/.test(css), 'CSS：搜索框容器定位（给下拉当定位上下文）');
    ok(/\.sa-news-hs-drop\{position:absolute;top:calc\(100% \+ 8px\);right:0/.test(css), 'CSS：下拉绝对定位在标题栏右侧下方');
    ok(/\.sa-news-hs-drop\.sa-show\{display:block/.test(css), 'CSS：下拉显示态');
    ok(/\.sa-news-sr-item\{/.test(css), 'CSS：条目卡片样式');
    ok(/\.sa-news-sr-ai\{/.test(css), 'CSS：AI 速览正文样式');
    ok(/\.sa-news-sr-go\{/.test(css), 'CSS：条目「↗」跳转角标');
    ok(/@media \(max-width:640px\)/.test(css), 'CSS：窄屏适配仍在');
    ok(/\.sa-news-hs\{order:10/.test(css), 'CSS：窄屏搜索框换行占满');

    /* ================= ⑨ 宿主侧注入 ================= */
    const main = fs.readFileSync(mainPath, 'utf8');
    ok(main.includes('GameNews.setSearchProviders({'), '宿主注入 setSearchProviders');
    ok(main.includes("typeof GameNews.setSearchProviders === 'function'"), '宿主按能力判空（旧版库不炸）');
    ok(main.includes("callWebTools('search', { query })"), '宿主 webSearch 走联网检索接口');
    ok(main.includes('callAiChat(prompt, {'), '宿主 chat 走模型 API');
    ok(main.includes('isolated: true'), '宿主 chat 用独立请求（不占用聊天通道）');
    ok(main.includes('@require https://raw.githubusercontent.com/SmallRob/steam-ai-agent/main/libs/saa-game-news.lib.js'), '宿主 @require 指向本仓热点库源码');
    const mainVer = (main.match(/@version\s+([\d.]+)/) || [])[1];
    ok(!!mainVer && parseFloat(mainVer) >= 1.35, `宿主版本 ${mainVer} ≥ 1.35`);
    const desc = (main.match(/@description\s+(.+)/) || [])[1] || '';
    ok(desc.length > 40 && desc.length < 900, `发布描述长度合适（${desc.length}）`);
    ok(desc.includes('缓存') && !desc.includes('装齐') && !desc.includes('版本过旧'),
        '发布描述说明只读本地缓存、不再核对插件版本');
    ok(!desc.includes('v1.12.0'), '发布描述不再堆版本日志');

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error('测试异常：', e);
    process.exit(1);
});
