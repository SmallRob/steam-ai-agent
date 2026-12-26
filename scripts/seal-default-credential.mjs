#!/usr/bin/env node
/**
 * 构建期工具：把「默认 token」密封成不透明密文，注入发布包
 * ---------------------------------------------------------------------------
 * 用法：
 *   node steam-ai-agent/scripts/seal-default-credential.mjs \
 *        --release=<发布机片段.json> \
 *        --token=<默认token>            # 或环境变量 SAA_DEFAULT_TOKEN \
 *        --scope=ai.chat,push \
 *        --base-url=https://api.example.com \
 *        --out=cred.json                # 只产出凭据片段（人工粘进主脚本）
 *
 *   node steam-ai-agent/scripts/seal-default-credential.mjs \
 *        --release=<发布机片段.json> --token=... --base-url=... \
 *        --target=steam-ai-agent.user.js --placeholder=__SAA_SEAL__
 *        # 直接把占位符替换掉（--placeholder 同时替换 __SAA_BASE_URL__）
 *
 * 【为什么在构建期做】
 *   密文里的默认 token 一旦进了发布包，就是公开的 —— 所以：
 *     · 明文 token **只存在于发布机**，构建产物里只有密文
 *     · 密文只有服务端能解（encSk 在服务端）
 *     · 密文只有发布机能造（signPriv 在发布机）→ 伪造的密文签名验不过
 *   配套的解密与验签在 data-hub/src/auth/（服务端）。
 *
 * 零 npm 依赖（复用 data-hub 的 seal 模块）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const HUB = path.resolve(__dirname, '../../data-hub/src/auth');
const A = require(path.join(HUB, 'index.js'));

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
        const eq = a.indexOf('=');
        if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
        else if (argv[i + 1] && !argv[i + 1].startsWith('--')) flags[a.slice(2)] = argv[++i];
        else flags[a.slice(2)] = true;
    } else positional.push(a);
}

function die(msg) {
    console.error(`✗ ${msg}`);
    process.exit(1);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
const releaseFile = flags.release || process.env.SAA_RELEASE_FILE;
if (!releaseFile) die('缺少 --release=<发布机片段.json>（该文件含签名私钥，只能待在发布机上）');
if (!fs.existsSync(releaseFile)) die(`发布机片段不存在：${releaseFile}`);

const token = flags.token || process.env.SAA_DEFAULT_TOKEN || '';
if (!token) die('缺少默认 token（--token=... 或环境变量 SAA_DEFAULT_TOKEN）');

const baseUrl = flags['base-url'] || process.env.SAA_BASE_URL || '';
const scopes = String(flags.scope || '').split(',').map((s) => s.trim()).filter(Boolean);

const release = A.keys.loadRelease(releaseFile);
const key = A.keys.getReleaseKey(release);

const payload = {
    v: 1,
    iss: flags.iss || 'steam-ai-agent',
    aud: flags.aud || 'saa-hub-auth',
    token,
    scope: scopes,
    exp: flags.exp ? Number(flags.exp) : 0,
    build: flags.build || '',
    quota: flags.rpm ? { rpm: Number(flags.rpm) } : undefined,
};

const { seal, kid } = A.seal.sealCredential(payload, key);

const cred = {
    seal,
    baseUrl,
    kid,
    scopes,
    note: 'seal 为不透明密文；明文 token 永不入包。服务端用 data-hub 的 auth 模块解密。',
};

console.error(`✓ 已密封 kid=${kid}（明文 token 未写入任何产物）`);

// ① 只产出凭据片段
if (flags.out) {
    fs.writeFileSync(flags.out, JSON.stringify(cred, null, 2), 'utf8');
    console.error(`  → ${flags.out}`);
}

// ② 注入目标文件
if (flags.target) {
    if (!fs.existsSync(flags.target)) die(`目标文件不存在：${flags.target}`);
    const placeholder = flags.placeholder || '__SAA_SEAL__';
    let text = fs.readFileSync(flags.target, 'utf8');
    if (!text.includes(placeholder)) {
        die(`目标文件里没有占位符 "${placeholder}"，请先在主脚本里留一行：const SAA_DEFAULT_CRED = { seal: '${placeholder}', baseUrl: '__SAA_BASE_URL__' };`);
    }
    const before = text;
    text = text.split(placeholder).join(seal);
    if (baseUrl) text = text.split('__SAA_BASE_URL__').join(baseUrl);
    if (text === before) die('替换失败：内容没有变化');
    fs.writeFileSync(flags.target, text, 'utf8');
    console.error(`  → 已注入 ${flags.target}`);
}

if (!flags.out && !flags.target) {
    console.log(JSON.stringify(cred, null, 2));
}
