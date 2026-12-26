package warsha.tools;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.lang.module.ModuleDescriptor;
import java.net.URI;
import java.nio.file.FileSystem;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Stream;
import java.util.zip.GZIPOutputStream;

import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.FieldVisitor;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;

/**
 * Packs the Java platform's class DECLARATIONS (no code) out of the running
 * JDK, which must be a 17: what ECJ needs to compile against it.
 *
 * Usage: PackPlatform output-dir modules-file
 *
 * modules-file lists the modules CheerpJ's own Java 17 image has (one a line):
 * a program must not compile against a module that is not there to run it.
 *
 * Writes base.bin.gz (what nearly every program uses) and more.bin.gz (every
 * other module's classes, java.desktop above all). Both name every module and
 * package, so the worker can tell when base alone cannot answer.
 *
 * Kept: every named class of an exported package with all its members, private
 * ones too, because "the field String.value is not visible" needs them; and any
 * class those extend. Dropped: code, synthetic members, anonymous and local
 * classes, runtime-invisible extras.
 *
 * Format, all big-endian: int magic, int offset of the class bytes, int modules,
 * then per module: UTF name, int module-info length, int packages, then per
 * package: UTF name, int classes, then per class: UTF simple name, int length.
 * The class bytes follow in the same order, a module's module-info first.
 */
public final class PackPlatform {
    /** Modules whose classes go into base.bin.gz. */
    private static final Set<String> BASE = Set.of("java.base", "java.logging");

    public static void main(String[] args) throws Exception {
        if (Runtime.version().feature() != 17) throw new IllegalStateException("run this on a JDK 17");
        Path out = Path.of(args[0]);
        Set<String> wanted = new TreeSet<>(Files.readAllLines(Path.of(args[1])));
        wanted.remove("");

        FileSystem jrt = FileSystems.getFileSystem(URI.create("jrt:/"));
        Map<String, Map<String, byte[]>> modules = new TreeMap<>();
        Map<String, byte[]> infos = new TreeMap<>();
        Map<String, Set<String>> packages = new TreeMap<>();
        Map<String, String> moduleOf = new HashMap<>();
        for (String module : wanted) {
            Path root = jrt.getPath("/modules/" + module);
            if (!Files.isDirectory(root)) throw new IllegalStateException("this JDK has no " + module);
            infos.put(module, Files.readAllBytes(root.resolve("module-info.class")));
            packages.put(module, new TreeSet<>());
            modules.put(module, new TreeMap<>());
            try (Stream<Path> files = Files.walk(root)) {
                for (Path file : (Iterable<Path>) files::iterator) {
                    String name = root.relativize(file).toString();
                    if (!name.endsWith(".class") || name.equals("module-info.class")) continue;
                    name = name.substring(0, name.length() - 6);
                    moduleOf.put(name, module);
                    packages.get(module).add(name.substring(0, name.lastIndexOf('/')));
                }
            }
        }

        observableOnly(infos);
        packages.keySet().retainAll(infos.keySet());
        modules.keySet().retainAll(infos.keySet());
        moduleOf.values().retainAll(infos.keySet());

        // Exported to everyone, then whatever those classes extend or nest in.
        List<String> queue = new ArrayList<>();
        for (Map.Entry<String, String> entry : moduleOf.entrySet()) {
            ModuleDescriptor descriptor = ModuleDescriptor.read(new java.io.ByteArrayInputStream(infos.get(entry.getValue())));
            String pkg = entry.getKey().substring(0, entry.getKey().lastIndexOf('/')).replace('/', '.');
            if (descriptor.exports().stream().anyMatch(e -> !e.isQualified() && e.source().equals(pkg))) queue.add(entry.getKey());
        }
        Set<String> seen = new HashSet<>(queue);
        for (int i = 0; i < queue.size(); i++) {
            String name = queue.get(i);
            String module = moduleOf.get(name);
            Set<String> needs = new HashSet<>();
            byte[] stripped = strip(Files.readAllBytes(jrt.getPath("/modules/" + module + "/" + name + ".class")), needs);
            if (stripped == null) continue;
            modules.get(module).put(name, stripped);
            for (String need : needs) if (moduleOf.containsKey(need) && seen.add(need)) queue.add(need);
        }

        Files.createDirectories(out);
        write(out.resolve("base.bin.gz"), infos, packages, modules, true);
        write(out.resolve("more.bin.gz"), infos, packages, modules, false);
    }

    /** ClasspathJrt.allModules: java.se, what else exports something to everyone, and all they require. */
    private static void observableOnly(Map<String, byte[]> infos) throws IOException {
        Map<String, ModuleDescriptor> all = new TreeMap<>();
        for (Map.Entry<String, byte[]> info : infos.entrySet()) {
            all.put(info.getKey(), ModuleDescriptor.read(new java.io.ByteArrayInputStream(info.getValue())));
        }
        List<String> queue = new ArrayList<>(List.of("java.se"));
        for (ModuleDescriptor module : all.values()) {
            if (!module.name().startsWith("java.") && module.exports().stream().anyMatch(e -> !e.isQualified())) queue.add(module.name());
        }
        Set<String> seen = new HashSet<>(queue);
        for (int i = 0; i < queue.size(); i++) {
            for (ModuleDescriptor.Requires need : all.get(queue.get(i)).requires()) {
                if (all.containsKey(need.name()) && seen.add(need.name())) queue.add(need.name());
            }
        }
        infos.keySet().retainAll(seen);
    }

    /** The class without code, or null for one no source can name. */
    private static byte[] strip(byte[] original, Set<String> needs) {
        ClassWriter writer = new ClassWriter(0);
        boolean[] unnameable = {false};
        new ClassReader(original).accept(new ClassVisitor(Opcodes.ASM9, writer) {
            private String self;

            @Override
            public void visit(int version, int access, String name, String signature, String superName, String[] interfaces) {
                self = name;
                if ((access & Opcodes.ACC_SYNTHETIC) != 0) unnameable[0] = true;
                if (superName != null) needs.add(superName);
                needs.addAll(List.of(interfaces));
                super.visit(version, access, name, signature, superName, interfaces);
            }

            @Override
            public void visitOuterClass(String owner, String name, String descriptor) {
                unnameable[0] = true; // local or anonymous
            }

            @Override
            public void visitInnerClass(String name, String outer, String inner, int access) {
                if (outer == null || inner == null) return;
                if (name.equals(self)) needs.add(outer);
                super.visitInnerClass(name, outer, inner, access);
            }

            @Override
            public void visitNestHost(String host) {
            }

            @Override
            public void visitNestMember(String member) {
            }

            @Override
            public FieldVisitor visitField(int access, String name, String descriptor, String signature, Object value) {
                if ((access & Opcodes.ACC_SYNTHETIC) != 0) return null;
                return super.visitField(access, name, descriptor, signature, value);
            }

            @Override
            public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                if ((access & Opcodes.ACC_SYNTHETIC) != 0 || name.equals("<clinit>")) return null;
                return super.visitMethod(access, name, descriptor, signature, exceptions);
            }
        }, ClassReader.SKIP_CODE | ClassReader.SKIP_DEBUG | ClassReader.SKIP_FRAMES);
        return unnameable[0] ? null : writer.toByteArray();
    }

    private static void write(Path file, Map<String, byte[]> infos, Map<String, Set<String>> packages,
            Map<String, Map<String, byte[]>> modules, boolean base) throws IOException {
        ByteArrayOutputStream index = new ByteArrayOutputStream();
        ByteArrayOutputStream blobs = new ByteArrayOutputStream();
        DataOutputStream data = new DataOutputStream(index);
        data.writeInt(infos.size());
        int count = 0;
        for (Map.Entry<String, byte[]> info : infos.entrySet()) {
            String module = info.getKey();
            data.writeUTF(module);
            data.writeInt(base ? info.getValue().length : 0);
            if (base) blobs.write(info.getValue());
            Map<String, Map<String, byte[]>> byPackage = new TreeMap<>();
            for (String pkg : packages.get(module)) byPackage.put(pkg, new TreeMap<>());
            if (BASE.contains(module) == base) {
                for (Map.Entry<String, byte[]> type : modules.get(module).entrySet()) {
                    int slash = type.getKey().lastIndexOf('/');
                    byPackage.get(type.getKey().substring(0, slash)).put(type.getKey().substring(slash + 1), type.getValue());
                }
            }
            data.writeInt(byPackage.size());
            for (Map.Entry<String, Map<String, byte[]>> pkg : byPackage.entrySet()) {
                data.writeUTF(pkg.getKey());
                data.writeInt(pkg.getValue().size());
                for (Map.Entry<String, byte[]> type : pkg.getValue().entrySet()) {
                    data.writeUTF(type.getKey());
                    data.writeInt(type.getValue().length);
                    blobs.write(type.getValue());
                    count++;
                }
            }
        }
        ByteArrayOutputStream pack = new ByteArrayOutputStream();
        DataOutputStream head = new DataOutputStream(pack);
        head.writeInt(0x57504b31);
        head.writeInt(8 + index.size());
        index.writeTo(head);
        blobs.writeTo(head);
        ByteArrayOutputStream zipped = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(zipped) {{ def.setLevel(9); }}) {
            pack.writeTo(gzip);
        }
        Files.write(file, zipped.toByteArray());
        System.out.println(file.getFileName() + ": " + count + " classes, " + pack.size() + " bytes, " + zipped.size() + " gzipped");
    }
}
