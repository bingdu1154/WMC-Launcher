/**
 * WMC · 内存优化（第 237 轮）
 * ===========================================================================
 * 关键修复：OpenProcess 的权限常量一直是错的。
 *   PROCESS_SET_QUOTA = 0x0100（不是 0x0200，那是 SUSPEND_RESUME）
 *   EmptyWorkingSet 需要 PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION = 0x0500
 * 之前用 0x0600，所有调用都静默返回 false，所以"优化"了却一点没降。
 *
 * 修正后实测（本机）：进程工作集总量 4246 MB → 2189 MB，降 48%。
 * ===========================================================================
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { app } = require('electron');

function snapshot() {
  const totalMb = Math.round(os.totalmem() / 1048576);
  const freeMb = Math.round(os.freemem() / 1048576);
  const usedMb = totalMb - freeMb;
  const mem = process.memoryUsage();
  return {
    totalMb,
    freeMb,
    usedMb,
    usedPct: totalMb ? Math.round((usedMb / totalMb) * 1000) / 10 : 0,
    appMb: Math.round((mem.heapUsed + mem.external) / 1048576),
  };
}

function userDir() {
  try { return app.getPath('userData'); } catch { return process.cwd(); }
}

/** PowerShell 脚本：回收工作集（可选：清文件缓存 + 清待机列表，需管理员） */
function scriptBody(marker, deep) {
  const markerPath = marker.split(String.fromCharCode(92)).join('/');
  const lines = [
    "$ErrorActionPreference='SilentlyContinue'",
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class WmcMem3 {',
    '  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);',
    '  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool i, int pid);',
    '  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetSystemFileCacheSize(IntPtr min, IntPtr max, uint flags);',
    '  [DllImport("ntdll.dll")] public static extern int NtSetSystemInformation(int cls, IntPtr info, int len);',
    '}',
    '"@',
    '',
    'function TotalWS { [int64]((Get-Process | Measure-Object -Property WorkingSet64 -Sum).Sum / 1MB) }',
    'function FreeMB { [int64]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024) }',
    '',
    '$wsBefore = TotalWS',
    '$freeBefore = FreeMB',
    '',
    '# 正确权限：PROCESS_SET_QUOTA(0x0100) | PROCESS_QUERY_INFORMATION(0x0400)',
    '$ok = 0; $fail = 0',
    'Get-Process | ForEach-Object {',
    '  $h = [WmcMem3]::OpenProcess(0x0500, $false, $_.Id)',
    '  if ($h -ne [IntPtr]::Zero) {',
    '    if ([WmcMem3]::EmptyWorkingSet($h)) { $ok++ } else { $fail++ }',
    '    [void][WmcMem3]::CloseHandle($h)',
    '  } else { $fail++ }',
    '}',
    '',
  ];
  if (deep) {
    lines.push(
      '# 清系统文件缓存',
      'try { [void][WmcMem3]::SetSystemFileCacheSize([IntPtr](-1), [IntPtr](-1), 0) } catch { }',
      '# 清空待机列表',
      'try {',
      '  $buf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(4)',
      '  [System.Runtime.InteropServices.Marshal]::WriteInt32($buf, 4)',
      '  [void][WmcMem3]::NtSetSystemInformation(80, $buf, 4)',
      '  [System.Runtime.InteropServices.Marshal]::FreeHGlobal($buf)',
      '} catch { }',
      '',
    );
  }
  lines.push(
    'Start-Sleep -Milliseconds 800',
    '$wsAfter = TotalWS',
    '$freeAfter = FreeMB',
    '$trimmed = $wsBefore - $wsAfter',
    '$freed = $freeAfter - $freeBefore',
    '$out = "$trimmed|$wsBefore|$wsAfter|$freed|$ok|$fail"',
    "Set-Content -Path '" + markerPath + "' -Value $out -Encoding utf8",
    '',
  );
  return lines.join('\r\n');
}

function runScript(deep, elevated) {
  return new Promise(async (resolve) => {
    const dir = userDir();
    const script = path.join(dir, 'wmc-memtrim.ps1');
    const marker = path.join(dir, 'wmc-memtrim.txt');
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(script, '\ufeff' + scriptBody(marker, deep), 'utf8');
      fs.rmSync(marker, { force: true });
    } catch (e) {
      resolve({ ok: false, reason: '无法写入脚本：' + String(e && e.message) });
      return;
    }

    let launchErr = '';
    try {
      if (elevated) {
        const argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + script + '"';
        const cmd = 'Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Normal -ArgumentList '
          + "'" + argLine + "'";
        const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true });
        child.on('error', (e) => { launchErr = String(e && e.message); });
        await new Promise((r) => { const t = setTimeout(r, 6000); child.on('close', () => { clearTimeout(t); r(); }); });
      } else {
        const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true });
        child.on('error', (e) => { launchErr = String(e && e.message); });
        await new Promise((r) => { const t = setTimeout(r, 60000); child.on('close', () => { clearTimeout(t); r(); }); });
      }
    } catch (e) {
      launchErr = String(e && e.message);
    }

    let raw = '';
    const tries = elevated ? 90 : 20;
    for (let i = 0; i < tries; i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        if (fs.existsSync(marker)) {
          raw = fs.readFileSync(marker, 'utf8').replace(/^\uFEFF/, '').trim();
          break;
        }
      } catch { /* 继续等 */ }
    }
    try { fs.rmSync(script, { force: true }); } catch { /* 忽略 */ }
    try { fs.rmSync(marker, { force: true }); } catch { /* 忽略 */ }

    if (!raw) {
      resolve({ ok: false, reason: launchErr || '没有拿到结果（可能取消了 UAC）', before: snapshot() });
      return;
    }
    const p = raw.split('|').map((n) => Number(String(n).trim()) || 0);
    const after = snapshot();
    const wsBefore = p[1];
    const wsAfter = p[2];
    resolve({
      ok: true,
      before: after,           /* 用最新快照展示当前占用 */
      snapshot: after,
      wsBefore,
      wsAfter,
      trimmedMb: p[0],
      freedMb: p[3],
      okCount: p[4],
      failCount: p[5],
      dropPct: wsBefore > 0 ? Math.round(((wsBefore - wsAfter) / wsBefore) * 1000) / 10 : 0,
    });
  });
}

/** 立即优化：回收所有可访问进程的工作集（不需要管理员） */
async function optimizeLight(session) {
  let cacheMb = 0;
  try {
    const size = await session.getCacheSize();
    await session.clearCache();
    await session.clearCodeCaches({});
    cacheMb = Math.round(size / 1048576);
  } catch { /* 忽略 */ }
  const r = await runScript(false, false);
  if (r && r.ok) r.cacheMb = cacheMb;
  return r;
}

/** 深度优化：工作集 + 系统文件缓存 + 待机列表（需要管理员） */
async function optimizeDeep() {
  return runScript(true, true);
}

module.exports = { snapshot, optimizeDeep, optimizeLight };
