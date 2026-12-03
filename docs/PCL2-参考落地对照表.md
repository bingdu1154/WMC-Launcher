# WMC 启动器 · PCL2 参考-落地对照表（施工单 / 架构文档）

> 参考对象：本机 `E:\xian-mu\projects\PCL-main`（PCL2 源码，VB.NET + 少量 C#，**仅参考设计思想，未复制任何代码**）
> 落地对象：WMC 启动器（Electron + 原生 JS，`E:\xian-mu\projects\wmc-ui`）
> 本表既是本轮加固的施工单，也是后续维护的对照文档。**每条都标注了"PCL2 真实做法"与"WMC 落地位置"，凡是我没能从 PCL2 源码里找到依据的，一律写明「WMC 增强」，不冒充对标。**

---

## 一、下载引擎

| # | PCL2 的真实做法（位置） | WMC 落地 | 状态 |
| --- | --- | --- | --- |
| D1 | 每个请求自带备份源：`NetRequestByClientRetry(Url, Method, BackupUrl, …)`（`Modules/Base/ModNet.vb` L44） | `wmc-http.js` 的 `candidateUrls()` + `downloadResilient()`：官方 ⇄ 镜像自动换源，逐个尝试并记录每次结果 | ✅ |
| D2 | 全局线程上限来自设置：`NetTaskThreadLimit = Settings("ToolDownloadThread") + 1`（`ModNet.vb` L311） | `wmc-http.js` 的并发池（`runPool` 默认 10）+ **同域并发上限**（默认 4，BMCLAPI 类 3，Mojang 类最多 6）；`config.hostConcurrency` 可调 | ✅（并比 PCL2 更细：按域名分组） |
| D3 | **按「源」累计失败次数做熔断**：`Th.Source.FailCount >= NetTaskThreadLimit.Clamp(5,30)`、`> limit+2` 判定源不可用（`ModNet.vb` L1084） | `wmc-http.js` 的源级熔断：`noteFailure()` 连续 5 次失败 → 该 host 冷却 60s，期间优先另一源；`sourceStats()` 可在界面/日志查看 | ✅ |
| D4 | 分级重试：`RetryCount` 分支不同处理（`ModNet.vb` L48-90） | 指数退避 + 抖动：`delay = min(400·2^(n-1), 8000) + rand(0,300)`，最多 4 次；仅对 408/429/5xx/超时/网络错重试，**404 换源但不原地空转** | ✅ |
| D5 | 分片下载后合并文件（`ModNet.vb` L1172-1231） | 未做（WMC 走整文件 + `.tmp` → 校验 → `renameSync`）；留作后续优化项 | ⏳ 记录在案 |
| D6 | **`FileChecker{ MinSize, ActualSize, Hash }`，且注释明确：BMCLAPI 老数据是 MD5、新数据是 SHA1，官方源总是 MD5**（`Modules/Minecraft/ModDownload.vb` L23、L595） | `wmc-http.js` 的 `verifyFile()` / `hashOfFile()`：**同时支持 SHA1 与 MD5** + 最小体积 + 精确体积；`downloadLibraries/assets` 都传双哈希 | ✅ |
| D7 | 镜像前缀多候选（`ModDownload.vb` L1254-1283）：`/assets`、`/maven`、`/libraries` 三选 | `wmc-http.js` 的 `REWRITES` 表（**每条都实测过状态码**）：<br>`resources.download.minecraft.net` → `/assets/…`（200）<br>`libraries.minecraft.net` → `/maven/…` **与** `/libraries/…`（都 302）<br>`piston-meta/piston-data/launchermeta/launcher` → 裸路径（manifest/version json/v1-packages/v1-objects 都 200） | ✅ |
| D8 | **加载器 maven 也镜像化**：`maven.fabricmc.net` / `maven.minecraftforge.net` / `maven.neoforged.net/releases` → `bmclapi2/maven`（`ModMinecraft.vb` L1871） | `REWRITES` 里三条同样的规则；Fabric/Quilt 的 profile 依赖因此全部走镜像 | ✅ |
| D9 | 元数据走 BMCLAPI 专用路径：`/fabric-meta/v2/…`、`/forge/minecraft/<mc>`、`/neoforge/meta/api/maven/details/…`、`/optifine/versionList` | `wmc-download-service.js` 的 `LOADER_META`：Fabric **优先 `/fabric-meta/…`**（实测 200），失败回退官方 `meta.fabricmc.net`；NeoForge 列表保留 `neoforge/list` | ✅ |
| D10 | 模拟浏览器的 UserAgent 与 Referer 开关（`ModNet.vb` L693）；UA 拼接见 `ModSecret.vb` L27-33：<br>`PCL2/{版本}.{类型} Mozilla/5.0 AppleWebKit/537.36 Chrome/63.0.3239.132 Safari/537.36` | `wmc-http.js` 的 UA 档位（**用户拍板 ③**）：<br>`pcl2`（默认，形态与 PCL2 一致）<br>`browser`（标准 Chrome UA + 模拟 Referer）<br>两者都可通过 `config.userAgentMode` 切换；`headersFor()` 统一补齐 `Accept` / `Accept-Language` / `Referer` | ✅ |

### 启动参数与离线解锁（本轮新增）

| # | 参考 / 依据 | WMC 落地 | 状态 |
| --- | --- | --- | --- |
| S1 | Mojang 官方 `arguments` 规则语义：规则**默认不允许**，命中 `action=allow` 才允许；`features` 只有真正启用才匹配 | `wmc-instance-service.js` 的 `ruleAllows/osMatches/featuresMatch`：正确实现 os.name/version/arch + features 判定。<br>**修复前的 bug**：旧实现忽略 features，把 `is_quick_play_singleplayer` 规则当通过，于是把 `--quickPlaySingleplayer ${quickPlaySingleplayer}` 传给游戏 → 报「无法快速进入游戏，无法找到具有指定标识符的世界」 | ✅ 已修复并单测 |
| S2 | 参数清洁（用户要求 + 防呆） | `pushChecked()`：显式丢弃所有 `--quickPlay*`、`--demo`，以及任何仍含 `${...}` 未解析占位符的参数 | ✅ |
| S3 | 主流启动器（PCL2 等）离线解锁：挂载 **authlib-injector** | `main/wmc-authlib.js`：官方 artifact 元数据（含 sha256）→ 下载到 `<启动器>/cache/authlib/`；GitHub Releases 兜底；`-javaagent:<绝对路径>=<认证服务器>` 注入 | ✅ 真机已验证（1.2.8 / 341 KB / sha256 `9c7f4343…` 一致） |
| S4 | 离线身份：与离线服务器一致的 v3 UUID | `offlineUuid()`：MD5(`OfflinePlayer:<name>`) + version/variant 位；`randomToken()` 生成 64-hex **非空** Token；`userType=msa` | ✅ 真机已验证（uuid 稳定、token 长度 64） |
| S5 | — | 旧实现传 `--accessToken 0` + 全零 UUID + `userType legacy`，会被客户端判定为无效认证 → **降级成 Demo**（无多人游戏）。现已全部修正 | ✅ 已修复 |

### 运行期参数（离线解锁相关）

| 配置 | 默认 | 含义 |
| --- | --- | --- |
| `authlibEnabled` | `true` | 是否给离线账号注入 authlib-injector |
| `authServer` | `http://localhost` | 注入点指向的认证服务器（不连皮肤站时指向本机即可骗过客户端） |

## 一·五、绝对版本隔离（本轮重构）

规则：**开启隔离的实例，其「游戏目录」就是实例目录本身**，该版本产生的一切文件都在里面；公共 `.minecraft` 零污染。

| 要求 | 落地 | 位置 |
| --- | --- | --- |
| 目录独立 | `--gameDir`（以及 `game_directory` 变量）指向 `versions/<名字>` | `wmc-instance-service.js` `instanceGameDir` |
| 全部运行文件在实例内 | `--gameDir` 决定 MC 的 saves / config / options.txt / servers.dat / logs / crash-reports / screenshots / mods / resourcepacks / shaderpacks 位置；Fabric/Forge 缓存也收进 `实例/.wmc-cache` | 同上 + `prepareFabricRuntimeDir({ cacheDir: 实例/.wmc-cache })` |
| 零污染 | 仅 **assets / libraries** 仍共享（避免每个实例重复下载几百 MB），其余一律实例内 | `--assetsDir` / classpath 仍指向公共目录 |
| 安装期预建 | 创建 `mods / resourcepacks / shaderpacks / saves / config / logs / crash-reports / screenshots` + 写 `wmc-isolation.json` 标记 | `wmc-install-service.js` |
| 命名优先自定义 | 实例目录名来自实例管理里的名字（重命名即改目录），标记里的 name/gameDir 同步更新 | `renameInstance()` |
| 联动卸载 | 隔离实例 = 整目录暴力删除（含存档/模组）；**非隔离 = 只删核心文件，保留 mods/saves/config** | `removeInstance()` → `mode: isolated-wipe / core-only` |
| 可切换 | `config.versionIsolation` 控制；有 `wmc-isolation.json` 的实例以标记为准（删掉标记即恢复公共目录） | `register-ipc.js` + `launchInstance` |

真机验证：`npm run test:isolation`（21 项，含 `--gameDir` 指向、非隔离对照、改名搬迁、卸载模式）。

## 二、文件与权限（防呆 / 防崩溃）

| # | PCL2 的真实做法 | WMC 落地 | 状态 |
| --- | --- | --- | --- |
| F1 | 下载后校验与"成功保留、失败重下"（`FileChecker` + 每次启动前的文件检查 `ShouldIgnoreFileCheck`） | `wmc-http.js`：先写 `<目标>.tmp` → 校验（大小 + SHA1/MD5）→ `renameSync`；任何失败都 `rmSync(.tmp)`；已存在且校验通过则跳过 | ✅ |
| F2 | 启动前清理与前置检查（PCL2 的 `ModCrash` 与各安装器的前置校验） | 启动器启动时 `cleanAbandonedDownloads()` 清 `.tmp/.part` 与 `versions/*-1` 残缺目录，并通过 `wmc:maintenance:cleaned` 事件弹 Toast 告知用户 | ✅ |
| F3 | **PCL2 源码里没有 `remapClasspathFile` / `remappedJars` 的处理**（我全树搜过，只在"导出实例忽略目录"里见过 `.fabric`）—— 它对 Fabric remap 的态度是「前置校验 + 清理 + 可操作报错」 | **WMC 增强（依据 Fabric Loader 官方 JVM 参数，不是照抄 PCL2）**：<br>① 把 `<gameDir>/.fabric` 做成 **junction** 指向 `<启动器缓存>/fabric-remap/<实例>/`（免管理员、对 Fabric 透明）<br>② 无论 junction 成否，都传 `-Djava.io.tmpdir=<缓存>/tmp` 与 `-Dfabric.remapClasspathFile=<缓存>/remapClasspath.txt`<br>③ 该子进程的 `TEMP/TMP/TMPDIR` 一并指向缓存（仅影响该进程）<br>④ 启动后 30s 清理缓存里的 `.tmp`；全程 try/catch，失败只降级不崩 | ✅（诚实标注：这是 WMC 的增强手段） |
| F4 | 权限/环境前置断言（`Application.xaml.vb` 的 `OldEnvironmentAssert()`） | `prepareFabricRuntimeDir()` 内的**写探测**（真实写一个探针文件再删）；junction 失败自动降级为 tmpdir 模式；缓存不可写则保留原状并把原因带回界面 | ✅ |

## 三、Java 环境

| # | PCL2 的真实做法（位置） | WMC 落地 | 状态 |
| --- | --- | --- | --- |
| J1 | 常见目录清单（`PCLCS/Java.cs` L148-157）：`ProgramFilesX86\Minecraft Launcher\runtime`、`ProgramFiles\Java`、`Eclipse Adoptium`、`Amazon Corretto`、`Zulu`、`Microsoft\jdk-*`、`JDK_HOME`/`JAVA_HOME`（`;` 拆分） | `wmc-java-service.js` 的 `javaFromCommonDirs()` **完整收录同一清单**，并额外加：`%LOCALAPPDATA%\Programs`、`.jdks`、scoop、JetBrains JBR、macOS/Linux 目录 | ✅ |
| J2 | PCL2 的 Java 搜索**没有遍历注册表**（它只用自己的 `RegistryUtils` 存设置） | **WMC 增强**：`javaFromRegistry()` 扫 `JavaSoft\Java Development Kit|Java Runtime Environment`（含 `WOW6432Node`、HKCU）+ `Uninstall\*` 里 DisplayName 命中 JDK/JRE/OpenJDK 的 `InstallLocation` | ✅（标注为增强） |
| J3 | PCL2 取"可用 Java"（未见明确的打分排序） | `scoreOf()`：自带 runtime +100 / 配置 +30 / 与需求大版本一致 +50 / 高于需求 +20 / **低于需求 −100**（避免用错版本起不来）；`match` 字段回传 exact/newer/older 供界面展示 | ✅ |
| J4 | 缺 Java 时的引导（PCL2 的下载页会引导安装） | `wmc-java-service.js` 的 `downloadJava()`：**按版本需求**（`javaVersion.majorVersion`）从 Adoptium 官方 API 下载，解压到 `<启动器>/runtime/jdk-<major>`；绝不写 Program Files、不改系统环境变量；界面弹「自动下载 / 手动选择 / 取消」 | ✅（用户拍板：按版本需求） |
| J5 | — | 启动/安装前用 `resolveJava({ needMajor })` 选 Java；找不到返回 `NEED_JAVA`，Forge/NeoForge 安装器**前置拦截**（不会假死） | ✅ |

## 四、其它已被对照确认的既有实现

| 能力 | WMC 位置 | 说明 |
| --- | --- | --- |
| 版本清单 / 分类 / 愚人节识别 | `main/wmc-version-service.js` | 官方 + BMCLAPI 双源，302 跟随，缓存与降级 |
| 整合包识别与解压 | `main/wmc-modpack-service.js` + `main/wmc-zip.js` | 6 种包签名、zip-slip 防护、零依赖 ZIP 读取器 |
| 版本隔离与安装计划 | `main/wmc-install-service.js` | 先写 `<隔离名>.json`（本轮修复的关键 bug），再补齐依赖/资源/加载器 |
| 实例管理（启动/重命名/卸载/目录） | `main/wmc-instance-service.js` + `scripts/wmc-instances.js` | 真实磁盘操作 + 二次确认 + 当前版本联动 |

---

## 五、本轮新增文件与关键配置

| 文件 | 作用 |
| --- | --- |
| `main/wmc-http.js`（新） | HTTP 内核：UA 档位、源级熔断、指数退避+抖动、同域限流、双哈希校验、镜像表、`.tmp`→校验→`renameSync` |
| `main/wmc-download-service.js`（改） | 依赖库 / 资源 / 加载器全部走内核；加载器 maven 镜像化；Fabric 元数据 BMCLAPI 优先 |
| `main/wmc-install-service.js`（改） | 下载与哈希委托内核；**始终写 `<隔离名>.json`** |
| `main/wmc-java-service.js`（改） | 搜索矩阵（runtime/配置/环境变量/PATH/注册表/常见目录）+ 打分 + 按需求下载 |
| `main/wmc-instance-service.js`（改） | Fabric remap junction/tmpdir 重定向 + 启动后清理 + `findJava` 走打分搜索 |
| `docs/PCL2-参考落地对照表.md`（本文件） | 施工单与架构文档 |

**可配置项（写进 `wmc.json`，改动即时生效）**

| 配置 | 默认 | 含义 |
| --- | --- | --- |
| `userAgentMode` | `pcl2` | `pcl2` / `browser` 两种 UA 档位 |
| `hostConcurrency` | `4` | 同一域名的并发上限（BMCLAPI 固定 3） |
| `downloadThreads` | `8` | 整体下载任务并发 |
| `downloadSource` | `auto` | 是否优先镜像（`bmclapi` 时自动镜像优先） |
| `javaPath` | 空 | 手动指定的 Java；空则走搜索矩阵 |

**自检与诊断命令**

| 命令 | 作用 |
| --- | --- |
| `npm run selftest` | 离线静态自检（含本表对应的结构性断言） |
| `npm run selftest:hardening` | 15 项下载健壮性实测（UA / 回退 / .tmp / 清理 / NEED_JAVA） |
| `npm run diag:urls` | 打印某版本每个 URL 在官方与镜像的真实状态码 |
| `npm run diag:ua` | 带 UA / 不带 UA 的对比实验 |
| `npm run install:real 1.21.7` | 全量真实安装（含全部资源对象） |