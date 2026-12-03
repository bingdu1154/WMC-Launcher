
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
