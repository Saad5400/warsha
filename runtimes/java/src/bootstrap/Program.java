package warsha;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.net.URL;
import java.net.URLClassLoader;
import java.util.HashMap;
import java.util.Map;

/**
 * A compiled program, ready for Launcher: its classes, which one to run, and
 * which source file each came from (for Traces).
 *
 * It comes from one of two compilers:
 *
 *  - normally the one outside this JVM (runtimes/java/compiler), whose class
 *    files arrive together in one /str/ file. They stay in memory: creating a
 *    file under /files/ is an IndexedDB write, over a second for a session's first.
 *  - else Build, the ECJ in this JVM, which leaves them in a directory.
 */
final class Program {
    final String mainClass;
    /** Top-level binary name ("models.Person") -> source file ("Person.java"). */
    final Map<String, String> sourceFiles;
    /** Compiled against JUnit, so an entry class without a main runs as a test class. */
    final boolean junit;

    private final Map<String, byte[]> classes;
    private final File directory;

    private Program(String mainClass, Map<String, String> sourceFiles, boolean junit,
                    Map<String, byte[]> classes, File directory) {
        this.mainClass = mainClass;
        this.sourceFiles = sourceFiles;
        this.junit = junit;
        this.classes = classes;
        this.directory = directory;
    }

    /** What Build left in this run's directory. */
    static Program built(String runId) throws IOException {
        String mainClass = Build.readAll(Build.mainClassFile(runId)).trim();
        if (mainClass.isEmpty()) throw new IOException("no main class recorded");
        return new Program(mainClass, Traces.readIndex(Build.sourceIndexFile(runId)),
                Build.junitMarkerFile(runId).isFile(), null, Build.outDir(runId));
    }

    /** What the compiler outside this JVM made; the format is WasmMain.program's. */
    static Program delivered(File file, String mainClass, boolean junit) throws IOException {
        Map<String, byte[]> classes = new HashMap<String, byte[]>();
        Map<String, String> sourceFiles = new HashMap<String, String>();
        DataInputStream in = new DataInputStream(new BufferedInputStream(new FileInputStream(file), 1 << 16));
        try {
            for (int left = in.readInt(); left > 0; left--) {
                String name = in.readUTF();
                String source = in.readUTF();
                byte[] bytes = new byte[in.readInt()];
                in.readFully(bytes);
                classes.put(name, bytes);
                if (name.indexOf('$') < 0) sourceFiles.put(name, source);
            }
        } finally {
            in.close();
        }
        return new Program(mainClass, sourceFiles, junit, classes, null);
    }

    /**
     * A loader of its own for each run: two runs can never see each other's
     * classes, and an edited class can never be shadowed by a stale one.
     */
    ClassLoader newLoader(ClassLoader parent) throws IOException {
        if (classes == null) return new URLClassLoader(new URL[] { directory.toURI().toURL() }, parent);
        return new ClassLoader(parent) {
            @Override
            protected Class<?> findClass(String name) throws ClassNotFoundException {
                byte[] bytes = classes.get(name);
                if (bytes == null) throw new ClassNotFoundException(name);
                return defineClass(name, bytes, 0, bytes.length);
            }
        };
    }
}
