/**
 * 400 排查：把 1.21.7 会请求到的每个 URL（官方 + 镜像）逐个打出来
 * 用法：node tools/probe-400.cjs [版本号]
 */
'use strict';

const dl = require('./../main/wmc-download-service.js');

const VERSION = process.argv[2] || '1.21.7';

async function status(url, { method = 'GET', log = true } = {}) {
  try {
    const response = await fetch(url, {
      method,
      redirect: 'follow',
      headers: dl.HEADERS,
      signal: AbortSignal.timeout(25000),
    });
    const data = { status: response.status, url, final: response.url, type: response.headers.get('content-type') || '' };
    if (log) {
      const mark = response.ok ? '✓' : '✗';
      console.log(`  ${mark} ${String(response.status).padEnd(4)} ${url}`);
      if (response.url !== url) console.log(`         ↳ 跳到 ${response.url.slice(0, 110)}`);
    }
    return data;
  } catch (error) {
    if (log) console.log(`  ✗ ERR  ${url}\n         ${error.message.slice(0, 110)}`);
    return { status: 0, url, error: error.message };
  }
}

(async () => {
  console.log(`=== 1) 版本清单 & 找 ${VERSION} ===`);
  const manifestUrl = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
  const manifest = await (await fetch(manifestUrl, { headers: dl.HEADERS, redirect: 'follow' })).json();
  const hit = manifest.versions.find((v) => v.id === VERSION);
  if (!hit) { console.log(`  ✗ 清单里没有 ${VERSION}（最新是 ${manifest.latest.release}）`); process.exit(1); }
  console.log(`  版本 JSON（官方）: ${hit.url}`);

  console.log(`\n=== 2) 版本 JSON：官方 vs 我的镜像映射 ===`);
  const mirrorVersion = dl.mirrorUrl(hit.url);
  console.log(`  映射结果: ${mirrorVersion}`);
  await status(hit.url);
  await status(mirrorVersion);

  const detail = await (await fetch(hit.url, { headers: dl.HEADERS, redirect: 'follow' })).json();
  console.log(`\n=== 3) 客户端 jar（downloads.client） ===`);
  if (detail.downloads?.client?.url) {
    await status(detail.downloads.client.url, { method: 'HEAD' });
    const mirrorClient = dl.mirrorUrl(detail.downloads.client.url);
    console.log(`  映射结果: ${mirrorClient}`);
    await status(mirrorClient, { method: 'HEAD' });
  }

  console.log(`\n=== 4) 资源索引（assetIndex） ===`);
  if (detail.assetIndex?.url) {
    await status(detail.assetIndex.url, { method: 'HEAD' });
    const mirrorIndex = dl.mirrorUrl(detail.assetIndex.url);
    console.log(`  映射结果: ${mirrorIndex}`);
    await status(mirrorIndex, { method: 'HEAD' });
  }

  console.log(`\n=== 5) 依赖库（取前 3 个） ===`);
  const libs = (detail.libraries || []).filter((l) => l.downloads?.artifact?.url).slice(0, 3);
  for (const lib of libs) {
    const artifact = lib.downloads.artifact;
    await status(artifact.url, { method: 'HEAD' });
    const mirror = dl.mirrorUrl(artifact.url);
    if (mirror) { console.log(`  映射: ${mirror}`); await status(mirror, { method: 'HEAD' }); }
  }
  console.log(`  依赖库总数: ${(detail.libraries || []).length}`);

  console.log(`\n=== 6) 资源素材（取 index 里第一个对象的 hash） ===`);
  const index = await (await fetch(detail.assetIndex.url, { headers: dl.HEADERS, redirect: 'follow' })).json();
  const first = Object.values(index.objects || {})[0];
  if (first) {
    const official = `https://resources.download.minecraft.net/${first.hash.slice(0, 2)}/${first.hash}`;
    await status(official, { method: 'HEAD' });
    const mirror = dl.mirrorUrl(official);
    console.log(`  映射结果: ${mirror}`);
    await status(mirror, { method: 'HEAD' });
    console.log(`  资源对象总数: ${Object.keys(index.objects || {}).length}`);
  }

  console.log('\n=== 7) 其它可能被用到的官方源 ===');
  for (const url of [
    'https://launchermeta.mojang.com/mc/game/version_manifest.json',
    'https://launcher.mojang.com/v1/objects/0000000000000000000000000000000000000000/server.jar',
    'https://piston-meta.mojang.com/v1/packages/0000000000000000000000000000000000000000/17.json',
  ]) {
    await status(url, { method: 'HEAD' });
    const mirror = dl.mirrorUrl(url);
    if (mirror) { console.log(`  映射: ${mirror}`); await status(mirror, { method: 'HEAD' }); }
  }
})().catch((error) => { console.error('探针异常：', error?.stack || error); process.exit(1); });