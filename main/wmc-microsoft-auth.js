/**
 * WMC 启动器 · 微软正版登录（主进程）
 * ===========================================================================
 * 用「设备代码流（Device Code Flow）」——这是微软给无浏览器/桌面应用的标准 OAuth 流程，
 * 不需要内嵌浏览器、不需要本地 http 回调端口、不碰 UAC，全部是标准 HTTPS 请求：
 *
 *   ① POST /devicecode   → 拿到 user_code + verification_uri + device_code
 *   ② 用户在浏览器里输入 user_code 并同意
 *   ③ 我们按 interval 轮询 /token → 拿到 Microsoft 的 access_token + refresh_token
 *   ④ Xbox Live 认证（XBL）→ XSTS 授权
 *   ⑤ Minecraft 服务认证 → 拿到真正的 mc accessToken
 *   ⑥ /minecraft/profile → 拿到 uuid + 正版皮肤
 *
 * 为什么不用 authorization code + 本地回调：
 *   · 要起一个本地 http server 监听端口，容易被防火墙拦、也被用户当成"开端口"
 *   · 设备码流是微软官方推荐的桌面端方案，PCL2 / HMCL 也都用这条
 *
 * ⚠ 已知限制（如实写在这，不藏着）：
 *   · 客户端 ID 必须先在 Azure 门户里注册为「移动和桌面应用程序」并开启公共客户端流。
 *     发布者需要自己的注册应用，client id 放在 main/wmc-secrets.local.js（不进仓库）。
 *   · 微软要求 redirect URI 里勾选 "Allow public client flows"，
 *     否则 /devicecode 会返回 AADSTS700016 或 unauthorized_client。
 *   · refresh_token 有效期约 90 天，每次刷新会滚动续期；这里落盘保存，下次免登录。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');

/* ------------------------------------------------------------------ 常量 */

/* [第 180 轮] 开源前把发布者的 Azure 应用 client id 从代码里拿掉。
   微软登录仍需要它，但值改从「环境变量 / 本机 wmc-secrets.local.js」读，
   那个文件被 .gitignore 排除，不会随仓库公开。
   拿不到时 clientId 为空，登录界面会提示未配置，不会尝试用别人的应用。 */
const { msClientId } = require('./wmc-secrets.js');
const DEFAULT_CLIENT_ID = msClientId();
const TENANT = 'consumers';
const SCOPE = 'XboxLive.signin offline_access';

const URLS = {
  deviceCode: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/devicecode`,
  token: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`,
  xbl: 'https://user.auth.xboxlive.com/user/authenticate',
  xsts: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  mcLogin: 'https://api.minecraftservices.com/authentication/login_with_xbox',
  mcProfile: 'https://api.minecraftservices.com/minecraft/profile',
  mcEntitlements: 'https://api.minecraftservices.com/entitlements/mcstore',
};

/* XSTS 错误码 → 人话（官方文档列出的几种，实测最常见的就这几个） */
const XSTS_ERRORS = {
  2148916233: '这个微软账号还没有 Xbox 档案。请先到 xbox.com 登录一次创建档案，再来启动器登录。',
  2148916235: '该账号所在地区不支持 Xbox Live。',
  2148916236: '该账号需要先在 Xbox 官网完成成人验证。',
  2148916237: '该账号需要先在 Xbox 官网完成成人验证。',
  2148916238: '这是未成年账号，需要由家长加入 Microsoft 家庭组后才能登录。',
  2148916227: '该账号已被 Xbox Live 封禁。',
};

/* ------------------------------------------------------------------ HTTP */

/**
 * 极简 HTTPS 请求（不引第三方库）。
 * 用 node:https 而不是全局 fetch，因为要精确控制 timeout 与错误归类。
 */
function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let payload = body;
    const hdrs = { Accept: 'application/json', ...headers };
    if (payload && typeof payload === 'object' && !Buffer.isBuffer(payload)) {
      const isJson = !String(hdrs['Content-Type'] || '').includes('x-www-form-urlencoded');
      if (isJson) {
        payload = JSON.stringify(payload);
        hdrs['Content-Type'] = hdrs['Content-Type'] || 'application/json';
      } else {
        payload = new URLSearchParams(payload).toString();
      }
      hdrs['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = https.request(url, { method, headers: hdrs, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON 响应 */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('timeout', () => { req.destroy(new Error(`请求超时（${timeoutMs}ms）：${url}`)); });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** 把 OAuth 的错误响应翻译成人话（微软的错误字段很不统一，三种都要认） */
function oauthErrorText(res) {
  const j = res.json || {};
  const code = j.error || '';
  const desc = j.error_description || '';
  /* 微软会在 description 里塞 "AADSTS700016: Application with identifier ..." 这种长串，
     把 AADSTS 码单独拎出来，方便用户直接搜 */
  const aad = (desc.match(/AADSTS\d+/) || [])[0] || '';
  const firstLine = String(desc).split(/[\r\n]/)[0].replace(/Trace ID:.*$/, '').trim();

  const hint = (() => {
    switch (aad) {
      case 'AADSTS700016':
        return '这个客户端 ID 在 Azure 里不存在，或者不是「个人微软账户」可用的应用。'
          + '请确认应用注册的「受支持的账户类型」选了「个人 Microsoft 账户」。';
      case 'AADSTS7000218':
        return '应用没开启「允许公共客户端流」。'
          + 'Azure 门户 → 应用注册 → 身份验证 → 高级设置 → 允许公共客户端流 = 是。';
      case 'AADSTS9002325':
        return '应用类型没有勾选「移动和桌面应用程序」，设备码流被拒绝。';
      case 'AADSTS50020':
        return '这个账号不属于该应用的租户。请确认租户用的是 consumers。';
      default: break;
    }
    if (code === 'authorization_pending') return '等待用户在浏览器里完成授权…';
    if (code === 'slow_down') return '轮询太快，稍后继续。';
    if (code === 'expired_token') return '设备码已过期（通常 15 分钟），请重新发起登录。';
    if (code === 'authorization_declined') return '用户拒绝了授权。';
    if (code === 'bad_verification_code') return '设备码无效，请重新发起登录。';
    return '';
  })();

  return {
    code, aadsts: aad,
    message: firstLine || code || `HTTP ${res.status}`,
    hint,
  };
}

/* ------------------------------------------------------------------ 设备码流 */

/**
 * 第 1 步：申请设备码
 * @returns {{device_code,user_code,verification_uri,expires_in,interval,message}}
 */
async function startDeviceCode(params = {}) {
  const clientId = String(params.clientId || DEFAULT_CLIENT_ID).trim();
  if (!clientId) throw new Error('缺少客户端 ID（Azure 应用注册里的「应用程序(客户端) ID」）');

  const res = await request(URLS.deviceCode, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: { client_id: clientId, scope: SCOPE },
    timeoutMs: 30000,
  });

  if (res.status !== 200 || !res.json?.device_code) {
    const err = oauthErrorText(res);
    const error = new Error(err.message || `申请设备码失败（HTTP ${res.status}）`);
    error.code = err.code || 'DEVICE_CODE_FAILED';
    error.hint = err.hint;
    error.aadsts = err.aadsts;
    error.raw = res.json;
    throw error;
  }

  const j = res.json;
  return {
    ok: true,
    clientId,
    deviceCode: j.device_code,          // 内部轮询用，不要给界面显示
    userCode: j.user_code,              // 给用户抄的短码
    verificationUri: j.verification_uri || j.verification_url || 'https://microsoft.com/link',
    verificationUriComplete: j.verification_uri_complete || '',
    expiresIn: Number(j.expires_in || 900),
    interval: Math.max(1, Number(j.interval || 5)),
    message: j.message || `请在浏览器打开 ${j.verification_uri} 并输入代码 ${j.user_code}`,
    startedAt: Date.now(),
  };
}

/**
 * 第 2 步：轮询直到用户完成授权（或超时/取消）
 * @param {{clientId,deviceCode,interval,expiresIn,onTick?,shouldAbort?}} params
 * @returns Microsoft 的 token 响应 {access_token,refresh_token,expires_in,...}
 */
async function pollDeviceToken(params = {}) {
  const clientId = String(params.clientId || DEFAULT_CLIENT_ID).trim();
  const deviceCode = String(params.deviceCode || '');
  if (!deviceCode) throw new Error('缺少设备码');
  let interval = Math.max(1, Number(params.interval || 5));
  const deadline = Date.now() + Math.min(Number(params.expiresIn || 900), 1800) * 1000;

  for (;;) {
    if (Date.now() > deadline) {
      const error = new Error('登录超时（设备码已过期），请重新发起登录');
      error.code = 'expired_token';
      throw error;
    }
    if (params.shouldAbort?.()) {
      const error = new Error('已取消登录');
      error.code = 'cancelled';
      throw error;
    }

    await new Promise((r) => setTimeout(r, interval * 1000));
    params.onTick?.({ elapsedMs: Date.now() - (deadline - Number(params.expiresIn || 900) * 1000) });

    const res = await request(URLS.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: {
        client_id: clientId,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: deviceCode,
      },
      timeoutMs: 30000,
    });

    if (res.status === 200 && res.json?.access_token) return res.json;

    const err = oauthErrorText(res);
    if (err.code === 'authorization_pending') continue;
    if (err.code === 'slow_down') { interval += 5; continue; }

    const error = new Error(err.message || `换取令牌失败（HTTP ${res.status}）`);
    error.code = err.code || 'TOKEN_FAILED';
    error.hint = err.hint;
    error.aadsts = err.aadsts;
    throw error;
  }
}

/** 用 refresh_token 静默续期（下次启动免登录） */
async function refreshMicrosoftToken(params = {}) {
  const clientId = String(params.clientId || DEFAULT_CLIENT_ID).trim();
  const refreshToken = String(params.refreshToken || '');
  if (!refreshToken) {
    const error = new Error('没有可用的 refresh_token');
    error.code = 'NO_REFRESH_TOKEN';
    throw error;
  }
  const res = await request(URLS.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken, scope: SCOPE },
    timeoutMs: 30000,
  });
  if (res.status !== 200 || !res.json?.access_token) {
    const err = oauthErrorText(res);
    const error = new Error(err.message || `刷新令牌失败（HTTP ${res.status}）`);
    error.code = err.code || 'REFRESH_FAILED';
    error.hint = err.hint;
    /* invalid_grant = refresh_token 失效（改密码 / 90 天没登录 / 用户撤销授权）
       → 上层应该清掉本地账号，让用户重新走设备码登录 */
    error.needsRelogin = err.code === 'invalid_grant' || res.status === 400;
    throw error;
  }
  return res.json;
}

/* ------------------------------------------------------------------ Xbox Live 链 */

/** 第 3 步：XBL 用户认证 */
async function xboxLiveAuthenticate(msAccessToken) {
  const res = await request(URLS.xbl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-xbl-contract-version': '1' },
    body: {
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msAccessToken}` },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    },
    timeoutMs: 30000,
  });
  if (res.status !== 200 || !res.json?.Token) {
    const error = new Error(`Xbox Live 认证失败（HTTP ${res.status}）`);
    error.code = 'XBL_FAILED';
    error.raw = res.json;
    throw error;
  }
  return { token: res.json.Token, userHash: res.json.DisplayClaims?.xui?.[0]?.uhs || '' };
}

/** 第 4 步：XSTS 授权（拿 MCP 用的令牌 + 用户哈希） */
async function xstsAuthorize(xblToken) {
  const res = await request(URLS.xsts, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-xbl-contract-version': '1' },
    body: {
      Properties: { SandboxId: 'RETAIL', UserTokens: [xblToken] },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT',
    },
    timeoutMs: 30000,
  });
  if (res.status !== 200 || !res.json?.Token) {
    const xerr = res.json?.XErr;
    const error = new Error(XSTS_ERRORS[xerr] || `XSTS 授权失败（HTTP ${res.status}${xerr ? `，XErr=${xerr}` : ''}）`);
    error.code = xerr ? `XSTS_${xerr}` : 'XSTS_FAILED';
    error.xerr = xerr;
    error.raw = res.json;
    throw error;
  }
  return {
    token: res.json.Token,
    userHash: res.json.DisplayClaims?.xui?.[0]?.uhs || '',
  };
}

/** 第 5 步：用 XSTS 令牌登录 Minecraft 服务 */
async function minecraftLogin(xstsToken, userHash) {
  const res = await request(URLS.mcLogin, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: { identityToken: `XBL3.0 x=${userHash};${xstsToken}` },
    timeoutMs: 30000,
  });
  if (res.status !== 200 || !res.json?.access_token) {
    /* 最常见：这个账号没买 Minecraft。微软返回 401 + 一段空响应 */
    const error = new Error(
      res.status === 401
        ? '这个微软账号没有购买 Minecraft（或没有创建角色）。请先在官方启动器里登录一次并进入游戏。'
        : `Minecraft 认证失败（HTTP ${res.status}）`,
    );
    error.code = res.status === 401 ? 'NO_MINECRAFT_ENTITLEMENT' : 'MC_LOGIN_FAILED';
    error.raw = res.json;
    throw error;
  }
  return {
    accessToken: res.json.access_token,
    expiresIn: Number(res.json.expires_in || 86400),
  };
}

/** 第 6 步：拉正版档案（uuid / 皮肤 / 披风） */
async function fetchMinecraftProfile(mcAccessToken) {
  const res = await request(URLS.mcProfile, {
    headers: { Authorization: `Bearer ${mcAccessToken}` },
    timeoutMs: 30000,
  });
  if (res.status !== 200 || !res.json?.id) {
    const error = new Error(
      res.status === 404
        ? '这个账号还没有 Minecraft 角色（Java 版档案），请先在官方启动器里创建名字。'
        : `获取 Minecraft 档案失败（HTTP ${res.status}）`,
    );
    error.code = res.status === 404 ? 'NO_PROFILE' : 'PROFILE_FAILED';
    error.raw = res.json;
    throw error;
  }
  const j = res.json;
  /* 皮肤 URL 里的 hash 是签名，直接给渲染层用 <img> 能显示 */
  const skin = (j.skins || []).find((s) => s.state === 'ACTIVE') || (j.skins || [])[0] || null;
  const cape = (j.capes || []).find((c) => c.state === 'ACTIVE') || (j.capes || [])[0] || null;
  return {
    uuid: String(j.id || '').replace(/-/g, ''),
    uuidDashed: String(j.id || ''),
    name: String(j.name || ''),
    skins: j.skins || [],
    capes: j.capes || [],
    skinUrl: skin?.url || null,
    skinVariant: skin?.variant || 'CLASSIC',
    capeUrl: cape?.url || null,
  };
}

/* ------------------------------------------------------------------ 一次完整登录 */

/**
 * 从 Microsoft access_token 一路走到 Minecraft 档案（④⑤⑥ 三步）
 * 设备码轮询成功后直接调它；refresh 之后也调它。
 */
async function completeChain(msAccessToken, onStep) {
  onStep?.({ step: 'xbl', message: 'Xbox Live 认证…' });
  const xbl = await xboxLiveAuthenticate(msAccessToken);

  onStep?.({ step: 'xsts', message: 'XSTS 授权…' });
  const xsts = await xstsAuthorize(xbl.token);

  onStep?.({ step: 'minecraft', message: '登录 Minecraft 服务…' });
  const mc = await minecraftLogin(xsts.token, xsts.userHash);

  onStep?.({ step: 'profile', message: '读取正版档案…' });
  const profile = await fetchMinecraftProfile(mc.accessToken);
  onStep?.({ step: 'done', message: `已登录：${profile.name}` });

  return {
    ...profile,
    accessToken: mc.accessToken,
    mcExpiresIn: mc.expiresIn,
    xuid: (() => {
      /* xuid 就在 XSTS 令牌里，但解析 JWT 只为拿这个字段不值当，
         档案接口不返回它，这里留空；单人/多人游戏都用不到 xuid。 */
      return '';
    })(),
  };
}

/**
 * 完整登录（设备码 + 全链）
 * @param {{clientId?, onUserCode?, onStep?, shouldAbort?}} params
 */
async function loginInteractive(params = {}) {
  const device = await startDeviceCode(params);
  params.onUserCode?.(device);
  const token = await pollDeviceToken({
    clientId: device.clientId,
    deviceCode: device.deviceCode,
    interval: device.interval,
    expiresIn: device.expiresIn,
    shouldAbort: params.shouldAbort,
  });
  const result = await completeChain(token.access_token, params.onStep);
  return {
    ...result,
    refreshToken: token.refresh_token || '',
    msExpiresIn: Number(token.expires_in || 3600),
    clientId: device.clientId,
  };
}

/** 用 refresh_token 免登录恢复 */
async function loginWithRefreshToken(params = {}) {
  const token = await refreshMicrosoftToken(params);
  const result = await completeChain(token.access_token, params.onStep);
  return {
    ...result,
    /* 微软可能不返回新的 refresh_token（部分租户行为），那就沿用旧的 */
    refreshToken: token.refresh_token || String(params.refreshToken || ''),
    msExpiresIn: Number(token.expires_in || 3600),
    clientId: String(params.clientId || DEFAULT_CLIENT_ID),
  };
}

/* ============================================================================
   账号存储：落盘到 <userData>/wmc-accounts.json
   ----------------------------------------------------------------------------
   只存必要字段；accessToken 是 Minecraft 的令牌（约 24 小时有效），
   refreshToken 是微软的（约 90 天）。都写在本机用户目录，不往外发。
   ========================================================================== */

function accountsFile(userDataDir) {
  return path.join(userDataDir || process.cwd(), 'wmc-accounts.json');
}

/**
 * ★ 第 94 轮修复（数据丢失 bug）：读-改-写必须保留全部字段
 * ---------------------------------------------------------------------------
 * 病情：readAccounts 只返回 { currentId, accounts }，而 writeAccounts 把整个
 * 文件覆盖写回。只要走一次「读 → 改 → 写」（saveAccount / setCurrentAccount /
 * removeAccount / 切换账号都会走），wmc-accounts.json 里的 offlineSlots
 * 就被**静默抹掉** —— 用户填的 4 个离线名字全没了。
 *
 * 修法：读写都走同一个全量结构（accounts + offlineSlots + currentId），
 * readAccounts 保留所有未知字段（...rest），写回时原样带上。
 */
/* ===========================================================================
   [第 166 轮] 用户要求：「重要的密钥要加密，比如正版登录的」
   ---------------------------------------------------------------------------
   原来 accessToken / refreshToken 是**明文**写在 accounts.json 里的：
     { "accessToken": "eyJ...", "refreshToken": "M.C5..." }
   任何能读到这个文件的东西（另一个程序、误传的日志、备份）都能直接拿去用。

   现在改成用 Electron 的 safeStorage 加密后再落盘：
     · Windows  → DPAPI，密钥绑当前用户，换机器/换用户都解不开
     · macOS    → Keychain
     · Linux    → libsecret / kwallet
   加密后的值带 "enc:" 前缀，读取时自动识别前缀解密；
   老文件里的明文仍然能读（下次写入时自动升级成密文）。
   =========================================================================== */
const SECRET_FIELDS = ['accessToken', 'refreshToken', 'mcToken'];
const SECRET_PREFIX = 'enc:';

function getSafeStorage() {
  try {
    /* 主进程里可用；渲染进程/单元测试里拿不到就退化成明文（不影响功能） */
    const { safeStorage } = require('electron');
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function'
      && safeStorage.isEncryptionAvailable()) {
      return safeStorage;
    }
  } catch { /* 忽略 */ }
  return null;
}

function sealSecret(value) {
  const text = String(value == null ? '' : value);
  if (!text) return text;
  if (text.startsWith(SECRET_PREFIX)) return text;   // 已经是密文
  const ss = getSafeStorage();
  if (!ss) return text;                              // 系统不支持就保持明文
  try {
    return SECRET_PREFIX + ss.encryptString(text).toString('base64');
  } catch {
    return text;
  }
}

function openSecret(value) {
  const text = String(value == null ? '' : value);
  if (!text.startsWith(SECRET_PREFIX)) return text;   // 老明文，原样返回
  const ss = getSafeStorage();
  if (!ss) return text;                               // 解不了就原样返回，别把账号弄丢
  try {
    return ss.decryptString(Buffer.from(text.slice(SECRET_PREFIX.length), 'base64'));
  } catch {
    return '';
  }
}

/** 把账号对象里的敏感字段加密 / 解密 */
function sealAccount(acc) {
  if (!acc || typeof acc !== 'object') return acc;
  const out = { ...acc };
  for (const f of SECRET_FIELDS) {
    if (typeof out[f] === 'string' && out[f]) out[f] = sealSecret(out[f]);
  }
  return out;
}

function openAccount(acc) {
  if (!acc || typeof acc !== 'object') return acc;
  const out = { ...acc };
  for (const f of SECRET_FIELDS) {
    if (typeof out[f] === 'string' && out[f]) out[f] = openSecret(out[f]);
  }
  return out;
}

function readAccounts(userDataDir) {
  try {
    const raw = fs.readFileSync(accountsFile(userDataDir), 'utf8');
    const j = JSON.parse(raw);
    return {
      ...j,                                   // 保留 offlineSlots 等所有字段
      currentId: String(j.currentId || ''),
      accounts: (Array.isArray(j.accounts) ? j.accounts : []).map(openAccount),
      offlineSlots: Array.isArray(j.offlineSlots) ? j.offlineSlots : [],
    };
  } catch {
    return { currentId: '', accounts: [], offlineSlots: [] };
  }
}

function writeAccounts(userDataDir, data) {
  const file = accountsFile(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  /* [第 166 轮] 令牌等敏感字段加密后再落盘 */
  const sealed = {
    ...data,
    accounts: (Array.isArray(data.accounts) ? data.accounts : []).map(sealAccount),
  };
  fs.writeFileSync(file, JSON.stringify(sealed, null, 2), 'utf8');
  return file;
}

/** 存一个账号（同 uuid 覆盖，设为当前） */
function saveAccount(userDataDir, account) {
  const data = readAccounts(userDataDir);
  const id = `msa:${account.uuid || account.name}`;
  const record = {
    id,
    type: 'msa',
    typeLabel: '正版登录',
    online: true,
    name: account.name,
    uuid: account.uuid,
    uuidDashed: account.uuidDashed || '',
    accessToken: account.accessToken || '',
    refreshToken: account.refreshToken || '',
    clientId: account.clientId || DEFAULT_CLIENT_ID,
    skinUrl: account.skinUrl || null,
    skinVariant: account.skinVariant || 'CLASSIC',
    capeUrl: account.capeUrl || null,
    avatarGlyph: String(account.name || 'W').charAt(0).toUpperCase(),
    updatedAt: new Date().toISOString(),
  };
  const idx = data.accounts.findIndex((a) => a.id === id);
  if (idx >= 0) data.accounts[idx] = { ...data.accounts[idx], ...record };
  else data.accounts.push(record);
  data.currentId = id;
  writeAccounts(userDataDir, data);
  return record;
}

function setCurrentAccount(userDataDir, id) {
  const data = readAccounts(userDataDir);
  const target = data.accounts.find((a) => a.id === id);
  if (!target) return null;
  data.currentId = id;
  writeAccounts(userDataDir, data);
  return target;
}

function removeAccount(userDataDir, id) {
  const data = readAccounts(userDataDir);
  const before = data.accounts.length;
  data.accounts = data.accounts.filter((a) => a.id !== id);
  if (data.currentId === id) data.currentId = data.accounts[0]?.id || '';
  writeAccounts(userDataDir, data);
  return { removed: before - data.accounts.length, currentId: data.currentId };
}

/** 当前账号（给 IPC account.get 用）；没有就返回 null，由上层回退离线 */
function currentAccount(userDataDir) {
  const data = readAccounts(userDataDir);
  const found = data.accounts.find((a) => a.id === data.currentId);
  return found || null;
}

/**
 * 确保账号的 mc accessToken 还有效：过期就用 refreshToken 续 + 重走 Xbox 链。
 * 为什么不顺便校验 mc token 是否真有效：Minecraft 的 token 没有 introspection 接口，
 * 只能等游戏里 401 才知道。这里按保存时的 expiresIn 估一个安全窗口。
 */
async function ensureFreshAccount(userDataDir, account, onStep) {
  if (!account) return null;
  if (account.type !== 'msa') return account;
  const age = Date.now() - new Date(account.updatedAt || 0).getTime();
  /* 留 5 分钟安全余量；超过 20 小时就续 */
  if (age < 20 * 3600 * 1000 && account.accessToken) return account;
  if (!account.refreshToken) return account;
  try {
    const fresh = await loginWithRefreshToken({
      refreshToken: account.refreshToken,
      clientId: account.clientId,
      onStep,
    });
    return saveAccount(userDataDir, fresh);
  } catch (error) {
    /* 续期失败不该拦住启动：游戏会用旧 token 试，401 的话用户自己会看到 */
    if (error?.needsRelogin) {
      return { ...account, needsRelogin: true, reason: error.message };
    }
    return account;
  }
}

module.exports = {
  DEFAULT_CLIENT_ID,
  URLS,
  SCOPE,
  /* 底层步骤（自检/调试可单独调） */
  startDeviceCode,
  pollDeviceToken,
  refreshMicrosoftToken,
  xboxLiveAuthenticate,
  xstsAuthorize,
  minecraftLogin,
  fetchMinecraftProfile,
  completeChain,
  /* 对外主入口 */
  loginInteractive,
  loginWithRefreshToken,
  /* 账号存储 */
  accountsFile,
  readAccounts,
  writeAccounts,
  saveAccount,
  setCurrentAccount,
  removeAccount,
  currentAccount,
  ensureFreshAccount,
};
