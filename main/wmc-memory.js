/**
 * WMC · 内存优化（第 235 轮）
 * ===========================================================================
 * 目标：把「已用内存」降下至少 40%（用户要求）。
 *
 * 只做 EmptyWorkingSet 是不够的 —— 它只是把进程页换到页面文件，
 * 系统可用内存回升有限。真正的大头是 **待机列表（standby list）**：
 * Windows 会把空闲内存拿去做文件缓存，这部分算在"已用"里。
 *
 * 所以这里的脚本做三件事：
 *   ① EmptyWorkingSet   回收所有进程的工作集
 *   ② SetSystemFileCacheSize(-1,-1,0)   清系统文件缓存
 *   ③ NtSetSystemInformation(80, {4})   清空待机列表（PurgeStandbyList）
 *
 * ②③ 需要管理员权限。提权方式：Start-Process -Verb RunAs 启动脚本，
 * 结果写入标记文件，主进程轮询读取（不依赖子进程退出）。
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
    "Add-Type -TypeDefinition @\"",
    'using System;',
    'using System.Runtime.InteropServices;',
    'public class WmcMem {',
    '  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);',
    '  [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(int a, bool i, int pid);',
    '  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);',
    '  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool SetSystemFileCacheSize(IntPtr min, IntPtr max, uint flags);',
    '  [DllImport("ntdll.dll")] public static extern int NtSetSystemInformation(int cls, IntPtr info, int len);',
    '}',
    '"@',
    '',
    'function Get-FreeMB { (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024 }',
    '',
    '$freeBefore = [int64](Get-FreeMB)',
    '$trimmed = 0',
    '',
    '# ① 回收所有进程工作集',
    'Get-Process | ForEach-Object {',
    '  try {',
    '    $b = $_.WorkingSet64',
    '    $h = [WmcMem]::OpenProcess(0x0200 -bor 0x0400, $false, $_.Id)',
    '    if ($h -ne [IntPtr]::Zero) {',
    '      [void][WmcMem]::EmptyWorkingSet($h)',
    '      [void][WmcMem]::CloseHandle($h)',
    '      $_.Refresh()',
    '      if ($_.WorkingSet64 -lt $b) { $trimmed += ($b - $_.WorkingSet64) }',
    '    }',
    '  } catch { }',
    '}',
    '',
    '# ② 清系统文件缓存',
    'try { [void][WmcMem]::SetSystemFileCacheSize([IntPtr](-1), [IntPtr](-1), 0) } catch { }',
    '',
    '# ③ 清空待机列表（关键：这一步才能真正把"已用"降下来）',
    'try {',
    '  $size = 4',
    '  $buf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($size)',
    '  [System.Runtime.InteropServices.Marshal]::WriteInt32($buf, 4)',
    '  [void][WmcMem]::NtSetSystemInformation(80, $buf, $size)',
    '  [System.Runtime.InteropServices.Marshal]::FreeHGlobal($buf)',
    '} catch { }',
    '',
    'Start-Sleep -Milliseconds 600',
    '$freeAfter = [int64](Get-FreeMB)',
    '$freed = $freeAfter - $freeBefore',
    '$trimmedMB = [int64]($trimmed / 1MB)',
    "$out = \"$freed|$trimmedMB|$freeBefore|$freeAfter\"",
    "Set-Content -Path '" + markerPath + "' -Value $out -Encoding utf8",
    '',
  ].join('\r\n');
}

function userDir() {
  try { return app.getPath('userData'); } catch { return process.cwd(); }
}

/**
 * 深度优化（需要管理员）。返回 { ok, before, after, freedMb, trimmedMb, denied }
 */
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

  /* 提权执行：整条命令只经过一次 -Command 解析，参数用单引号包住脚本路径 */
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

  /* 轮询结果（最多 60 秒） */
  let raw = '';
  for (let i = 0; i < 60; i += 1) {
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
    return {
      ok: false,
      reason: launchErr || '提权进程没有返回结果（可能取消了 UAC，或被安全软件拦截）',
      before,
    };
  }

  const parts = raw.split('|').map((n) => Number(String(n).trim()) || 0);
  const freedMb = parts[0];
  const trimmedMb = parts[1];
  const after = snapshot();
  return {
    ok: true,
    before,
    after,
    freedMb,
    trimmedMb,
    dropPct: Math.round((before.usedPct - after.usedPct) * 10) / 10,
  };
}

/** 普通优化（不需要权限）：只清缓存 + 回收自己的进程 */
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
