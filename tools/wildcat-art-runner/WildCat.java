package xyz.daniillnull;

public class WildCat {
    // native entry registered by libwildcat (Java_xyz_daniillnull_WildCat_meow)
    private static native String meow(String a, String b, String c, String d);

    // bridge called by native wildcat_release_blocking -> delivers the result
    public static void releaseBlocking(String s) {
        System.err.println("RELEASE_BLOCKING<<<" + s + ">>>");
    }

    // bridge called by native wildcat_js_request -> the script's request()
    public static String request(String s) {
        System.err.println("REQUEST<<<" + s + ">>>");
        return "{}";
    }

    public static void main(String[] args) throws Exception {
        String dataPath = args.length > 0 ? args[0] : "/data/data/com.termux/files/home/wc-run/wcdata";
        String pkg = "daniillnull.nulls.brawlstars";
        String ver = "70.877";
        String build = "release";

        // preload deps then libwildcat (LD_LIBRARY_PATH covers transitive deps)
        String libs = System.getProperty("wc.libs", "/data/data/com.termux/files/home/wc-run/libs");
        for (String lib : new String[]{"libc++_shared.so", "libg.so", "libwildcat.so"}) {
            try { System.load(libs + "/" + lib); System.err.println("loaded " + lib); }
            catch (Throwable t) { System.err.println("load " + lib + " FAILED: " + t); }
        }
        System.err.println("=== calling meow(" + dataPath + "," + pkg + "," + ver + "," + build + ") ===");
        try {
            String r = meow(dataPath, pkg, ver, build);
            System.err.println("MEOW_RESULT<<<" + r + ">>>");
        } catch (Throwable t) {
            System.err.println("MEOW_THREW: " + t);
            t.printStackTrace();
        }
        Thread.sleep(2000);
        try { diffLibgText(libs + "/libg.so"); } catch (Throwable t){ System.err.println("diff err "+t); t.printStackTrace(); }
        Thread.sleep(45000);
        System.err.println("=== done ===");
    }

    static long libgBase() throws Exception {
        java.io.BufferedReader r = new java.io.BufferedReader(new java.io.FileReader("/proc/self/maps"));
        String line; long base = -1;
        while ((line = r.readLine()) != null) {
            if (line.contains("libg.so")) {
                long a = Long.parseLong(line.substring(0, line.indexOf('-')), 16);
                if (base < 0 || a < base) base = a;
            }
        }
        r.close();
        return base;
    }

    // Diff libg.so executable segment in memory vs on disk -> any difference is a hook.
    static void diffLibgText(String libgPath) throws Exception {
        java.io.BufferedReader r = new java.io.BufferedReader(new java.io.FileReader("/proc/self/maps"));
        String line; int patched = 0, segs = 0;
        java.io.RandomAccessFile mem = new java.io.RandomAccessFile("/proc/self/mem", "r");
        java.io.RandomAccessFile file = new java.io.RandomAccessFile(libgPath, "r");
        while ((line = r.readLine()) != null) {
            if (!line.contains("libg.so") || !line.contains("r-xp")) continue;
            segs++;
            int dash = line.indexOf('-'), sp = line.indexOf(' ');
            long start = Long.parseLong(line.substring(0, dash), 16);
            long end = Long.parseLong(line.substring(dash+1, sp), 16);
            String[] parts = line.split("\\s+");
            long fileOff = Long.parseLong(parts[2], 16);
            long len = Math.min(end - start, file.length() - fileOff);
            if (len <= 0) continue;
            int chunk = 65536; byte[] mb = new byte[chunk], fb = new byte[chunk];
            for (long off = 0; off < len; off += chunk) {
                int n = (int)Math.min(chunk, len - off);
                mem.seek(start + off); mem.readFully(mb, 0, n);
                file.seek(fileOff + off); file.readFully(fb, 0, n);
                for (int i = 0; i < n; i += 4) {
                    if (mb[i]!=fb[i]||mb[i+1]!=fb[i+1]||mb[i+2]!=fb[i+2]||mb[i+3]!=fb[i+3]) {
                        long rva = fileOff + off + i;
                        if (patched < 25) System.err.println("PATCH @libg rva=0x"+Long.toHexString(rva)
                           +" mem="+w(mb,i)+" file="+w(fb,i));
                        patched++;
                        // skip ahead past this patched function's prologue
                    }
                }
            }
        }
        mem.close(); file.close(); r.close();
        System.err.println("DIFF_RESULT segs="+segs+" patchedWords="+patched+(patched>0?" <-- WILDCAT HOOKED LIBG":" (no hooks)"));
    }
    static String w(byte[] b,int i){ return String.format("%02x%02x%02x%02x",b[i]&0xff,b[i+1]&0xff,b[i+2]&0xff,b[i+3]&0xff); }

    static void checkHook(String name, long rva) throws Exception {
        long base = libgBase();
        if (base < 0) { System.err.println("HOOKCHK "+name+": libg not mapped"); return; }
        long addr = base + rva;
        java.io.RandomAccessFile mem = new java.io.RandomAccessFile("/proc/self/mem", "r");
        mem.seek(addr);
        byte[] b = new byte[16]; mem.readFully(b); mem.close();
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x & 0xff));
        // arm64 branch/trampoline detection: first instr opcode top byte
        int instr = (b[0]&0xff) | ((b[1]&0xff)<<8) | ((b[2]&0xff)<<16) | ((b[3]&0xff)<<24);
        boolean branch = ((instr & 0xfc000000) == 0x14000000) || ((instr & 0x9f000000)==0x90000000 && (b[3]&0xff)!=0);
        System.err.println("HOOKCHK "+name+" base=0x"+Long.toHexString(base)+" addr=0x"+Long.toHexString(addr)+" bytes="+sb+(branch?" <-- LIKELY HOOKED(branch)":""));
    }
}
