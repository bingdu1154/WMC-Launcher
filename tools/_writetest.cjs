'use strict';
/**
 * 决定性实验：用 wmc_core.exe 拉起一个只做文件写的 Java 程序，
 * 验证「原生 CreateProcessW 启动的 Java」到底能不能写 remappedJars。
 *
 * 如果这个实验能写成功 → 说明 wmc_core 权限没问题，Fabric 的报错另有原因。
 * 如果写失败 → 说明确实是 Java 层的问题（Files.isWritable 判定）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const target = path.join(ROOT, '.wmc-game', 'versions', '1.21.1-fabric-0.20.1',
  '.fabric', 'remappedJars', 'minecraft-1.21.1-0.20.1');
fs.mkdirSync(target, { recursive: true });

// 写一个最小 Java 程序
const javaSrc = `
import java.nio.file.*;
import java.io.*;

public class WriteTest {
    public static void main(String[] a) throws Exception {
        Path dir = Paths.get(a[0]);
        System.out.println("dir = " + dir);
        System.out.println("exists     = " + Files.exists(dir));
        System.out.println("isDirectory= " + Files.isDirectory(dir));
        System.out.println("isWritable = " + Files.isWritable(dir));
        System.out.println("isReadable = " + Files.isReadable(dir));

        Path tmp = dir.resolve("client-intermediary.jar.tmp");
        System.out.println("tmp exists = " + Files.exists(tmp));
        System.out.println("tmp writable = " + Files.isWritable(tmp));

        // ① 直接写
        try {
            Files.write(tmp, new byte[]{1,2,3});
            System.out.println("[OK] 直接写成功，size=" + Files.size(tmp));
        } catch (Exception e) {
            System.out.println("[FAIL] 直接写失败: " + e);
        }

        // ② 模拟 Fabric：newOutputStream with CREATE/TRUNCATE
        try (OutputStream os = Files.newOutputStream(tmp,
                StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE)) {
            os.write(new byte[]{4,5,6});
            System.out.println("[OK] newOutputStream 成功");
        } catch (Exception e) {
            System.out.println("[FAIL] newOutputStream 失败: " + e);
        }

        // ③ 模拟 ZipFileSystem（Fabric 用的就是这个）
        try {
            java.util.Map<String,Object> env = new java.util.HashMap<>();
            env.put("create", "true");
            java.net.URI uri = new java.net.URI("jar:" + tmp.toUri());
            try (FileSystem zfs = FileSystems.newFileSystem(uri, env)) {
                System.out.println("[OK] ZipFileSystem 创建成功");
            }
        } catch (Exception e) {
            System.out.println("[FAIL] ZipFileSystem 失败: " + e);
        }

        // ④ 清理
        try { Files.deleteIfExists(tmp); System.out.println("[OK] 删除成功"); }
        catch (Exception e) { System.out.println("[FAIL] 删除失败: " + e); }
    }
}
`;

const toolsDir = path.join(ROOT, 'tools', '_wtest');
fs.rmSync(toolsDir, { recursive: true, force: true });
fs.mkdirSync(toolsDir, { recursive: true });
fs.writeFileSync(path.join(toolsDir, 'WriteTest.java'), javaSrc, 'utf8');

const JAVA = 'D:\\java21\\bin\\java.exe';
console.log('=== 编译测试类 ===');
const javac = spawnSync(JAVA.replace('java.exe', 'javac.exe'),
  ['-d', toolsDir, path.join(toolsDir, 'WriteTest.java')], { encoding: 'utf8' });
console.log('javac 退出码:', javac.status, javac.stderr?.slice(0, 300) || '');

console.log('\n=== ① 用 node 直接 spawn java ===');
const direct = spawnSync(JAVA, ['-cp', toolsDir, 'WriteTest', target], { encoding: 'utf8' });
console.log(direct.stdout || direct.stderr);

console.log('=== ② 用 wmc_core.exe 拉起同一个 java ===');
const argsFile = path.join(toolsDir, 'test_args.txt');
fs.writeFileSync(argsFile, [JAVA, '-cp', toolsDir, 'WriteTest', target].join('\n') + '\n', 'utf8');
const core = spawnSync(path.join(ROOT, 'native', 'wmc_core.exe'),
  [toolsDir, argsFile], { encoding: 'utf8', cwd: toolsDir });
console.log('core 退出码:', core.status);
console.log('core stdout:', core.stdout || '(空)');
console.log('core stderr:', core.stderr || '(空)');

console.log('\n=== ③ wmc_core 拉起后，等 Java 输出 ===');
// wmc_core 不等 Java，所以要单独看：用一个输出文件
const outFile = path.join(toolsDir, 'java_out.txt');
const argsFile2 = path.join(toolsDir, 'test_args2.txt');
fs.writeFileSync(argsFile2, [JAVA, '-cp', toolsDir, 'WriteTest', target].join('\n') + '\n', 'utf8');
console.log('（Java 输出由 WriteTest 直接打到继承的控制台，上面 ② 的 stdout 应该是空的）');
console.log('   这是因为 wmc_core 用 CREATE_NO_WINDOW 且不转发子进程输出。');
