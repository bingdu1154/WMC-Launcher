/**
 * WMC 启动器 · CurseForge 下载地址修正
 * ===========================================================================
 * ★ 第 120 轮新增（用户反馈：「CurseForge 资源无法下载，你就不能学学 PCL2
 *   咋做的下载」）
 *
 * 照抄 PCL2 的做法 —— `Plain Craft Launcher 2/Modules/Resource/ResourceVersion.vb:414`
 *
 *   Public Shared Function ParseCurseForgeDownloadUrls(Url As String) As List(Of String)
 *       Return {
 *           Url.Replace("-service.overwolf.wtf", ".forgecdn.net")
 *              .Replace("://edge.", "://mediafilez.")
 *              .Replace("://media.", "://mediafilez."),
 *           Url.Replace("://edge.", "://mediafilez.")
 *              .Replace("://media.", "://mediafilez."),
 *           Url.Replace("-service.overwolf.wtf", ".forgecdn.net"),
 *           Url.Replace("://media.", "://edge."),
 *           Url
 *       }.Distinct.ToList
 *   End Function
 *
 * 为什么需要这个：
 *   CurseForge 的下载地址有多个 CDN 前缀，其中 `mediafilez` / `edge` /
 *   `media` 三者经常某个抽风（DNS 污染、地域限制）。PCL2 的做法是
 *   把一个地址展开成 5 个变体，逐个尝试，直到成功。
 *   PCL2 源码里那句注释说得很直白：「对脑残 CurseForge 的下载地址进行多种修正」。
 *
 * 另外还加了 mcimirror 镜像作为最后一道回退（PCL2 的 DlSourceModGet 也是这么干的）。
 * ===========================================================================
 */
'use strict';

/**
 * 把一个 CurseForge 下载地址展开成多个候选
 * @param {string} url 原始地址
 * @returns {string[]} 去重后的候选列表（按优先级排序）
 */
function expandCurseForgeUrls(url) {
  const raw = String(url || '').trim();
  if (!raw) return [];

  const out = [];

  /* ① PCL2 的 5 个变体 */
  out.push(
    raw.replace('-service.overwolf.wtf', '.forgecdn.net')
      .replace('://edge.', '://mediafilez.')
      .replace('://media.', '://mediafilez.'),
  );
  out.push(
    raw.replace('://edge.', '://mediafilez.')
      .replace('://media.', '://mediafilez.'),
  );
  out.push(raw.replace('-service.overwolf.wtf', '.forgecdn.net'));
  out.push(raw.replace('://media.', '://edge.'));
  out.push(raw);

  /* ② 镜像回退（PCL2 的 DlSourceModGet 也做这个替换） */
  const mirrored = raw
    .replace('edge.forgecdn.net', 'mod.mcimirror.top')
    .replace('mediafilez.forgecdn.net', 'mod.mcimirror.top')
    .replace('media.forgecdn.net', 'mod.mcimirror.top');
  if (mirrored !== raw) out.push(mirrored);

  /* ③ 去重（保持顺序） */
  return [...new Set(out.filter(Boolean))];
}

/**
 * 判断一个 URL 是不是 CurseForge 的 CDN
 */
function isCurseForgeUrl(url) {
  return /forgecdn\.net|overwolf\.wtf|curseforge\.com\/.*\/download/.test(String(url || ''));
}

/**
 * 把一组 URL 全部展开（去重）
 * @param {string[]} urls
 * @returns {string[]}
 */
function expandAll(urls = []) {
  const out = [];
  for (const u of urls) {
    const s = String(u || '').trim();
    if (!s) continue;
    if (isCurseForgeUrl(s)) {
      for (const v of expandCurseForgeUrls(s)) {
        if (!out.includes(v)) out.push(v);
      }
    } else if (!out.includes(s)) {
      out.push(s);
    }
  }
  return out;
}

module.exports = { expandCurseForgeUrls, expandAll, isCurseForgeUrl };
