/**
 * 生成多尺寸 ICO（256/128/64/48/32/16）
 * 用 Electron 内置 nativeImage 缩放，不引入任何依赖。
 * 多尺寸很重要：Windows 任务栏 32px、开始菜单 48px、窗口标题栏 16px，
 * 只有 256 一张的话 Windows 会硬缩，边缘会糊。
 */
const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.commandLine.appendSwitch('no-sandbox');

app.whenReady().then(() => {
  const ROOT = require('node:path').resolve(__dirname, '..');
  const src = path.join(ROOT, 'icon.ico');

  /* 读原图（nativeImage 支持从 ico 取一张） */
  let img = nativeImage.createFromPath(src);
  if (img.isEmpty()) {
    console.log('读取失败');
    app.exit(1);
    return;
  }
  const { width, height } = img.getSize();
  console.log('原图:', width + 'x' + height);

  const sizes = [256, 128, 64, 48, 32, 16];
  const pngs = [];
  for (const s of sizes) {
    const resized = img.resize({ width: s, height: s, quality: 'best' });
    const png = resized.toPNG();
    pngs.push({ size: s, png });
    console.log(`  ${s}x${s} → ${png.length} 字节`);
  }

  /* 拼 ICO：ICONDIR(6) + ICONDIRENTRY(16)*n + 各 PNG 数据 */
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);      /* reserved */
  header.writeUInt16LE(1, 2);      /* type = ico */
  header.writeUInt16LE(pngs.length, 4);

  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const p of pngs) {
    const e = Buffer.alloc(16);
    e[0] = p.size >= 256 ? 0 : p.size;   /* 256 用 0 表示 */
    e[1] = p.size >= 256 ? 0 : p.size;
    e[2] = 0;                            /* 调色板 */
    e[3] = 0;
    e.writeUInt16LE(1, 4);               /* color planes */
    e.writeUInt16LE(32, 6);              /* bits per pixel */
    e.writeUInt32LE(p.png.length, 8);
    e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += p.png.length;
  }

  const out = Buffer.concat([header, ...entries, ...pngs.map((p) => p.png)]);
  const dest = path.join(ROOT, 'icon.ico');
  fs.writeFileSync(dest, out);
  console.log(`\n已写入 ${dest} · ${out.length} 字节 · ${pngs.length} 张`);

  /* 同时存一张 512 的 png，安装包和图标都用得上 */
  const big = img.resize({ width: 512, height: 512, quality: 'best' }).toPNG();
  fs.writeFileSync(path.join(ROOT, 'icon-512.png'), big);
  console.log('已写入 icon-512.png');

  app.exit(0);
});
