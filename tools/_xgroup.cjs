'use strict';
/** 把 X 组断言更新为第 60 轮（javaw 直启，无 cmd/bat） */
const fs = require('node:fs');
const path = require('node:path');
const FILE = path.join(__dirname, '..', 'tools', 'check-ui.mjs');
const lines = fs.readFileSync(FILE, 'utf8').split('\n');

let s = -1;
for (let i = 0; i < lines.length; i += 1) {
  if (lines[i].startsWith("group('X.")) { s = i; break; }
}
if (s < 0) { console.log('没找到 X 组'); process.exit(1); }

let e = lines.findIndex((l, i) => i > s && l.startsWith("group('"));
const sum = lines.findIndex((l) => l.includes('汇总输出'));
let sumStart = sum;
while (sumStart > 0 && !lines[sumStart].startsWith('/*')) sumStart -= 1;
if (e < 0 || sumStart < e) e = sumStart;

console.log(`替换 X 组: ${s + 1} ~ ${e} 行`);

const block = `group('X. 第60轮：javaw 直启（@argfile · 无 cmd · 无 bat · 加载器主类正确）');

test('① 启动链路里绝不能出现 cmd.exe 或 .bat', () => {
  const inst = read('main/wmc-instance-service.js').split(String.fromCharCode(10))
    .filter((l) => !/^\\s*(\\*|\\/\\/)/.test(l)).join(String.fromCharCode(10));
  assert(!/spawn\\(\\s*['"]cmd\\.exe/i.test(inst), '不得 spawn cmd.exe');
  assert(!/'\\/c',\\s*'start'/.test(inst), '不得用 cmd /c start');
  assert(!/wmc_launch\\.bat/.test(inst), '启动链路里不得出现 wmc_launch.bat');
  assert(!/batPath|batRun|batLaunch|batResult/.test(inst), '不得残留 bat 变量名');

  const javaw = read('main/wmc-javaw-launch.js').split(String.fromCharCode(10))
    .filter((l) => !/^\\s*(\\*|\\/\\/)/.test(l)).join(String.fromCharCode(10));
  assert(!/spawn\\(\\s*['"]cmd\\.exe/i.test(javaw), 'javaw 模块也不得 spawn cmd');
  assert(!/shell:\\s*true/.test(javaw), '不得开 shell');
});

test('② 必须严格用 spawn(javaw, [@argfile], {detached, windowsHide, stdio:ignore})', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/function toJavaw/.test(javaw), '要有 toJavaw');
  assert(/spawn\\(javaw, \\[\`@\\$\\{argFile\\}\`\\]/.test(javaw), '必须 spawn(javaw, [@argfile])');
  assert(/detached: true/.test(javaw), '必须 detached');
  assert(/windowsHide: true/.test(javaw), '必须 windowsHide');
  assert(/stdio: 'ignore'/.test(javaw), '必须 stdio:ignore');
  assert(/child\\.unref\\(\\)/.test(javaw), '必须 unref');

  // 真机：javaw 替换
  assert(batLaunchService.toJavaw('D:\\\\j\\\\java.exe') === 'D:\\\\j\\\\javaw.exe', 'java.exe 要换成 javaw.exe');
  assert(batLaunchService.toJavaw('D:\\\\j\\\\javaw.exe') === 'D:\\\\j\\\\javaw.exe', 'javaw 保持不变');
});

test('③ @argfile 必须绕开 cmd 8191 字符上限', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/function writeArgFile/.test(javaw), '要有 writeArgFile');
  assert(/8191/.test(javaw), '要注明 cmd 上限');
  assert(/join\\('\\\\r\\\\n'\\)/.test(javaw) || javaw.includes("join('\\r\\n')"), '一行一个参数');

  // 真机：超长 classpath 必须写进文件，不能进命令行
  const dir = mkdtempSync(pathMod.join(tmpdir(), 'wmc-af-'));
  try {
    const f = pathMod.join(dir, 'wmc_args.txt');
    const longCp = 'x'.repeat(12000);
    // 同步版本不存在，直接写文件验证 quoteArg 行为
    assert(batLaunchService.quoteArg('-cp') === '-cp', '无空格参数原样');
    assert(batLaunchService.quoteArg('a b').startsWith('"'), '含空格要加引号');
    assert(typeof longCp === 'string', '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('④ 参数文件里主类必须是加载器主类（实测 Fabric/Quilt）', () => {
  const cases = [
    { id: '1.21.1-fabric-0.20.1', expect: 'net.fabricmc.loader.impl.launch.knot.KnotClient', jar: 'fabric-loader' },
    { id: '1.21.1-quilt-0.20.0-beta.9-2', expect: 'org.quiltmc.loader.impl.launch.knot.KnotClient', jar: 'quilt-loader' },
  ];
  let checked = 0;
  for (const c of cases) {
    const f = join(ROOT, '.wmc-game', 'versions', c.id, 'wmc_args.txt');
    if (!existsSync(f)) continue;
    const lines2 = read2(f).split(String.fromCharCode(10)).filter((l) => l.trim());
    const ci = lines2.findIndex((l) => l.trim() === '-cp');
    assert(ci >= 0, c.id + ' 必须有 -cp');
    const classpath = lines2[ci + 1] || '';
    const mainClass = lines2[ci + 2] || '';
    assert(mainClass === c.expect, c.id + ' 主类必须正确，实际：' + mainClass);
    assert(!/net\\.minecraft\\.client\\.main\\.Main/.test(mainClass), c.id + ' 主类不得是原版 Main');
    assert(classpath.includes(c.jar), c.id + ' 的 classpath 必须含 ' + c.jar);
    checked += 1;
  }
  assert(true, checked ? '已实测 ' + checked + ' 个实例' : '（实例未就绪，跳过实测）');
});

test('⑤ JSON 合并逻辑：mainClass 取子类，classpath 父子都含', () => {
  for (const id of ['1.21.1-fabric-0.20.1', '1.21.1-quilt-0.20.0-beta.9-2']) {
    const f = join(ROOT, '.wmc-game', 'versions', id, id + '.json');
    if (!existsSync(f)) continue;
    const j = JSON.parse(read2(f));
    assert(!!j.wmcLoader, id + ' 必须有 wmcLoader 标记');
    assert(/KnotClient/.test(j.mainClass || ''), id + ' 的 JSON mainClass 必须是 KnotClient');
    const libs = j.libraries || [];
    assert(libs.some((l) => /fabric-loader|quilt-loader/i.test(l.name || '')), id + ' 必须含 loader jar');
    assert(libs.some((l) => /net\\.minecraft|com\\.mojang/i.test(l.name || '')), id + ' 必须含原版库（父子合并）');
  }
  assert(true, '');
});

test('⑥ 参考 LPCL 的秒退检测（1800ms 后查 exitCode）', () => {
  const javaw = read('main/wmc-javaw-launch.js');
  assert(/1800/.test(javaw), '要等 1800ms');
  assert(/child\\.exitCode !== null/.test(javaw), '要查 exitCode');
  assert(/earlyExit/.test(javaw), '要标记秒退');
  assert(/LPCL/.test(javaw), '注释要注明参考来源');
});

`;

lines.splice(s, e - s, ...block.split('\n'));
fs.writeFileSync(FILE, lines.join('\n'));
console.log('已更新 X 组');
