/**
 * WMC · 运行时密钥读取（不进仓库）
 * ===========================================================================
 * 开源要求：代码里不能出现任何属于发布者的账号标识。
 * 微软登录需要一个 Azure 应用注册的 client id —— 它虽然是「公开客户端」
 * （不含密钥，本身不算密码），但它是发布者的应用身份，
 * 放出去等于让别人拿你的应用配额和品牌去登录。
 *
 * 读取顺序：
 *   ① 环境变量 WMC_MS_CLIENT_ID（打包/CI 时注入）
 *   ② 同目录下的 wmc-secrets.local.js（.gitignore 忽略，仅本机存在）
 *   ③ 都没有 → 返回空字符串，登录界面会提示「未配置」
 *
 * 本文件进仓库；真正的值在 ② 那个被忽略的文件里。
 * ===========================================================================
 */

'use strict';

let localSecrets = null;
try {
  /* 这个文件被 .gitignore 排除，只在开发者自己的机器上存在 */
  // eslint-disable-next-line global-require, import/no-unresolved
  localSecrets = require('./wmc-secrets.local.js');
} catch {
  localSecrets = null;
}

/** 微软登录的 client id；拿不到时返回 '' */
function msClientId() {
  const fromEnv = String(process.env.WMC_MS_CLIENT_ID || '').trim();
  if (fromEnv) return fromEnv;
  const fromLocal = String(localSecrets?.msClientId || '').trim();
  if (fromLocal) return fromLocal;
  return '';
}

module.exports = { msClientId };
