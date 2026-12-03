#!/usr/bin/env node
/**
 * 把「写死的 px 字号」改成 rem，让「字号 90% / 110%」真正生效。
 *
 * 原理：根字号 = 16px × --wmc-font-scale，rem 自动跟着缩放。
 *   12px  → 0.75rem   （12/16）
 *   11.5px → 0.719rem
 * 只改 font-size 声明，不动别的属性；行高也不动（它是相对单位，会自己跟）。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.resolve(__dirname, '..', 'styles');
const BASE = 16;
const SKIP = new Set(['preview.css']);

let files = 0;
let hits = 0;

for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.css') && !SKIP.has(f))) {
  const full = path.join(DIR, file);
  let css = fs.readFileSync(full, 'utf8');
  const before = css;

  // font-size: 12px  /  font-size: 11.5px  → rem
  css = css.replace(/(font-size:\s*)(\d+(?:\.\d+)?)px\b/g, (m, pre, num) => {
    const rem = Number(num) / BASE;
    hits += 1;
    // 保留三位小数足够，去掉多余的 0
    return pre + `${Number(rem.toFixed(3))}rem`;
  });

  if (css !== before) {
    fs.writeFileSync(full, css);
    files += 1;
  }
}

console.log(`改了 ${files} 个文件，${hits} 处 font-size`);
