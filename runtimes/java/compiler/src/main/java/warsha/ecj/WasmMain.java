package warsha.ecj;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.Map;

import org.teavm.jso.JSExport;
import org.teavm.jso.typedarrays.Int8Array;

/** What the compiler side of jvm.worker.js calls. One compile at a time; its results are read afterwards. */
public final class WasmMain {
    private static final WarshaEcj ECJ = new WarshaEcj();
    private static WarshaEcj.Result result;

    private WasmMain() {
    }

    public static void main(String[] args) {
        // The module is a library.
    }

    @JSExport
    public static void addPlatform(Int8Array pack) throws Exception {
        ECJ.addPlatform(pack.copyToJavaArray());
    }

    @JSExport
    public static void addJar(String name, Int8Array jar) throws Exception {
        ECJ.addJar(name, jar.copyToJavaArray());
    }

    /** False when it needs the platform pack not added yet, and has to be asked again once it is. */
    @JSExport
    public static boolean compile(String[] paths, String[] sources, String[] classpath) {
        result = ECJ.compile("", paths, sources, classpath);
        return !result.incomplete;
    }

    @JSExport
    public static boolean succeeded() {
        return result.ok;
    }

    @JSExport
    public static String diagnostics() {
        return result.diagnostics;
    }

    /**
     * The class to launch for an entry file: named after the file, in the package
     * the file declares, which need not be the directory it is in.
     */
    @JSExport
    public static String mainClass(String entry) {
        String type = entry.substring(entry.lastIndexOf('/') + 1, entry.length() - ".java".length());
        for (Map.Entry<String, String> made : result.sources.entrySet()) {
            if (!made.getValue().equals(entry)) continue;
            String name = made.getKey();
            return name.substring(0, name.lastIndexOf('/') + 1).replace('/', '.') + type;
        }
        return type; // a file without a class: the launcher says there is none
    }

    /**
     * Every class, for bootstrap/Program.java: int count, then for each its binary
     * name (UTF), its source file's name (UTF), and its length (int) and bytes.
     */
    @JSExport
    public static Int8Array program() throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(1 << 16);
        DataOutputStream out = new DataOutputStream(bytes);
        out.writeInt(result.classes.size());
        for (Map.Entry<String, byte[]> made : result.classes.entrySet()) {
            String name = made.getKey();
            String source = result.sources.get(name);
            out.writeUTF(name.substring(0, name.length() - ".class".length()).replace('/', '.'));
            out.writeUTF(source.substring(source.lastIndexOf('/') + 1));
            out.writeInt(made.getValue().length);
            out.write(made.getValue());
        }
        out.flush();
        return Int8Array.copyFromJavaArray(bytes.toByteArray());
    }
}
