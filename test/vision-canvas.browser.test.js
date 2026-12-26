/**
 * v1.43.0 多模态图片输入 —— **真实浏览器** canvas 缩放路径回归测试
 * ---------------------------------------------------------------------------
 * 为什么需要它：
 *   VisionSupport.processFile 走的是浏览器 canvas（createImageBitmap / Image +
 *   objectURL → drawImage → toDataURL），**node 沙箱里没有 canvas，无法用普通
 *   单测覆盖**。这是图片功能唯一没有自动化回归兜底的一段。
 *
 * 覆盖：
 *   1. 大图按长边缩到 1300（与服务端内部缩放目标一致 ⇒ 视觉零损失）
 *   2. 输出是合法 jpeg base64 data URL，且体积远低于源文件
 *   3. **源文件闸门不误杀高熵 PNG 照片**（3000×2000 真随机 PNG ≈ 19.7 MB）
 *   4. 缩略图长边 ≤ 200
 *   5. 透明底转 JPEG 后是白底而不是黑底（canvas 先铺白再 drawImage）
 *   6. 小图不放大（服务端会自己放大，客户端放大没有信息增益）
 *   7. 非图片类型被拒 / 超过 32 MiB 被拒（对齐服务端单图限制）
 *   8. GIF 取首帧可解码
 *
 * 做法：**从真实脚本里切出 VisionSupport 实现**再跑页面（避免测与实现漂移），
 *       用 CDP 驱动本机 Chrome/Edge headless，按 DONE 标志轮询结果。
 *
 * 用法：node steam-ai-agent/test/vision-canvas.browser.test.js
 * 没装 Chrome/Edge 时打印 SKIP 并 exit 0（不阻塞其它测试）。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MAIN = path.join(ROOT, 'steam-ai-agent.user.js');
const TMP_HTML = path.join(ROOT, '_tmp_vision_canvas.html');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + extra : '')); }
}

// ---------- 找浏览器 ----------
function findBrowser() {
    const candidates = [
        process.env.SAA_CHROME_PATH,
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    ].filter(Boolean);
    for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch {} }
    // Playwright 的 chromium（若本机装过）
    const pwRoot = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
    try {
        for (const d of fs.readdirSync(pwRoot)) {
            if (!/^chromium/.test(d)) continue;
            for (const sub of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
                const p = path.join(pwRoot, d, sub);
                if (fs.existsSync(p)) return p;
            }
        }
    } catch {}
    return null;
}

// ---------- 从真实脚本切出实现 + 常量 ----------
function buildHtml() {
    const src = fs.readFileSync(MAIN, 'utf8');
    const START = '    const VisionSupport = {';
    const END = '    // ------------------------------------------------------------\n    //  待发送附件（内存态，跨面板开关保留）';
    const i = src.indexOf(START), j = src.indexOf(END);
    if (i < 0 || j < 0 || j < i) throw new Error('未在主脚本中找到 VisionSupport 实现');
    const impl = src.slice(i, j);

    const cs = src.indexOf('    const CONFIG = {');
    const ce = src.indexOf('\n    };', cs);
    const visionCfg = src.slice(cs, ce).split('\n').filter(l => /VISION_/.test(l)).join('\n');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>vision canvas</title></head><body>
<pre id="out">PENDING</pre>
<script>
const CONFIG = {
${visionCfg}
};
${impl}
const R = [];
const ok = (n, c, e) => R.push((c ? 'PASS ' : 'FAIL ') + n + (e !== undefined ? ' | ' + e : ''));
const KB = (n) => (n / 1024).toFixed(1) + ' KB';

// 真随机噪声（模拟高熵照片；不能用固定周期，PNG 会压得特别好、测不出真实体积）
function noiseCanvas(w, h, alpha) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < img.data.length; i += 4) {
        img.data[i] = Math.floor(Math.random() * 256);
        img.data[i + 1] = Math.floor(Math.random() * 256);
        img.data[i + 2] = Math.floor(Math.random() * 256);
        img.data[i + 3] = alpha ? 0 : 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
}
const canvasToFile = (canvas, name, type, q) => new Promise(res => {
    canvas.toBlob(b => res(new File([b], name, { type: type })), type, q);
});
const loadImg = (src) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('load fail')); im.src = src; });

(async () => {
    try {
        // 1. 高熵 PNG 照片（3000x2000 真随机 ≈ 19.7 MB）
        const bigFile = await canvasToFile(noiseCanvas(3000, 2000, false), 'big.png', 'image/png');
        const pngBytes = bigFile.size;
        let r1 = null, err = '';
        try { r1 = await VisionSupport.processFile(bigFile); } catch (e) { err = e.message; }
        ok('高熵 PNG（' + KB(pngBytes) + '）不被源文件闸门误杀', !!r1, err || (r1.w + 'x' + r1.h));
        if (r1) {
            ok('缩放到长边 1300', r1.w === 1300 && r1.h === 867, r1.w + 'x' + r1.h);
            ok('输出是 jpeg base64 data URL', /^data:image\\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(r1.dataUrl), '');
            ok('base64 远小于源文件（' + KB(pngBytes) + ' → ' + KB(r1.dataUrl.length) + '）', r1.dataUrl.length < pngBytes / 4, KB(r1.dataUrl.length));
            ok('base64 远低于内联上限', r1.dataUrl.length < 4 * 1024 * 1024, KB(r1.dataUrl.length));
        }

        // 2. JPEG 照片
        const photoFile = await canvasToFile(noiseCanvas(3000, 2000, false), 'p.jpg', 'image/jpeg', 0.92);
        const jpgBytes = photoFile.size;
        const r2 = await VisionSupport.processFile(photoFile);
        ok('JPEG 照片缩放到 1300', r2.w === 1300 && r2.h === 867, r2.w + 'x' + r2.h);
        ok('base64 体积下降（' + KB(jpgBytes) + ' → ' + KB(r2.dataUrl.length) + '）', r2.dataUrl.length < jpgBytes, KB(r2.dataUrl.length));

        // 3. 缩略图
        const t = await loadImg(r2.thumb);
        ok('缩略图长边<=200', Math.max(t.width, t.height) <= 200, t.width + 'x' + t.height);

        // 4. 透明底铺白
        const alphaFile = await canvasToFile(noiseCanvas(600, 400, true), 'a.png', 'image/png');
        const r3 = await VisionSupport.processFile(alphaFile);
        const out3 = await loadImg(r3.dataUrl);
        const oc = document.createElement('canvas'); oc.width = out3.width; oc.height = out3.height;
        const octx = oc.getContext('2d'); octx.drawImage(out3, 0, 0);
        const px = octx.getImageData(2, 2, 1, 1).data;
        ok('透明底转 JPEG 后白底而非黑底', px[0] > 235 && px[1] > 235 && px[2] > 235, 'rgb=' + px[0] + ',' + px[1] + ',' + px[2]);

        // 5. 小图不放大
        const r4 = await VisionSupport.processFile(await canvasToFile(noiseCanvas(120, 90, false), 's.png', 'image/png'));
        ok('小图不放大', r4.w === 120 && r4.h === 90, r4.w + 'x' + r4.h);

        // 6. 非图片类型
        err = '';
        try { await VisionSupport.processFile(new File([new Uint8Array(10)], 'x.txt', { type: 'text/plain' })); } catch (e) { err = e.message; }
        ok('非图片类型被拒', /不支持的文件类型/.test(err), err);

        // 7. 超 32 MiB（对齐服务端单图限制）
        err = '';
        try { await VisionSupport.processFile(new File([new Uint8Array(33 * 1024 * 1024)], 'h.png', { type: 'image/png' })); } catch (e) { err = e.message; }
        ok('超过 32MiB 被拒', /图片过大/.test(err), err);

        // 8. GIF 首帧
        err = '';
        try {
            const gifBytes = new Uint8Array([0x47,0x49,0x46,0x38,0x39,0x61,0x01,0x00,0x01,0x00,0x80,0x00,0x00,0x00,0x00,0x00,0xff,0xff,0xff,0x21,0xf9,0x04,0x01,0x00,0x00,0x00,0x00,0x2c,0x00,0x00,0x00,0x00,0x01,0x00,0x01,0x00,0x00,0x02,0x02,0x44,0x01,0x00,0x3b]);
            const r5 = await VisionSupport.processFile(new File([gifBytes], 'g.gif', { type: 'image/gif' }));
            ok('GIF 取首帧可解码', r5.w > 0 && r5.h > 0, r5.w + 'x' + r5.h);
        } catch (e) { ok('GIF 取首帧可解码', false, e.message); }
    } catch (e) { R.push('FAIL 异常 | ' + (e && e.stack || e)); }
    document.getElementById('out').textContent = R.join('\\n') + '\\nDONE';
})();
</script></body></html>`;
    fs.writeFileSync(TMP_HTML, html, 'utf8');
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
    const browser = findBrowser();
    if (!browser) {
        console.log('SKIP: 未找到 Chrome / Edge / Playwright chromium，跳过浏览器 canvas 测试');
        console.log('\n0 passed, 0 failed, 1 skipped');
        process.exit(0);
    }
    console.log('browser: ' + browser);
    buildHtml();

    const PORT = 9345 + (process.pid % 300);
    const profile = path.join(ROOT, '_tmp_vision_cdp_profile');
    const proc = spawn(browser, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
        '--remote-debugging-port=' + PORT, '--user-data-dir=' + profile,
        'file:///' + TMP_HTML.replace(/\\/g, '/'),
    ], { stdio: ['ignore', 'ignore', 'ignore'] });

    let target = null;
    for (let i = 0; i < 40 && !target; i++) {
        await sleep(500);
        try {
            const list = await (await fetch('http://127.0.0.1:' + PORT + '/json')).json();
            target = list.find(t => t.type === 'page' && t.url.startsWith('file:')) || null;
        } catch {}
    }
    if (!target) {
        console.log('FAIL 无法连接到浏览器调试端口');
        proc.kill();
        process.exit(1);
    }

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const pending = new Map();
    let msgId = 0;
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    });
    await new Promise((res, rej) => {
        ws.addEventListener('open', res);
        ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败')));
    });
    const send = (method, params) => new Promise(res => {
        const id = ++msgId;
        pending.set(id, res);
        ws.send(JSON.stringify({ id, method, params: params || {} }));
    });

    let text = '';
    for (let i = 0; i < 90; i++) {
        await sleep(500);
        const r = await send('Runtime.evaluate', {
            expression: "document.getElementById('out') ? document.getElementById('out').textContent : ''",
            returnByValue: true,
        });
        text = (r.result && r.result.result && r.result.result.value) || '';
        if (text && text.includes('DONE')) break;
    }
    ws.close();
    proc.kill();
    // 清理 Chrome 临时 profile（仓内 _tmp_* 已被 gitignore，但仍别留垃圾）
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}

    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        if (line.startsWith('PASS ')) { pass++; console.log(line); }
        else if (line.startsWith('FAIL ')) { fail++; console.log(line); }
        else console.log(line);
    }
    if (!text.includes('DONE')) {
        fail++;
        console.log('FAIL 页面未在 45 秒内完成（可能脚本抛错）');
    }
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('测试异常：', e); process.exit(1); });
