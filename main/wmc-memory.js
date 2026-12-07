/**
 * WMC · 内存优化（第 236 轮）
 * ===========================================================================
 * 上一版只回收 17 MB，两个错误：
 *   ① 口径错：用 os.freemem()（等价"可用含待机"），清待机列表对它几乎没影响。
 *      PCL2 显示的是任务管理器"使用中" = 物理总量 − 可用 − 待机。
 *   ② 手段软：只调 EmptyWorkingSet。应当再加 SetProcessWorkingSetSizeEx 压到最小，
 *      并且跑两轮（第一轮释放后进程会重新触碰部分页）。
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

function scriptBody(marker) {
  const markerPath = marker.split(String.fromCharCode(92)).join('/');
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class WmcMem2 {',
    '  [StructLayout(LayoutKind.Sequential)] public struct PERFINFO {',
    '    public IntPtr cb;',
    '    public IntPtr CommitTotal, CommitLimit, CommitPeak, PhysicalTotal, PhysicalAvailable;',
    '    public IntPtr SystemCache, KernelTotal, KernelPaged, KernelNonpaged, PageSize, HandleCount, ProcessCount, ThreadCount;',
    '  }',
    '  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);',
    '  [DllImport("psapi.dll")] public static extern bool GetPerformanceInfo(out PERFINFO info, int size);',
    '  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool i, int pid);',
    '  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);',
    '  [DllImport("kernel32.dll")] public static extern bool SetProcessWorkingSetSizeEx(IntPtr h, IntPtr min, IntPtr max, uint flags);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetSystemFileCacheSize(IntPtr min, IntPtr max, uint flags);',
    '  [DllImport("ntdll.dll")] public static extern int NtSetSystemInformation(int cls, IntPtr info, int len);',
    '}',
    '"@',
    '',
    'function Get-InUseMB {',
    '  $p = New-Object WmcMem2+PERFINFO',
    '  $size = [System.Runtime.InteropServices.Marshal]::SizeOf($p)',
    '  [void][WmcMem2]::GetPerformanceInfo([ref]$p, $size)',
    '  $page = [int64]$p.PageSize',
    '  $total = [int64]$p.PhysicalTotal * $page / 1MB',
    '  $avail = [int64]$p.PhysicalAvailable * $page / 1MB',
    '  $standby = 0',
    '  try {',
    '    $c = Get-Counter "\Memory\Standby Cache Normal Priority Bytes","\Memory\Standby Cache Reserve Bytes","\Memory\Standby Cache Core Bytes" -ErrorAction Stop',
    '    $standby = ($c.CounterSamples | Measure-Object -Property CookedValue -Sum).Sum / 1MB',
    '  } catch { }',
    '  $inuse = $total - $avail - $standby',
    '  return @{ Total=$total; Avail=$avail; Standby=$standby; InUse=$inuse }',
    '}',
    '',
    '$b = Get-InUseMB',
    '',
    'for ($round = 0; $round -lt 2; $round++) {',
    '  Get-Process | ForEach-Object {',
    '    try {',
    '      $h = [WmcMem2]::OpenProcess(0x0200 -bor 0x0400, $false, $_.Id)',
    '      if ($h -ne [IntPtr]::Zero) {',
    '        [void][WmcMem2]::EmptyWorkingSet($h)',
    '        [void][WmcMem2]::SetProcessWorkingSetSizeEx($h, [IntPtr](-1), [IntPtr](-1), 0)',
    '        [void][WmcMem2]::CloseHandle($h)',
    '      }',
    '    } catch { }',
    '  }',
    '  Start-Sleep -Milliseconds 400',
    '}',
    '',
    'try { [void][WmcMem2]::SetSystemFileCacheSize([IntPtr](-1), [IntPtr](-1), 0) } catch { }',
    '',
    'try {',
    '  $buf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal(4)',
    '  [System.Runtime.InteropServices.Marshal]::WriteInt32($buf, 4)',
    '  [void][WmcMem2]::NtSetSystemInformation(80, $buf, 4)',
    '  [System.Runtime.InteropServices.Marshal]::FreeHGlobal($buf)',
    '} catch { }',
    '',
    'Start-Sleep -Milliseconds 800',
    '$a = Get-InUseMB',
    '',
    '$freed = [int64]($b.InUse - $a.InUse)',
    '$beforePct = if ($b.Total -gt 0) { [math]::Round($b.InUse / $b.Total * 100, 1) } else { 0 }',
    '$afterPct  = if ($a.Total -gt 0) { [math]::Round($a.InUse / $a.Total * 100, 1) } else { 0 }',
    '$standbyFreed = [int64]($b.Standby - $a.Standby)',
    '$out = "$freed|$beforePct|$afterPct|$standbyFreed"',
    "Set-Content -Path '" + markerPath + "' -Value $out -Encoding utf8",
    '',
  ].join('\r\n');
}

function userDir() {
  try { return app.getPath('userData'); } catch { return process.cwd(); }
}

async function optimizeDeep() {
  const dir = userDir();
  const script = path.join(dir, 'wmc-memtrim.ps1');
  const marker = path.join(dir, 'wmc-memtrim.txt');
  const before = snapshot();

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(script, '\ufeff' + scriptBody(marker), 'utf8');
    fs.rmSync(marker, { force: true });
  } catch (e) {
    return { ok: false, reason: '无法写入脚本：' + String(e && e.message) };
  }

  const argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + script + '"';
  const cmd = 'Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Normal -ArgumentList '
    + "'" + argLine + "'";

  let launchErr = '';
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true });
    child.on('error', (e) => { launchErr = String(e && e.message); });
    await new Promise((r) => { const t = setTimeout(r, 6000); child.on('close', () => { clearTimeout(t); r(); }); });
  } catch (e) {
    launchErr = String(e && e.message);
  }

  let raw = '';
  for (let i = 0; i < 90; i += 1) {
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
    return { ok: false, reason: launchErr || '提权进程没有返回结果（可能取消了 UAC）', before };
  }

  const p = raw.split('|').map((n) => Number(String(n).trim()) || 0);
  const after = snapshot();
  return {
    ok: true,
    before,
    after,
    freedMb: p[0],
    beforePct: p[1],
    afterPct: p[2],
    dropPct: Math.round((p[1] - p[2]) * 10) / 10,
    standbyFreedMb: p[3],
  };
}

async function optimizeLight(session) {
  const before = snapshot();
  let cacheMb = 0;
  try {
    const size = await session.getCacheSize();
    await session.clearCache();
    await session.clearCodeCaches({});
    cacheMb = Math.round(size / 1048576);
  } catch { /* 忽略 */ }
  await new Promise((r) => setTimeout(r, 300));
  return { ok: true, before, after: snapshot(), cacheMb };
}

module.exports = { snapshot, optimizeDeep, optimizeLight };
