package warsha.tools;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

import org.eclipse.jdt.core.compiler.batch.BatchCompiler;

import warsha.ecj.WarshaEcj;

/**
 * Compiles every project of a corpus twice, with ECJ's own batch compiler (what
 * Build.java runs inside CheerpJ) and with WarshaEcj, and fails unless the
 * diagnostics and every class file are identical.
 *
 * Usage: CompareWithBatch packs-dir jars(name=path,...) corpus-dir...
 *
 * A corpus dir holds projects: a directory of .java files each, or single .java
 * files. A project that mentions org.junit gets every jar on its classpath.
 */
public final class CompareWithBatch {
    public static void main(String[] args) throws Exception {
        WarshaEcj ecj = new WarshaEcj();
        for (String pack : List.of("base.bin.gz", "more.bin.gz")) {
            try (var in = new java.util.zip.GZIPInputStream(Files.newInputStream(Path.of(args[0], pack)))) {
                ecj.addPlatform(in.readAllBytes());
            }
        }
        Map<String, String> jars = new TreeMap<>();
        for (String jar : args[1].split(",")) {
            if (jar.isEmpty()) continue;
            jars.put(jar.substring(0, jar.indexOf('=')), jar.substring(jar.indexOf('=') + 1));
            ecj.addJar(jar.substring(0, jar.indexOf('=')), Files.readAllBytes(Path.of(jar.substring(jar.indexOf('=') + 1))));
        }

        Path noJars = Files.createTempDirectory("no-jars");
        int same = 0;
        int failing = 0;
        int classes = 0;
        List<String> different = new ArrayList<>();
        for (int i = 2; i < args.length; i++) {
            List<Path> projects = new ArrayList<>();
            try (Stream<Path> children = Files.list(Path.of(args[i]).toAbsolutePath())) {
                children.sorted().forEach(projects::add);
            }
            for (Path project : projects) {
                List<Path> files = new ArrayList<>();
                try (Stream<Path> walk = Files.walk(project)) {
                    walk.filter(f -> f.toString().endsWith(".java")).forEach(files::add);
                }
                if (files.isEmpty()) continue;
                // The worker leaves module-info projects to the in-JVM ECJ.
                if (files.stream().anyMatch(f -> f.endsWith("module-info.java"))) continue;
                Path root = Files.isDirectory(project) ? project : project.getParent();
                String[] paths = new String[files.size()];
                String[] sources = new String[files.size()];
                boolean junit = false;
                for (int f = 0; f < paths.length; f++) {
                    paths[f] = root.relativize(files.get(f)).toString();
                    sources[f] = Files.readString(files.get(f));
                    junit |= sources[f].contains("org.junit");
                }

                Path out = Files.createTempDirectory("ecj");
                List<String> argv = new ArrayList<>();
                for (String path : paths) argv.add(root + "/" + path);
                argv.addAll(List.of("-d", out.toString(), "-cp", junit ? String.join(":", jars.values()) : noJars.toString(),
                        "--system", System.getProperty("java.home"),
                        "-17", "-g", "-encoding", "UTF-8", "-proc:none", "-nowarn"));
                StringWriter batchOut = new StringWriter();
                StringWriter batchErr = new StringWriter();
                BatchCompiler.compile(argv.toArray(new String[0]), new PrintWriter(batchOut), new PrintWriter(batchErr), null);
                String expected = batchErr.toString().isEmpty() ? batchOut.toString() : batchErr.toString();

                String problem = null;
                WarshaEcj.Result got = null;
                try {
                    got = ecj.compile(root + "/", paths, sources, junit ? jars.keySet().toArray(new String[0]) : new String[0]);
                } catch (Throwable t) {
                    problem = "threw " + t;
                }
                Map<String, byte[]> written = new TreeMap<>();
                try (Stream<Path> walk = Files.walk(out)) {
                    for (Path f : (Iterable<Path>) walk.filter(Files::isRegularFile)::iterator) {
                        written.put(out.relativize(f).toString(), Files.readAllBytes(f));
                    }
                }
                try (Stream<Path> walk = Files.walk(out)) {
                    walk.sorted(Comparator.reverseOrder()).forEach(f -> f.toFile().delete());
                }
                if (problem == null && !expected.equals(got.diagnostics)) {
                    problem = "diagnostics\n--- batch\n" + expected + "--- warsha\n" + got.diagnostics;
                }
                if (problem == null && !written.keySet().equals(new TreeMap<>(got.classes).keySet())) {
                    problem = "class files " + written.keySet() + " vs " + got.classes.keySet();
                }
                if (problem == null) {
                    for (Map.Entry<String, byte[]> file : written.entrySet()) {
                        if (!Arrays.equals(file.getValue(), got.classes.get(file.getKey()))) problem = "bytes of " + file.getKey();
                    }
                }
                if (problem != null) {
                    different.add(project + ": " + problem);
                } else {
                    same++;
                    classes += written.size();
                    if (!expected.isEmpty()) failing++;
                }
            }
        }
        for (String line : different.subList(0, Math.min(different.size(), 12))) System.out.println("DIFFERS " + line);
        System.out.println(same + " projects identical (" + failing + " with errors, " + classes + " class files), "
                + different.size() + " different");
        if (!different.isEmpty() || same == 0) System.exit(1);
    }
}
