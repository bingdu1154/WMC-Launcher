/**
 * 决定性实验：同一个 URL，带 UA vs 不带 UA（Node 的 fetch 默认不发 User-Agent）
 * 用法：node tools/probe-ua.cjs
 */
'use strict';

const UA = { 'user-agent': 'WMC-Launcher/1.0 (+https://wmc-launcher.local)', accept: '*/*' };

async function probe(label, url, headers) {
  try {
    const response = await fetch(url, { redirect: 'follow', headers, signal: AbortSignal.timeout(20000) });
    let body = '';
    if (response.ok) body = (await response.text()).slice(0, 50).replace(/\s+/g, ' ');
    else {
      try { body = (await response.text()).slice(0, 90).replace(/\s+/g, ' '); } catch { /* ignore */ }
    }
    console.log(`  ${response.ok ? '✓' : '✗'} ${String(response.status).padEnd(4)} ${label.padEnd(38)} ${body}`);
    return response.status;
  } catch (error) {
    console.log(`  ✗ ERR  ${label.padEnd(38)} ${error.message.slice(0, 70)}`);
    return 0;
  }
}

(async () => {
  const VERSION_JSON = 'https://piston-meta.mojang.com/v1/packages/08a32684a4ae5f090525b7b29c59a8cc6e983277/1.21.7.json';
  const MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
  const BMCL_VERSION = 'https://bmclapi2.bangbang93.com/v1/packages/08a32684a4ae5f090525b7b29c59a8cc6e983277/1.21.7.json';
  const BMCL_MANIFEST = 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json';
  const FABRIC_META = 'https://meta.fabricmc.net/v2/versions/loader/1.21.7';
  const BMCL_ASSETS_ROOT = 'https://bmclapi2.bangbang93.com/assets/';

  console.log('=== 不带任何请求头（Node fetch 默认无 User-Agent，浏览器/CDN 可能直接 400）===');
  await probe('piston-meta: version_manifest', MANIFEST, undefined);
  await probe('piston-meta: 1.21.7.json', VERSION_JSON, undefined);
  await probe('bmclapi2: version_manifest', BMCL_MANIFEST, undefined);
  await probe('bmclapi2: 1.21.7.json', BMCL_VERSION, undefined);
  await probe('fabric meta: loader/1.21.7', FABRIC_META, undefined);
  await probe('bmclapi2: /assets/（空路径）', BMCL_ASSETS_ROOT, undefined);

  console.log('\n=== 带 User-Agent（现在代码里的行为）===');
  await probe('piston-meta: version_manifest', MANIFEST, UA);
  await probe('piston-meta: 1.21.7.json', VERSION_JSON, UA);
  await probe('bmclapi2: version_manifest', BMCL_MANIFEST, UA);
  await probe('bmclapi2: 1.21.7.json', BMCL_VERSION, UA);
  await probe('fabric meta: loader/1.21.7', FABRIC_META, UA);
  await probe('bmclapi2: /assets/（空路径）', BMCL_ASSETS_ROOT, UA);
})().catch((error) => { console.error('探针异常：', error?.stack || error); process.exit(1); });