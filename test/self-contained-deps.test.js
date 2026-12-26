'use strict';
/**
 * 自包含运行时依赖守卫：所有 @require / @resource / 远程 JSON / HLTB 数据
 * 都来自 SmallRob/steam-ai-agent 自身仓库，并在本仓库内有对应源文件。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const OWN_RAW_PREFIX = 'https://raw.githubusercontent.com/SmallRob/steam-ai-agent/main/';

function urlToLocalRelative(url) {
    if (typeof url !== 'string' || !url.startsWith(OWN_RAW_PREFIX)) return null;
    return decodeURIComponent(url.slice(OWN_RAW_PREFIX.length));
}

function checkSelfContainedDeps(source, rootDir) {
    const problems = [];
    const headerEnd = source.indexOf('// ==/UserScript==');
    if (headerEnd < 0) return { ok: false, problems: ['缺少 ==/UserScript== 结束标记'], requires: [], resources: [] };
    const header = source.slice(0, headerEnd);

    const requires = [];
    const resources = [];
    for (const line of header.split(/\r?\n/)) {
        const req = line.match(/^\/\/\s*@require\s+(\S+)/);
        if (req) requires.push(req[1]);
        const res = line.match(/^\/\/\s*@resource\s+(\S+)\s+(\S+)/);
        if (res) resources.push({ name: res[1], url: res[2] });
        const upd = line.match(/^\/\/\s*@(updateURL|downloadURL)\s+(\S+)/);
        if (upd && !upd[2].startsWith(OWN_RAW_PREFIX)) problems.push(`${upd[1]} 未指向本仓: ${upd[2]}`);
    }

    for (const url of requires) {
        const rel = urlToLocalRelative(url);
        if (!rel) { problems.push(`@require 指向其他分发源: ${url}`); continue; }
        const p = path.join(rootDir, rel);
        if (!fs.existsSync(p) || fs.statSync(p).size === 0) problems.push(`@require 本地文件缺失: ${rel}`);
    }
    for (const r of resources) {
        const rel = urlToLocalRelative(r.url);
        if (!rel) { problems.push(`@resource ${r.name} 指向其他分发源: ${r.url}`); continue; }
        const p = path.join(rootDir, rel);
        if (!fs.existsSync(p) || fs.statSync(p).size === 0) problems.push(`@resource 本地文件缺失: ${rel}`);
    }

    const mustReq = ['libs/saa-game-news.lib.js', 'libs/saa-search.lib.js'];
    const mappedReq = requires.map((u) => urlToLocalRelative(u));
    for (const rel of mustReq) if (!mappedReq.includes(rel)) problems.push(`缺少本仓 @require: ${rel}`);
    const mappedRes = resources.map((r) => [r.name, urlToLocalRelative(r.url)]);
    if (!mappedRes.some(([name, rel]) => name === 'saaSkills' && rel === 'script_libs/saa-skills.json')) {
        problems.push('@resource saaSkills 未指向 script_libs/saa-skills.json');
    }

    if (source.includes('steam-namespace') || source.includes('scriptcat.org/lib/')) {
        problems.push('主脚本仍包含 steam-namespace 或 scriptcat.org/lib 外部源码/数据引用');
    }

    const rulesMatch = source.match(/RULES_REMOTE_URL_DEFAULT\s*=\s*\n?\s*'([^']+)'/);
    if (!rulesMatch || urlToLocalRelative(rulesMatch[1]) !== 'script_libs/saa-rules-knowledge.json') {
        problems.push('规则知识库 RULES_REMOTE_URL_DEFAULT 未指向本仓 script_libs/saa-rules-knowledge.json');
    }

    const hltbMatch = source.match(/PC_HLTB_BASE\s*=\s*'([^']+)'/);
    const expectedHltbBase = `${OWN_RAW_PREFIX}data`;
    if (!hltbMatch || hltbMatch[1] !== expectedHltbBase) {
        problems.push('HLTB 索引 PC_HLTB_BASE 未指向本仓 data 目录');
    } else {
        const dataDir = path.join(rootDir, 'data');
        const manifestPath = path.join(dataDir, 'hltb-index-v1.manifest.json');
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (manifest.shards !== 8) problems.push(`HLTB manifest.shards 应为 8，实际 ${manifest.shards}`);
            let total = 0;
            for (let i = 0; i < 8; i++) {
                const shard = JSON.parse(fs.readFileSync(path.join(dataDir, `hltb-index-v1.${i}.json`), 'utf8'));
                if (!Array.isArray(shard.ids) || shard.ids.length !== shard.years.length || shard.ids.length !== shard.story.length) {
                    problems.push(`HLTB 分片 ${i} 数组长度不一致`);
                }
                total += shard.ids.length;
            }
            if (total !== manifest.entries) problems.push(`HLTB 条目总数 ${total} 与 manifest.entries ${manifest.entries} 不一致`);
        } catch (e) {
            problems.push(`HLTB 本地文件读取失败: ${e.message}`);
        }
    }

    return { ok: problems.length === 0, problems, requires, resources };
}

const rootDir = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(rootDir, 'steam-ai-agent.user.js'), 'utf8');
let pass = 0;
function check(name, fn) {
    fn();
    pass++;
    console.log(`PASS ${name}`);
}

check('主脚本全部运行时依赖来自本仓且本地文件完整', () => {
    const r = checkSelfContainedDeps(src, rootDir);
    assert.deepStrictEqual(r.problems, []);
    assert.strictEqual(r.ok, true);
});

check('变异自检：@require 改回其他仓库 CDN 时被守卫拦截', () => {
    const own = `${OWN_RAW_PREFIX}libs/saa-search.lib.js`;
    const mutated = src.replace(own, 'https://cdn.jsdelivr.net/gh/SmallRob/steam-namespace@main/libs/saa-search.lib.js');
    assert.notStrictEqual(mutated, src);
    assert.strictEqual(checkSelfContainedDeps(mutated, rootDir).ok, false);
});

check('变异自检：规则知识库 URL 改回其他仓库时被守卫拦截', () => {
    const own = `${OWN_RAW_PREFIX}script_libs/saa-rules-knowledge.json`;
    const mutated = src.replace(own, 'https://raw.githubusercontent.com/SmallRob/steam-namespace/main/data/saa-rules-knowledge.json');
    assert.notStrictEqual(mutated, src);
    assert.strictEqual(checkSelfContainedDeps(mutated, rootDir).ok, false);
});

console.log(`\n自包含依赖测试通过：${pass}/3（含 2 项变异自检）`);
