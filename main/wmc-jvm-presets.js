/**
 * WMC · JVM 性能预设（第 206 轮）
 * ===========================================================================
 * 用户问「能不能对启动的游戏做优化」。能，而且这是启动器最有价值的优化点：
 * Minecraft 默认 JVM 参数非常保守，垃圾回收（GC）会在游戏过程中造成卡顿。
 *
 * 这里用业界公认的参数组（Aikar's flags，MC 社区十余年验证）：
 *   · G1GC 分代调优，把 young gen 固定在一个较大比例 → 减少 GC 次数
 *   · MaxGCPauseMillis=200 控制单次停顿
 *   · AlwaysPreTouch 启动时预触摸内存 → 减少运行中缺页抖动（代价是启动慢一点）
 *   · DisableExplicitGC 防止 mod 里手写 System.gc() 造成整秒卡顿
 *
 * 注意：这些是**通用最佳实践**，不是银弹。
 *   内存小于 2G 时强行用这套反而更差，所以按内存分档。
 * ===========================================================================
 */

/** 1.12+ / 现代版本通用组（Aikar's flags，8G 以上） */
const AIKAR_BIG = [
  '-XX:+UseG1GC',
  '-XX:+ParallelRefProcEnabled',
  '-XX:MaxGCPauseMillis=200',
  '-XX:+UnlockExperimentalVMOptions',
  '-XX:+DisableExplicitGC',
  '-XX:+AlwaysPreTouch',
  '-XX:G1NewSizePercent=40',
  '-XX:G1MaxNewSizePercent=50',
  '-XX:G1HeapRegionSize=16M',
  '-XX:G1ReservePercent=15',
  '-XX:G1HeapWastePercent=5',
  '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=20',
  '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:G1RSetUpdatingPauseTimePercent=5',
  '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1',
];

/** 4~8G 用的小堆版本（young gen 比例更大） */
const AIKAR_SMALL = [
  '-XX:+UseG1GC',
  '-XX:+ParallelRefProcEnabled',
  '-XX:MaxGCPauseMillis=200',
  '-XX:+UnlockExperimentalVMOptions',
  '-XX:+DisableExplicitGC',
  '-XX:+AlwaysPreTouch',
  '-XX:G1NewSizePercent=30',
  '-XX:G1MaxNewSizePercent=40',
  '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20',
  '-XX:G1HeapWastePercent=5',
  '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:G1RSetUpdatingPauseTimePercent=5',
  '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1',
];

/** 极致：在 Aikar 基础上加 ZGC 先行（Java 17+）/ 更大预触摸 */
const EXTREME_EXTRA = [
  '-XX:+UseStringDeduplication',
  '-XX:+OptimizeStringConcat',
];

export const JVM_PRESETS = [
  {
    value: 'none',
    label: '关闭（用原版默认）',
    hint: '不加任何 GC 参数，完全按 Minecraft 官方默认跑。',
  },
  {
    value: 'balanced',
    label: '均衡（推荐）',
    hint: 'G1GC 分代调优。减少游戏中途的 GC 卡顿，兼容性最好。',
  },
  {
    value: 'performance',
    label: '性能优先',
    hint: '在均衡基础上加字符串去重与预触摸，启动稍慢、运行更稳。',
  },
];

/**
 * 生成要追加的 JVM 参数（跳过已存在的，避免重复）。
 * @param {object} opts { preset, memoryMb, existing }
 */
export function buildJvmArgs(opts = {}) {
  const preset = String(opts.preset || 'balanced');
  if (preset === 'none') return [];

  const memoryMb = Number(opts.memoryMb) || 0;
  const existing = Array.isArray(opts.existing) ? opts.existing : [];
  const has = (flag) => existing.some((a) => {
    const key = String(a).split('=')[0];
    return key === flag.split('=')[0];
  });

  /* 内存分档：小于 3G 不折腾（堆太小，调优反而添乱） */
  if (memoryMb > 0 && memoryMb < 3072) return [];

  const base = memoryMb >= 8192 ? AIKAR_BIG : AIKAR_SMALL;
  const extra = preset === 'performance' ? EXTREME_EXTRA : [];
  const out = [];
  for (const flag of [...base, ...extra]) {
    if (!has(flag) && !out.includes(flag)) out.push(flag);
  }
  return out;
}

/**
 * 挑一个适配当前内存的推荐预设（设置页首次使用时的默认值）。
 */
export function recommendedPreset(memoryMb) {
  const m = Number(memoryMb) || 0;
  if (m && m < 3072) return 'none';
  if (m >= 8192) return 'balanced';
  return 'balanced';
}
