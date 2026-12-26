package warsha.ecj;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import org.eclipse.jdt.core.compiler.CharOperation;
import org.eclipse.jdt.internal.compiler.classfmt.ClassFileReader;
import org.eclipse.jdt.internal.compiler.classfmt.ClassFormatException;
import org.eclipse.jdt.internal.compiler.env.IModule;
import org.eclipse.jdt.internal.compiler.env.IModuleAwareNameEnvironment;
import org.eclipse.jdt.internal.compiler.env.NameEnvironmentAnswer;
import org.eclipse.jdt.internal.compiler.lookup.ModuleBinding;

/**
 * Where ECJ finds the platform classes, and any jar on the classpath, when it
 * runs outside a JVM: a "pack" of code-less Java 17 class files (written by
 * warsha.tools.PackPlatform) plus whole jars.
 *
 * It answers exactly what ECJ's own batch FileSystem answers for
 * `--system <jdk> -cp <jars>`: every platform type belongs to its named module,
 * everything else to the unnamed one.
 */
final class PackEnvironment implements IModuleAwareNameEnvironment {
    private static final class Entry {
        final byte[] data;
        final int offset;
        final int length;
        final String module;

        Entry(byte[] data, int offset, int length, String module) {
            this.data = data;
            this.offset = offset;
            this.length = length;
            this.module = module;
        }

        byte[] bytes() {
            if (offset == 0 && length == data.length) return data;
            byte[] copy = new byte[length];
            System.arraycopy(data, offset, copy, 0, length);
            return copy;
        }
    }

    /** The platform, shared by every compile: parsed once per session. */
    static final class Platform {
        final Map<String, Entry> classes = new HashMap<>();
        final Map<String, IModule> modules = new HashMap<>();
        /** package ("java/util", and its parent "java") -> the modules declaring it. */
        final Map<String, char[][]> packages = new HashMap<>();
        /** module -> the packages it has classes in. */
        final Map<String, Set<String>> packagesOf = new HashMap<>();
        /** Packages a pack has named without giving their classes: those are in the other pack. */
        final Set<String> hollow = new HashSet<>();
        /** A type was looked up in a hollow package, so what was compiled may be wrong. */
        boolean incomplete;

        private final Set<String> filled = new HashSet<>();

        private void declare(String pkg, char[] module) {
            char[][] had = packages.get(pkg);
            if (had == null) packages.put(pkg, new char[][] {module});
            else if (!contains(had, module)) {
                packages.put(pkg, CharOperation.arrayConcat(had, module));
            }
        }

        /** Format: see warsha.tools.PackPlatform. */
        void add(byte[] pack) throws IOException, ClassFormatException {
            DataInputStream in = new DataInputStream(new ByteArrayInputStream(pack));
            if (in.readInt() != 0x57504b31) throw new IOException("not a Warsha platform pack");
            int at = in.readInt(); // where the class bytes start
            int modules = in.readInt();
            for (int m = 0; m < modules; m++) {
                String module = in.readUTF();
                int infoLength = in.readInt();
                if (infoLength > 0) {
                    byte[] info = new byte[infoLength];
                    System.arraycopy(pack, at, info, 0, infoLength);
                    at += infoLength;
                    this.modules.put(module, new ClassFileReader(info, "module-info.class".toCharArray())
                            .getModuleDeclaration());
                }
                Set<String> own = packagesOf.computeIfAbsent(module, k -> new HashSet<>());
                int packages = in.readInt();
                for (int p = 0; p < packages; p++) {
                    String name = in.readUTF();
                    int classes = in.readInt();
                    if (own.add(name)) {
                        for (int end = name.length(); end > 0; end = name.lastIndexOf('/', end - 1)) {
                            declare(name.substring(0, end), module.toCharArray());
                        }
                    }
                    if (classes == 0) {
                        if (!filled.contains(name)) hollow.add(name);
                    } else {
                        filled.add(name);
                        hollow.remove(name);
                    }
                    for (int c = 0; c < classes; c++) {
                        String simple = in.readUTF();
                        int length = in.readInt();
                        this.classes.put(name + "/" + simple, new Entry(pack, at, length, module));
                        at += length;
                    }
                }
            }
        }
    }

    private static boolean contains(char[][] names, char[] name) {
        for (char[] one : names) if (CharOperation.equals(one, name)) return true;
        return false;
    }

    /** Whether `module` declares the package, or one below it. */
    private boolean declares(char[] module, String pkg) {
        char[][] modules = platform.packages.get(pkg);
        return modules != null && contains(modules, module);
    }

    /** The classes of the jars on the classpath. */
    static final class Library {
        final Map<String, Entry> classes = new HashMap<>();
        final Set<String> packages = new HashSet<>();

        void add(byte[] jar) throws IOException {
            ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(jar));
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null;) {
                String name = entry.getName();
                if (!name.endsWith(".class") || name.startsWith("META-INF/") || name.endsWith("module-info.class")) continue;
                byte[] bytes = readAll(zip);
                String type = name.substring(0, name.length() - 6);
                classes.putIfAbsent(type, new Entry(bytes, 0, bytes.length, null));
                for (int end = type.lastIndexOf('/'); end > 0; end = type.lastIndexOf('/', end - 1)) {
                    packages.add(type.substring(0, end));
                }
            }
        }

        private static byte[] readAll(ZipInputStream in) throws IOException {
            byte[] buffer = new byte[8192];
            int size = 0;
            for (int n; (n = in.read(buffer, size, buffer.length - size)) >= 0;) {
                size += n;
                if (size == buffer.length) buffer = java.util.Arrays.copyOf(buffer, size * 2);
            }
            return java.util.Arrays.copyOf(buffer, size);
        }
    }

    private final Platform platform;
    private final List<Library> libraries;

    PackEnvironment(Platform platform, List<Library> libraries) {
        this.platform = platform;
        this.libraries = libraries;
    }

    @Override
    public NameEnvironmentAnswer findType(char[][] compoundName, char[] moduleName) {
        if (compoundName == null) return null;
        return find(new String(CharOperation.concatWith(compoundName, '/')), moduleName);
    }

    @Override
    public NameEnvironmentAnswer findType(char[] typeName, char[][] packageName, char[] moduleName) {
        if (typeName == null) return null;
        return find(new String(CharOperation.concatWith(packageName, typeName, '/')), moduleName);
    }

    private NameEnvironmentAnswer find(String name, char[] moduleName) {
        LookupStrategy strategy = LookupStrategy.get(moduleName);
        if (strategy != LookupStrategy.Unnamed) {
            Entry entry = platform.classes.get(name);
            if (entry != null && (strategy != LookupStrategy.Named || entry.module.equals(new String(moduleName)))) {
                return answer(name, entry);
            }
            if (entry == null && !platform.incomplete && !platform.hollow.isEmpty()) {
                int slash = name.lastIndexOf('/');
                if (slash > 0 && platform.hollow.contains(name.substring(0, slash))) platform.incomplete = true;
            }
        }
        if (strategy == LookupStrategy.Any || strategy == LookupStrategy.Unnamed) {
            for (Library library : libraries) {
                Entry entry = library.classes.get(name);
                if (entry != null) return answer(name, entry);
            }
        }
        return null;
    }

    private static NameEnvironmentAnswer answer(String name, Entry entry) {
        try {
            ClassFileReader reader = new ClassFileReader(entry.bytes(), (name + ".class").toCharArray());
            char[] module = entry.module == null ? null : entry.module.toCharArray();
            if (module != null) reader.moduleName = module;
            return new NameEnvironmentAnswer(reader, null, module);
        } catch (ClassFormatException e) {
            return null; // as ECJ does: treat it as missing
        }
    }

    @Override
    public char[][] getModulesDeclaringPackage(char[][] packageName, char[] moduleName) {
        String name = new String(CharOperation.concatWith(packageName, '/'));
        LookupStrategy strategy = LookupStrategy.get(moduleName);
        if (strategy == LookupStrategy.Named) {
            return declares(moduleName, name) ? new char[][] {moduleName} : null;
        }
        char[][] found = null;
        if (strategy != LookupStrategy.Unnamed) found = platform.packages.get(name);
        if (strategy != LookupStrategy.AnyNamed) {
            for (Library library : libraries) {
                if (library.packages.contains(name)) {
                    char[][] unnamed = {ModuleBinding.UNNAMED};
                    return found == null ? unnamed : CharOperation.arrayConcat(found, unnamed);
                }
            }
        }
        return found;
    }

    @Override
    public boolean hasCompilationUnit(char[][] packageName, char[] moduleName, boolean checkCUs) {
        String name = new String(CharOperation.concatWith(packageName, '/'));
        LookupStrategy strategy = LookupStrategy.get(moduleName);
        if (strategy == LookupStrategy.Named) {
            Set<String> own = platform.packagesOf.get(new String(moduleName));
            return own != null && own.contains(name);
        }
        if (strategy == LookupStrategy.AnyNamed) return false;
        for (Library library : libraries) {
            for (String type : library.classes.keySet()) {
                if (type.lastIndexOf('/') == name.length() && type.startsWith(name)) return true;
            }
        }
        return false;
    }

    @Override
    public IModule getModule(char[] name) {
        return platform.modules.get(new String(name));
    }

    @Override
    public char[][] getAllAutomaticModules() {
        return CharOperation.NO_CHAR_CHAR;
    }

    @Override
    public char[][] listPackages(char[] moduleName) {
        Set<String> own = platform.packagesOf.get(new String(moduleName));
        if (own == null) return CharOperation.NO_CHAR_CHAR;
        char[][] names = new char[own.size()][];
        int i = 0;
        for (String name : own) names[i++] = name.replace('/', '.').toCharArray();
        return names;
    }

    @Override
    public void cleanup() {
        // Nothing held open.
    }
}
