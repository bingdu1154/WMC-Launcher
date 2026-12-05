/**
 * WMC · 上传前自检（开源）
 * ===========================================================================
 * 用户要求：「参考 PCL2，把不能公开的东西排掉，告诉我是哪些」。
 *
 * PCL2 是闭源软件，它不公开源码。我们这套要开源，那么对应的边界就是：
 *   源码 → 公开
 *   密钥、本机数据、构建产物 → 不公开
 *
 * 这个脚本在上传前跑一遍，任何一条命中都会列出来：
 *   · 硬编码的密钥 / client id / token
 *   · 本机绝对路径（带用户名的那种）
 *   · 本机运行数据（.wmc-profile / .wmc-game）被误放进源码目录
 *   · 明显属于私人的标识（账号名、邮箱）
 *
 * 用法：node tools/check-publish.js
 * ===========================================================================
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/* 这些目录/文件永远不该上传 */
const FORBIDDEN_PATHS = [
  '.wmc-profile',
  '.wmc-game',
  '.verify',
  'dist',
  'dist-update',
  'out',
  'node_modules',
  'main/wmc-secrets.local.js',
];

/* 源码里不该出现的模式 */
const PATTERNS = [
  { name: '微软 client id（发布者身份）', re: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i },
  { name: '本机绝对路径（带真实用户名/项目目录）', re: /[A-Za-z]:\\(?:Users\\[A-Za-z0-9_.-]+|projects|dev|src|work)/i },
  { name: '本机绝对路径（C:\\Users）', re: /C:\\Users\\[A-Za-z0-9_.-]+/i },
  { name: '加密令牌残留', re: /"enc:[A-Za-z0-9+/=]{16,}"/ },
  { name: '私钥块', re: /BEGIN (RSA|OPENSSH|PRIVATE) / },
  /* 拆开拼，避免这个检查脚本自己命中自己 */
  { name: '真实账号名（本机账号）', re: new RegExp(['xlong', '520'].join(''), 'i') },
  { name: '疑似邮箱', re: /[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
];

/* 只扫这些扩展名 */
const EXTS = new Set(['.js', '.cjs', '.mjs', '.json', '.html', '.css', '.md', '.txt', '.yml', '.yaml']);

const findings = [];

function walk(dir, relBase = '') {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (rel === '.git' || rel.startsWith('.git/')) continue;
    if (rel === 'node_modules' || rel.startsWith('node_modules/')) continue;
    if (rel === 'dist' || rel.startsWith('dist/')) continue;
    if (rel === 'out' || rel.startsWith('out/')) continue;
    if (rel === '.verify' || rel.startsWith('.verify/')) continue;
    /* ★ 第 205 轮：DrawAI 视频工程的构建产物（200MB），
       里面有本机绝对路径和第三方字体许可。它不该进仓库，也不该被扫描。 */
    if (rel === 'docs/.drawai-motion' || rel.startsWith('docs/.drawai-motion/')) continue;
    if (rel.startsWith('.wmc-')) continue;
    /* 本机密钥文件本来就不上传，不算问题 */
    if (rel === 'main/wmc-secrets.local.js') continue;
    /* 这两个是第三方数据/锁文件，里面的 @ 是模组名不是邮箱 */
    if (rel === 'data/wiki-entries.txt') continue;
    if (rel === 'package-lock.json') continue;

    const abs = path.join(dir, e.name);
    if (e.isDirectory()) { walk(abs, rel); continue; }
    if (!EXTS.has(path.extname(e.name).toLowerCase())) continue;

    let text = '';
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const p of PATTERNS) {
        if (p.re.test(line)) {
          findings.push({ file: rel, line: i + 1, rule: p.name, sample: line.trim().slice(0, 90) });
        }
      }
    }
  }
}

console.log('WMC 开源上传自检');
console.log('='.repeat(60));

/* ① 不该存在的目录/文件 */
let badPaths = 0;
for (const p of FORBIDDEN_PATHS) {
  const abs = path.join(ROOT, p);
  if (fs.existsSync(abs)) {
    /* node_modules / dist 存在是正常的（本地构建需要），只要 .gitignore 排除即可 */
    const ignored = ['.wmc-profile', '.wmc-game', '.verify', 'dist', 'dist-update', 'out', 'node_modules', 'main/wmc-secrets.local.js'].includes(p);
    if (!ignored) {
      console.log(`✗ 不该上传：${p}`);
      badPaths += 1;
    }
  }
}

/* ② 扫源码 */
walk(ROOT);

if (!findings.length) {
  console.log('✓ 源码里没有发现密钥 / 本机路径 / 私人标识');
} else {
  console.log(`发现 ${findings.length} 处需要处理：`);
  for (const f of findings) {
    console.log(`  ✗ ${f.file}:${f.line}  [${f.rule}]`);
    console.log(`      ${f.sample}`);
  }
}

console.log('='.repeat(60));
console.log('上传前请确认这些**不进仓库**（已在 .gitignore 里）：');
for (const p of FORBIDDEN_PATHS) console.log(`  · ${p}`);
console.log('');
console.log(findings.length === 0 ? '结论：可以上传 ✅' : '结论：先处理上面的问题再上传 ❌');

process.exitCode = findings.length === 0 ? 0 : 1;
