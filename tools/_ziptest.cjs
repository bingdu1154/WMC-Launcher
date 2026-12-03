'use strict';
/**
 * 决定性实验：复现 Fabric 的 OutputConsumerPath 行为。
 * 用一个真实的 22 字节空 zip 文件，看 Java 能否打开它并写入。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const dir = path.join(ROOT, '.wmc-game', 'versions', '1.21.1-fabric-0.20.1',
  '.fabric', 'remappedJars', 'minecraft-1.21.1-0.20.1');
fs.mkdirSync(dir, { recursive: true });

// 用 Node 造出和 Fabric 完全一样的 22 字节空 zip
const emptyZip = Buffer.from([
  0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
const tmpFile = path.join(dir, 'client-intermediary.jar.tmp');
fs.writeFileSync(tmpFile, emptyZip);
console.log('已写入 22 字节空 zip:', tmpFile, fs.statSync(tmpFile).size, '字节');

const javaSrc = `
import java.nio.file.*;
import java.io.*;
import java.util.*;

public class ZipTest {
    public static void main(String[] a) throws Exception {
        Path p = Paths.get(a[0]);
        System.out.println("path       = " + p);
        System.out.println("exists     = " + Files.exists(p));
        System.out.println("isDirectory= " + Files.isDirectory(p));
        System.out.println("isWritable = " + Files.isWritable(p));
        System.out.println("size       = " + Files.size(p));

        // 复现 tinyremapper OutputConsumerPath 构造器第 102 行的判定
        // 它用的是 ZipFileSystem
        try {
            Map<String,Object> env = new HashMap<>();
            env.put("create", "false");
            java.net.URI uri = new java.net.URI("jar:" + p.toUri());
            System.out.println("URI        = " + uri);
            try (FileSystem zfs = FileSystems.newFileSystem(uri, env)) {
                System.out.println("[OK] ZipFileSystem 以 create=false 打开成功");
                Path root = zfs.getPath("/");
                System.out.println("  根目录可写: " + Files.isWritable(root));
            }
        } catch (Exception e) {
            System.out.println("[FAIL] newFileSystem(create=false): " + e);
        }

        // 换一种：create=true（会尝试重建）
        try {
            Map<String,Object> env = new HashMap<>();
            env.put("create", "true");
            java.net.URI uri = new java.net.URI("jar:" + p.toUri());
            try (FileSystem zfs = FileSystems.newFileSystem(uri, env)) {
                System.out.println("[OK] ZipFileSystem 以 create=true 打开成功");
            }
        } catch (Exception e) {
            System.out.println("[FAIL] newFileSystem(create=true): " + e);
        }

        // 直接 Files.isWritable 的底层：用 File 检查
        File f = p.toFile();
        System.out.println("File.canWrite() = " + f.canWrite());
    }
}
`;

const toolsDir = path.join(ROOT, 'tools', '_zt');
fs.rmSync(toolsDir, { recursive: true, force: true });
fs.mkdirSync(toolsDir, { recursive: true });
fs.writeFileSync(path.join(toolsDir, 'ZipTest.java'), javaSrc, 'utf8');

const JAVA = 'D:\\java21\\bin\\java.exe';
const javac = spawnSync(JAVA.replace('java.exe', 'javac.exe'),
  ['-d', toolsDir, path.join(toolsDir, 'ZipTest.java')], { encoding: 'utf8' });
console.log('\njavac:', javac.status, javac.stderr?.slice(0, 200) || '');

console.log('\n=== 用 node 直接 spawn java 测试 ===');
const r = spawnSync(JAVA, ['-cp', toolsDir, 'ZipTest', tmpFile], { encoding: 'utf8' });
console.log(r.stdout || '');
if (r.stderr) console.log('stderr:', r.stderr.slice(0, 400));

console.log('\n=== 文件现状 ===');
try { console.log('  size =', fs.statSync(tmpFile).size); } catch { console.log('  已不存在'); }
