/**
 * v1.44.0 宽屏浮窗 / 查看过程折叠 / 吸底滚动 回归测试
 *
 * 覆盖：
 *   1. 宽屏形态（CSS）
 *      - #sa-panel.sa-wide 是居中浮窗（left/top 50% + translate），不是另开一个聊天容器
 *      - 宽屏规则必须在基础 #sa-panel 与响应式 @media 之后（否则被 width:100vw 抢掉）
 *      - 关闭态 opacity:0（不会在页面正中露出来）+ 遮罩层级低于面板
 *   2. 宽屏接线（源码结构）
 *      - 头部有 sa-btn-wide 按钮、遮罩 sa-wide-mask、回到底部按钮
 *      - Ctrl/Cmd+Shift+W 快捷键、Esc 先退宽屏、body 锁滚动
 *      - setWide 只切 class/自定义属性（对话逻辑零改动）、形态可持久化
 *   3. buildToolCallsHtml 过程折叠
 *      - running / live → 不折叠（流式能看到逐条进度）
 *      - 终态 → <details class="sa-trace"> + 「查看过程 · N 次工具调用」
 *      - 失败数 / 总耗时进 meta；无耗时不留空分隔符
 *   4. 吸底滚动
 *      - 贴底才自动跟随；用户上翻后不拽回
 *      - 上翻时按钮出现，生成中带未读点
 *
 * 用法：node steam-ai-agent/test/wide-mode.test.js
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

function extract(startMark, endMark) {
    const i = src.indexOf(startMark);
    if (i < 0) throw new Error('未找到: ' + startMark);
    const j = src.indexOf(endMark, i);
    if (j < 0) throw new Error('未找到: ' + endMark);
    return src.slice(i, j);
}

// ---------- 1. CSS 形态 ----------
const cssStart = src.indexOf('v1.44.0 宽屏浮窗（史诗级增强）');
const cssBlock = cssStart >= 0 ? src.slice(cssStart, src.indexOf('`);', cssStart)) : '';
check('css: 宽屏样式块存在', cssBlock.length > 500, 'len=' + cssBlock.length);
check('css: 居中浮窗定位', /#sa-panel\.sa-wide\s*\{[\s\S]*?left:\s*50%\s*!important/.test(cssBlock)
    && /#sa-panel\.sa-wide\.sa-open\s*\{[\s\S]*?translate\(calc\(-50% \+ var\(--sa-dx/.test(cssBlock));
check('css: 宽屏有独立尺寸（min(1180px …)）', /width:\s*min\(1180px/.test(cssBlock));
check('css: 关闭态透明（不在页面中间露出）', /#sa-panel\.sa-wide\s*\{[\s\S]*?opacity:\s*0;/.test(cssBlock));
check('css: 遮罩层级低于面板 z-index', /#sa-wide-mask\s*\{[\s\S]*?z-index:\s*1000003/.test(cssBlock)
    && /#sa-panel \{[\s\S]*?z-index: 1000004/.test(src));
check('css: 宽屏阅读列 900px 居中带', /#sa-panel\.sa-wide \.sa-messages\s*\{[\s\S]*?calc\(\(100% - 900px\) \/ 2\)/.test(cssBlock));
check('css: 拖动时关掉位置过渡（跟手）', /sa-wide\.sa-dragging\s*\{\s*transition:\s*opacity/.test(cssBlock));
check('css: body 锁滚动', /body\.sa-wide-lock\s*\{\s*overflow:\s*hidden/.test(cssBlock));

// 顺序：宽屏块必须在基础 #sa-panel 与 @media(max-width:600px) 之后
const basePanelIdx = src.indexOf('#sa-panel {');
const responsiveIdx = src.indexOf('@media (max-width: 600px)');
check('css: 基础 #sa-panel 先于宽屏块（否则宽度被覆盖）', basePanelIdx > 0 && basePanelIdx < cssStart);
check('css: 响应式 @media 先于宽屏块（100vw 不会抢掉浮窗）', responsiveIdx > 0 && responsiveIdx < cssStart);

// ---------- 2. 接线 ----------
check('wire: 头部宽屏按钮', /id="sa-btn-wide"/.test(src) && /id="sa-btn-wide"[\s\S]{0,400}sa-wide-ico-collapse/.test(src));
check('wire: 遮罩元素', /sa-wide-mask/.test(src) && /ensureWideMask\(\)/.test(src));
check('wire: 回到底部按钮', /id="sa-scroll-bottom"/.test(src));
check('wire: 头部会话标题', /id="sa-wide-title-text"/.test(src) && /function refreshWideTitle\(/.test(src));
check('wire: 快捷键 Ctrl/Cmd+Shift+W', /\(e\.ctrlKey \|\| e\.metaKey\) && e\.shiftKey && \(e\.key === 'w' \|\| e\.key === 'W'\)/.test(src));
check('wire: Esc 先退宽屏且不抢设置浮窗', /e\.key === 'Escape' && panelWide[\s\S]{0,160}sa-overlay/.test(src));
check('wire: 形态持久化键', /PANEL_WIDE: 'sa_panel_wide'/.test(src) && /GM_setValue\(SK\.PANEL_WIDE, next\)/.test(src));
check('wire: 对外 API 暴露 setWide/isWide', /setWide: \(on\) => setWide\(on\)/.test(src) && /isWide: \(\) => !!panelWide/.test(src));

// 同一份 DOM：宽屏不新建聊天容器
check('wire: 宽屏不新建第二个消息容器', !/id="sa-wide-messages"/.test(src) && !/sa-wide-panel/.test(src));
const setWideCode = extract('function setWide(on, opts = {})', 'function toggleWide()');
check('wire: setWide 只切 class / 偏移变量', /classList\.add\('sa-wide'\)/.test(setWideCode)
    && /--sa-dx/.test(setWideCode) && !/innerHTML|appendChild/.test(setWideCode));

// ---------- 3. 过程折叠 ----------
const durCode = extract('    // v1.44.0：补齐分钟级与 0 值', '    // 展开区内容：完整参数 + 结果');
const traceCode = extract('    // v1.44.0：工具调用聚合成一行', 'function buildSystemInstruction');
const sandbox = {
    console,
    getIcon: (name) => `<svg data-icon="${name}"></svg>`,
    renderToolChip: (name, args, running, failed) =>
        `<chip data-running="${running ? 1 : 0}" data-failed="${failed ? 1 : 0}">${name}</chip>`,
};
vm.createContext(sandbox);
vm.runInContext(durCode + traceCode + '\n;this.__build = buildToolCallsHtml;this.__dur = formatToolDuration;', sandbox);
const build = sandbox.__build;
const fmt = sandbox.__dur;

const doneCall = { name: 'getWishlistDeals', arguments: {}, running: false, durationMs: 1200, result: { success: true } };
const failCall = { name: 'getPriceHistory', arguments: {}, running: false, durationMs: 340, result: { success: false } };

const collapsed = build([doneCall]);
check('trace: 终态折叠成 details', collapsed.startsWith('<details class="sa-trace">'), collapsed.slice(0, 60));
check('trace: 文案「查看过程 · 1 次工具调用」', collapsed.includes('查看过程 · 1 次工具调用'));
check('trace: 折叠时仍保留工具卡片（点开可看）', collapsed.includes('<div class="sa-tool-calls">') && collapsed.includes('<chip'));
check('trace: 失败数与总耗时进 meta', build([doneCall, failCall]).includes('1 个失败')
    && build([doneCall, failCall]).includes('1.5s'));

const running = build([{ name: 'x', arguments: {}, running: true }], 0);
check('trace: running 不折叠', !running.includes('<details') && running.includes('sa-running') === false && running.includes('<chip'));
check('trace: live 不折叠（流式中途不自作折叠）',
    !build([doneCall], -1, true).includes('<details'), build([doneCall], -1, true).slice(0, 40));
check('trace: 无耗时不留空分隔符', !build([{ name: 'y', arguments: {}, running: false, result: { success: true } }]).includes('sa-trace-dot'));
check('trace: ms / s / m 格式化', fmt(320) === '320ms' && fmt(1500) === '1.5s' && fmt(90000) === '1m30s' && fmt(0) === '');

// ---------- 4. 吸底滚动 ----------
const scrollCode = extract('function updateScrollState', 'function buildMsgFooterHtml');
const s2 = { console, Math, Number, Object, Array, undefined };
s2.msgStickBottom = true;
s2.isProcessing = false;
s2.scrollBottomEl = {
    _c: new Set(),
    classList: {
        toggle(name, on) { if (on) s2.scrollBottomEl._c.add(name); else s2.scrollBottomEl._c.delete(name); },
        add(name) { s2.scrollBottomEl._c.add(name); },
        remove(name) { s2.scrollBottomEl._c.delete(name); },
        contains(n) { return s2.scrollBottomEl._c.has(n); },
    },
};
vm.createContext(s2);
vm.runInContext(scrollCode + '\n;this.__update = updateScrollState;this.__scroll = scrollMessagesToBottom;', s2);

function makeMessages(top, { height = 100, client = 400 } = {}) {
    return { scrollTop: top, scrollHeight: height, clientHeight: client };
}

// 贴底：自动跟随
s2.messagesEl = makeMessages(0, { height: 400, client: 400 });
s2.__update();
check('scroll: 贴底判定 stick=true', s2.msgStickBottom === true);
s2.messagesEl.scrollTop = 0;
s2.__scroll();
check('scroll: 贴底时自动滚到底', s2.messagesEl.scrollTop === 400);

// 用户上翻：不拽回 + 按钮出现
s2.messagesEl = makeMessages(0, { height: 2000, client: 400 });
s2.__update();
check('scroll: 上翻后 stick=false', s2.msgStickBottom === false);
check('scroll: 上翻后按钮显示', s2.scrollBottomEl.classList.contains('sa-show'));
s2.messagesEl.scrollTop = 100;
s2.__scroll();
check('scroll: 上翻时流式输出不拽回底部', s2.messagesEl.scrollTop === 100);

// 生成中未读点
s2.isProcessing = true;
s2.__update();
check('scroll: 生成中上翻 → 未读点', s2.scrollBottomEl.classList.contains('sa-unread'));
s2.isProcessing = false;
s2.__update();
check('scroll: 空闲时无未读点', !s2.scrollBottomEl.classList.contains('sa-unread'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
