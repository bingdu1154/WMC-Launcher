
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
