'use strict';
/** 插入 Z 组：弹窗必须展示真实 Java 异常栈 */
const fs = require('node:fs');
const path = require('node:path');
const FILE = path.join(__dirname, '..', 'tools', 'check-ui.mjs');
const lines = fs.readFileSync(FILE, 'utf8').split('\n');

let idx = lines.findIndex((l) => l.includes('汇总输出'));
while (idx > 0 && !lines[idx].startsWith('/*')) idx -= 1;

const block = [
  "group('Z. 第63轮：崩溃弹窗高亮真实 Java 异常栈（不再只显示 Node 日志）');",
  "",
  "test('① openCrashDialog 必须接收并渲染 javaStack', () => {",
  "  const dlg = read('scripts/wmc-instance-dialog.js');",
  "  assert(/javaStack/.test(dlg), 'openCrashDialog 要解构 javaStack');",
  "  assert(/realErrorLog/.test(dlg), '要接收 realErrorLog');",
  "  assert(/wmc-crash__stack/.test(dlg), '要有异常栈区块');",
  "  assert(/wmc-crash__causedBy/.test(dlg), 'Caused by 要单独高亮');",
  "  assert(/真实 Java 报错/.test(dlg), '标题要明确「不是启动器日志」');",
  "  /* 前端兜底解析：后端没给栈时自己从日志里抽 */",
  "  assert(/parseStack/.test(dlg), '要有前端兜底解析');",
  "  assert(/Caused by:/.test(dlg), '要识别 Caused by');",
  "});",
  "",
  "test('② 弹窗里异常栈必须排在 reason 之前（最显眼位置）', () => {",
  "  const dlg = read('scripts/wmc-instance-dialog.js');",
  "  const stackIdx = dlg.indexOf('stackBox,');
  const reasonIdx = dlg.indexOf('el(\\'div\\', { class: \\'wmc-inst__reason\\' }', stackIdx);",
  "  assert(stackIdx > 0, '要有 stackBox');",
  "  assert(reasonIdx > stackIdx, 'stackBox 必须排在 reason 前面');",
  "  assert(dlg.indexOf('hintBox,') < stackIdx, 'hint 在最前，stack 紧随其后');",
  "});",
  "",
  "test('③ 异常栈要有朱砂高亮样式', () => {",
  "  const css = read('styles/wmc-instance.css');",
  "  assert(/\\.wmc-crash__stack\\s*\\{/.test(css), '要有 .wmc-crash__stack 样式');",
  "  assert(/border-left: 4px solid var\\(--wmc-cinnabar\\)/.test(css), '要用 4px 朱砂左粗边');",
  "  assert(/\\.wmc-crash__causedBy\\s*\\{/.test(css), '要有 Caused by 样式');",
  "  assert(/font-family: var\\(--wmc-font-mono\\)/.test(css), '栈要用等宽字体');",
  "  assert(/\\.wmc-crash__stackPre\\s*\\{/.test(css), '要有完整栈容器样式');",
  "  assert(/max-height: 168px/.test(css), '栈容器要限高可滚动');",
  "});",
  "",
  "test('④ 两个调用点都要把 javaStack 传进去', () => {",
  "  for (const f of ['scripts/wmc-home.js', 'scripts/wmc-instances.js']) {",
  "    const src = read(f);",
  "    assert(/javaStack: result\\.javaStack/.test(src), f + ' 要传 javaStack');",
  "    assert(/realErrorLog: result\\.realErrorLog/.test(src), f + ' 要传 realErrorLog');",
  "  }",
  "  /* 不能有重复的 hint 键（之前留过脏数据） */",
  "  const ins = read('scripts/wmc-instances.js');",
  "  const seg = ins.slice(ins.indexOf('openCrashDialog'), ins.indexOf('openCrashDialog') + 700);",
  "  const hintCount = (seg.match(/hint: result\\.hint/g) || []).length;",
  "  assert(hintCount === 1, 'hint 只能出现一次，实际 ' + hintCount);",
  "});",
  "",
  "test('⑤ 复制按钮要包含异常栈', () => {",
  "  const dlg = read('scripts/wmc-instance-dialog.js');",
  "  assert(/copyText/.test(dlg), '要有 copyText 变量');",
  "  assert(/真实 Java 报错/.test(dlg) && /完整日志尾部/.test(dlg), '复制内容要分两段');",
  "  assert(/writeText\\(copyText\\)/.test(dlg), '剪贴板要写 copyText');",
  "});",
  "",
];

lines.splice(idx, 0, ...block);
fs.writeFileSync(FILE, lines.join('\n'));
console.log('已插入 Z 组 5 条断言');
