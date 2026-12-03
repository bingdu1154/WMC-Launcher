/**
 * WMC 启动器 · 版本继承链解析（第 62 轮，照抄 LPCL installer.mjs:440-478）
 * ===========================================================================
 * 为什么需要它：
 *   Forge / NeoForge 安装后，官方 installer 在 versions/ 下生成的是一个
 *   **只含加载器差异**的 JSON，真正的原版参数（--gameDir / --assetsDir /
 *   --username 等）全都在它 inheritsFrom 指向的父版本 JSON 里。
 *
 *   如果只读子 JSON，就会得到一个残缺的 arguments：
 *     game: ["--launchTarget", "forge_client"]      ← 只有 2 项
 *     jvm : ["-Djava.net.preferIPv6Addresses=system"] ← 只有 1 项
 *   启动必然失败（缺 --fml.* 和全部游戏参数）。
 *
 *   LPCL 的做法是在**启动时**沿 inheritsFrom 往上把所有 JSON 串起来合并
 *   （见 E:\LPCL\resources\app\server\installer.mjs:440 loadVersionChain）。
 *   WMC 之前是在**安装时**合并写死一份 JSON，容易漏、也容易产生重复库。
 *   现在改成 LPCL 那样：启动时实时解析继承链。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** 安全读 JSON */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * 在 versionsDir 里找某个 versionId 对应的 JSON 文件。
 * 兼容两种命名：<id>/<id>.json 与 <id>/*.json（非 wmc- 开头）。
 */
function locateVersionJson(versionsDir, versionId) {
  if (!versionId) return null;
  const dir = path.join(versionsDir, versionId);
  const direct = path.join(dir, `${versionId}.json`);
  if (fs.existsSync(direct)) return direct;
  try {
    const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('wmc-'));
    /* 优先同名，其次第一个 */
    const same = names.find((f) => f === `${versionId}.json`);
    if (same) return path.join(dir, same);
    if (names.length) return path.join(dir, names[0]);
  } catch { /* 目录不存在 */ }
  return null;
}

/**
 * 解析版本继承链并合并（照抄 LPCL loadVersionChain）。
 *
 * 合并规则（与 LPCL 完全一致）：
 *   · libraries 父子**全部拼接**（父在前，子在后）
 *   · arguments.game / arguments.jvm 父子**全部拼接**（父在前，子在后）
 *   · mainClass 取**子**的（子优先）
 *   · assetIndex / assets / javaVersion 子优先，缺则用父
 *
 * @returns {{ok:boolean, detail:object, chain:string[], errors:string[]}}
 */
function loadVersionChain(versionsDir, versionId) {
  const errors = [];
  const seen = new Set();
  const chain = [];
  let current = versionId;

  while (current) {
    if (seen.has(current)) {
      errors.push(`版本继承关系出现循环：${[...seen].join(' → ')} → ${current}`);
      break;
    }
    seen.add(current);

    const jsonPath = locateVersionJson(versionsDir, current);
    if (!jsonPath) {
      errors.push(`找不到版本 JSON：${current}`);
      break;
    }
    const detail = readJson(jsonPath);
    if (!detail) {
      errors.push(`版本 JSON 解析失败：${jsonPath}`);
      break;
    }
    chain.push({ id: current, detail, jsonPath });
    current = detail.inheritsFrom || '';
  }

  if (!chain.length) {
    return { ok: false, detail: null, chain: [], errors };
  }

  /* 从最底层（原版）往上合并 —— 与 LPCL 同一个方向 */
  const base = chain[chain.length - 1];
  let merged = { ...base.detail, id: versionId };

  for (let index = chain.length - 2; index >= 0; index -= 1) {
    const child = chain[index].detail;
    const parent = merged;
    const hasArguments = Boolean(parent.arguments || child.arguments);
    const mergedArguments = hasArguments ? {
      game: [...(parent.arguments?.game || []), ...(child.arguments?.game || [])],
      jvm: [...(parent.arguments?.jvm || []), ...(child.arguments?.jvm || [])],
    } : undefined;

    merged = {
      ...parent,
      ...child,
      id: versionId,
      inheritsFrom: undefined,
      libraries: [...(parent.libraries || []), ...(child.libraries || [])],
      ...(mergedArguments ? { arguments: mergedArguments } : {}),
      assetIndex: child.assetIndex || parent.assetIndex,
      assets: child.assets || parent.assets,
      downloads: parent.downloads,
      javaVersion: child.javaVersion || parent.javaVersion,
      mainClass: child.mainClass || parent.mainClass,
      minecraftArguments: child.minecraftArguments || parent.minecraftArguments,
    };
  }

  return {
    ok: true,
    detail: merged,
    chain: chain.map((c) => c.id),
    errors,
  };
}

/**
 * 库去重（按 group:artifact，子版本优先）。
 *
 * ⚠ 为什么必须去重：
 *   Forge 的父子 JSON 里会有 60+ 个同名库（JarJarFileSystems / guava /
 *   securemodules / asm 等），全拼进 classpath 会让 JVM 加载到重复类，
 *   引发 "duplicate class" 或 "unsupported class file version"。
 *
 * 规则：后出现的（更靠子版本）覆盖先出现的，保持首次出现的位置。
 */
function dedupeLibraries(libraries) {
  const byKey = new Map();
  const order = [];
  for (const lib of libraries || []) {
    const name = String(lib?.name || '');
    if (!name) continue;
    const parts = name.split(':');
    /* ⚠ 第 62 轮关键：key 必须**带上 classifier**！
       原来只用 group:artifact，会把
         org.lwjgl:lwjgl:3.3.3              （真正的库）
         org.lwjgl:lwjgl:3.3.3:natives-windows-x86  （32位 natives）
       当成同一个，后者覆盖前者 → 库里只剩 x86 natives →
       Forge 启动报 "Module org.lwjgl not found"。

       正确 key = group:artifact:version:classifier
       另外：不同平台的 natives（linux/macos/windows）也必须区分。 */
    const key = parts.length >= 4
      ? `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}`
      : `${parts[0]}:${parts[1]}:${parts[2] || ''}:`;
    if (!byKey.has(key)) order.push(key);
    byKey.set(key, lib);          // 后面的覆盖前面的（子优先）
  }
  return order.map((k) => byKey.get(k));
}

module.exports = {
  locateVersionJson,
  loadVersionChain,
  dedupeLibraries,
  readJson,
};
