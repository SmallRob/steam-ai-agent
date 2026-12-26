#!/usr/bin/env node
'use strict';
/**
 * steam-ai-agent · 技能库分发副本生成器
 * ===========================================================================
 * 把 data-hub 的技能文件编译成**纯 JSON** 副本，供「没装 data-hub」的机器兜底：
 *   · steam-ai-agent/script_libs/saa-skills.json   —— CDN 分发用（纯数据，不执行远程代码）
 *   · steam-ai-agent/script_libs/saa-skills.lib.js —— 同内容的 JS 包装（window.SAASkills）
 *
 * ⭐ 解析逻辑**不在这里实现** —— 直接 require data-hub/src/skills.js，
 *    保证「CDN 副本」与「本机服务返回的内容」永远一致。
 *
 * 用法：
 *   node steam-ai-agent/scripts/build-skills.js          # 生成
 *   node steam-ai-agent/scripts/build-skills.js --check  # 只校验是否漂移（CI 用）
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { loadSkills, skillIndex } = require(path.join(ROOT, 'data-hub', 'src', 'skills.js'));

const OUT_DIR = path.join(ROOT, 'steam-ai-agent', 'script_libs');
const OUT_JSON = path.join(OUT_DIR, 'saa-skills.json');
const OUT_LIB = path.join(OUT_DIR, 'saa-skills.lib.js');

function buildPayload() {
    const loaded = loadSkills();
    return {
        version: '1.0.0',
        updatedAt: new Date().toISOString().slice(0, 10),
        source: 'data-hub/skills',
        // ⚠️ note 写在这里（而不是手改生成物）—— 手改会在下次重新生成时丢失
        note: 'SAA 技能库（**生成物**）—— 由 data-hub/skills/*/SKILL.md 编译而来，'
            + '是浏览器 agent 读技能（readSkill 工具）的 CDN 兜底副本（@resource saaSkills）。'
            + '唯一事实来源在私有仓 steam-userscripts 的 data-hub/skills/<id>/SKILL.md；'
            + '改技能请改源文件后运行 node steam-ai-agent/scripts/build-skills.js 重新生成，'
            + '再把本文件分发到 steam-namespace 的 data/saa-skills.json。',
        skills: loaded.skills.map((s) => ({
            id: s.id,
            title: s.title,
            summary: s.summary,
            version: s.version,
            source: s.source,
            chars: s.chars,
            sections: s.sections,
            agentTools: s.agentTools,
            commands: s.commands,
            content: s.content,
        })),
    };
}

function renderLib(payload) {
    const json = JSON.stringify(payload);
    return `// ==UserScript==
// @name         SAA Skills Library (SAA-Suite)
// @name:en      SAA Skills Library (SAA-Suite)
// @namespace    https://github.com/steam-card-view
// @version      1.0.0
// @description  SAA Steam 技能库（v1.0.0）：把 data-hub 的技能文件编译成结构化技能注册表，供浏览器 agent 按需读取（readSkill 工具）。零依赖纯数据 + 纯函数：list/read/search/getSection/formatAsContext/merge（CDN 热更新覆盖）。⚠️ 本文件是生成物，改技能请改 data-hub/skills/*/SKILL.md 后运行 node steam-ai-agent/scripts/build-skills.js。
// @description:en SAA Skills Library v1.0.0 — Compiles data-hub skill files into a structured skill registry for browser agents to read on demand (readSkill tool). Zero-dependency pure data + functions: list/read/search/getSection/formatAsContext/merge. GENERATED FILE — edit data-hub/skills/*/SKILL.md and run node steam-ai-agent/scripts/build-skills.js.
// @author       hshow
// @license      MIT
// @match        *://*/*
// @noframes
// ==/UserScript==

/*
 * SAA Skills Library v1.0.0 —— 生成物，勿手改
 *   源：data-hub/skills/*/SKILL.md（解析逻辑复用 data-hub/src/skills.js）
 *   重新生成：node steam-ai-agent/scripts/build-skills.js
 *   校验漂移：node steam-ai-agent/scripts/build-skills.js --check
 *
 * API（挂 window.SAASkills）：
 *   list() / read(name, sectionId?) / search(query, limit?)
 *   getSection(name, id) / formatAsContext(name, opts) / merge(payload)
 */

(function (global) {
    'use strict';

    const VERSION = '1.0.0';
    const DEFAULT_CHAR_LIMIT = 2400;
    const BUILTIN = ${json};
    let registry = BUILTIN;

    function findSkill(name) {
        if (!name) return null;
        const key = String(name).trim().toLowerCase();
        const list = registry.skills || [];
        return list.find((s) => s.id.toLowerCase() === key)
            || list.find((s) => s.id.toLowerCase().indexOf(key) >= 0)
            || list.find((s) => String(s.title || '').toLowerCase().indexOf(key) >= 0)
            || null;
    }

    function list() {
        return (registry.skills || []).map((s) => ({
            id: s.id, title: s.title, summary: s.summary, version: s.version,
            chars: s.chars,
            sections: (s.sections || []).map((x) => ({ id: x.id, title: x.title, chars: x.body.length })),
            agentTools: s.agentTools || [], commands: s.commands || [],
        }));
    }

    function getSection(name, id) {
        const s = findSkill(name);
        if (!s) return { ok: false, error: '技能不存在' };
        const secs = s.sections || [];
        const sec = secs.find((x) => x.id === id) || secs.find((x) => x.title === id)
            || secs.find((x) => x.id.indexOf(String(id).toLowerCase()) >= 0);
        if (!sec) return { ok: false, error: '小节不存在', available: secs.map((x) => x.id) };
        return { ok: true, id: sec.id, title: sec.title, body: sec.body };
    }

    function read(name, sectionId) {
        const s = findSkill(name);
        if (!s) return { ok: false, error: '技能不存在：' + name, available: (registry.skills || []).map((x) => x.id) };
        if (sectionId) {
            const sec = getSection(s.id, sectionId);
            if (!sec.ok) return sec;
            return { ok: true, id: s.id, title: s.title, section: sec.id, sectionTitle: sec.title, content: sec.body };
        }
        return {
            ok: true, id: s.id, title: s.title, summary: s.summary, content: s.content, chars: s.chars,
            sections: (s.sections || []).map((x) => ({ id: x.id, title: x.title })),
            agentTools: s.agentTools || [], commands: s.commands || [],
        };
    }

    function search(query, limit) {
        const q = String(query || '').trim().toLowerCase();
        const max = Math.max(1, Math.min(Number(limit) || 8, 30));
        if (!q) return [];
        const out = [];
        for (const s of (registry.skills || [])) {
            for (const sec of (s.sections || [])) {
                const idx = sec.body.toLowerCase().indexOf(q);
                if (idx < 0) continue;
                out.push({
                    id: s.id, title: s.title, sectionId: sec.id, sectionTitle: sec.title,
                    snippet: sec.body.slice(Math.max(0, idx - 60), Math.max(0, idx - 60) + 220).replace(/\\n+/g, ' '),
                });
                if (out.length >= max) return out;
            }
        }
        return out;
    }

    function formatAsContext(name, opts) {
        const o = opts || {};
        const limit = Math.max(200, Number(o.charLimit) || DEFAULT_CHAR_LIMIT);
        const s = findSkill(name);
        if (!s) return '';
        const parts = ['# ' + s.title + (s.summary ? '\\n' + s.summary : '')];
        const wanted = o.section || null;
        let used = parts[0].length;
        for (const sec of (s.sections || [])) {
            if (wanted && sec.id !== wanted && sec.title !== wanted) continue;
            const block = '\\n\\n## ' + sec.title + '\\n' + sec.body;
            if (used + block.length > limit) {
                const room = limit - used;
                if (room > 200) parts.push(block.slice(0, room) + '\\n…（已截断）');
                break;
            }
            parts.push(block); used += block.length;
        }
        return parts.join('');
    }

    function merge(payload) {
        if (!payload || !Array.isArray(payload.skills) || !payload.skills.length) {
            return { ok: false, error: '技能载荷结构不对（需要 { skills: [...] }）' };
        }
        registry = {
            skills: payload.skills.map((s) => Object.assign({}, s, {
                sections: (s.sections || []).map((x) => Object.assign({}, x)),
            })),
            updatedAt: payload.updatedAt || null,
            source: payload.source || 'remote',
        };
        return { ok: true, count: registry.skills.length };
    }

    const API = {
        VERSION, BUILTIN,
        getVersion: () => VERSION,
        getSkillIds: () => (registry.skills || []).map((s) => s.id),
        list, read, search, getSection, formatAsContext, merge,
        getSource: () => registry.source || 'builtin',
    };

    global.SAASkills = API;
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;
}

function main() {
    const check = process.argv.includes('--check');
    const payload = buildPayload();
    const json = JSON.stringify(payload, null, 2);
    const lib = renderLib(payload);

    if (check) {
        const curJson = fs.existsSync(OUT_JSON) ? fs.readFileSync(OUT_JSON, 'utf8') : '';
        const curLib = fs.existsSync(OUT_LIB) ? fs.readFileSync(OUT_LIB, 'utf8') : '';
        // ⚠️ 日期要**两种形态**都剥掉，否则校验恒为红：
        //   · saa-skills.json 是 JSON.stringify(payload, null, 2) → `"updatedAt": "2026-10-24"`（冒号后有空格）
        //   · saa-skills.lib.js 把整个 payload **压缩**后内嵌 → `"updatedAt":"2026-10-24"`（冒号后无空格）
        //   之前只剥了第一种 + 一个早已不存在的 `const UPDATED_AT = '...'` 写法，
        //   于是「昨天建的副本」今天一校验就报漂移 —— CI 长期挂红，与内容其实无关。
        const strip = (s) => s
            .replace(/"updatedAt": "[^"]*"/g, '"updatedAt": ""')
            .replace(/"updatedAt":"[^"]*"/g, '"updatedAt":""')
            .replace(/const UPDATED_AT = '[^']*';/g, "const UPDATED_AT = '';");
        if (strip(curJson) !== strip(json) || strip(curLib) !== strip(lib)) {
            console.error('✗ 技能分发副本与 data-hub/skills 已漂移 —— 请运行：node steam-ai-agent/scripts/build-skills.js');
            process.exit(1);
        }
        console.log(`✓ 技能分发副本与源一致（${payload.skills.length} 个技能）`);
        return;
    }

    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(OUT_JSON, json, 'utf8');
    fs.writeFileSync(OUT_LIB, lib, 'utf8');
    console.log(`✓ 已生成 ${path.relative(ROOT, OUT_JSON)}（${payload.skills.length} 个技能，${(json.length / 1024).toFixed(1)} KB）`);
    console.log(`✓ 已生成 ${path.relative(ROOT, OUT_LIB)}（${(lib.length / 1024).toFixed(1)} KB）`);
    for (const s of skillIndex(payload.skills)) {
        console.log(`  · ${s.id} · ${s.sections.length} 小节 · ${s.chars} 字符 · 工具 ${s.agentTools.length} 个`);
    }
}

if (require.main === module) main();

module.exports = { buildPayload, OUT_JSON, OUT_LIB };
