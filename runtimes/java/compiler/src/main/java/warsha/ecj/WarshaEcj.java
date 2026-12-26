package warsha.ecj;

import java.io.IOException;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import org.eclipse.jdt.core.compiler.CategorizedProblem;
import org.eclipse.jdt.internal.compiler.ClassFile;
import org.eclipse.jdt.internal.compiler.CompilationResult;
import org.eclipse.jdt.internal.compiler.Compiler;
import org.eclipse.jdt.internal.compiler.IErrorHandlingPolicy;
import org.eclipse.jdt.internal.compiler.batch.CompilationUnit;
import org.eclipse.jdt.internal.compiler.classfmt.ClassFormatException;
import org.eclipse.jdt.internal.compiler.env.ICompilationUnit;
import org.eclipse.jdt.internal.compiler.impl.CompilerOptions;
import org.eclipse.jdt.internal.compiler.problem.DefaultProblem;
import org.eclipse.jdt.internal.compiler.problem.DefaultProblemFactory;

/**
 * ECJ without a JVM's file system around it: sources and class files in memory,
 * diagnostics in the exact text ECJ's batch compiler prints.
 *
 * Build.java's `BatchCompiler.compile(-17 -g -proc:none -nowarn --system ...)`
 * is the reference. warsha.tools.CompareWithBatch compiles a corpus both ways
 * and fails on any difference, in the diagnostics or in a single class file byte.
 */
public final class WarshaEcj {
    /** What one compile produced. */
    public static final class Result {
        public boolean ok;
        public String diagnostics = "";
        /** "app/Main.class" -> bytes. */
        public final Map<String, byte[]> classes = new LinkedHashMap<>();
        /** The same names -> the path of the source each came from. */
        public final Map<String, String> sources = new LinkedHashMap<>();
        /** It needs platform classes no pack has given yet: add the other pack and compile again. */
        public boolean incomplete;
    }

    private static final IErrorHandlingPolicy POLICY = new IErrorHandlingPolicy() {
        @Override public boolean proceedOnErrors() { return false; }
        @Override public boolean stopOnFirstError() { return false; }
        @Override public boolean ignoreAllErrors() { return false; }
    };

    private final PackEnvironment.Platform platform = new PackEnvironment.Platform();
    private final Map<String, PackEnvironment.Library> jars = new LinkedHashMap<>();

    /** Adds platform classes (a pack of warsha.tools.PackPlatform). */
    public void addPlatform(byte[] pack) throws IOException, ClassFormatException {
        platform.add(pack);
    }

    /** Makes a jar available under `name`; it is only searched by compiles that list it. */
    public void addJar(String name, byte[] jar) throws IOException {
        PackEnvironment.Library library = new PackEnvironment.Library();
        library.add(jar);
        jars.put(name, library);
    }

    /**
     * `directory` is what the diagnostics show before each path, `paths` are
     * relative to it, `classpath` names jars given to addJar.
     */
    public Result compile(String directory, String[] paths, String[] sources, String[] classpath) {
        Result result = new Result();
        platform.incomplete = false;
        StringWriter text = new StringWriter();
        PrintWriter out = new PrintWriter(text);

        List<PackEnvironment.Library> libraries = new ArrayList<>();
        for (String name : classpath) {
            PackEnvironment.Library library = jars.get(name);
            if (library == null) throw new IllegalArgumentException("no such jar: " + name);
            libraries.add(library);
        }

        ICompilationUnit[] units = new ICompilationUnit[paths.length];
        for (int i = 0; i < units.length; i++) {
            units[i] = new CompilationUnit(sources[i].toCharArray(), directory + paths[i], "UTF-8");
        }

        CompilerOptions options = new CompilerOptions(Options.map());
        options.requestedSourceVersion = null; // only there to be checked against ECJ's newest
        options.performMethodsFullRecovery = false;
        options.performStatementsRecovery = false;

        int[] problems = {0, 0};
        Compiler compiler = new Compiler(
                new PackEnvironment(platform, libraries),
                POLICY,
                options,
                unit -> accept(unit, directory.length(), result, out, problems),
                new DefaultProblemFactory(Locale.ENGLISH),
                out,
                null);
        compiler.useSingleThread = true;
        compiler.compile(units);

        if (problems[0] > 0) {
            String errors = problems[1] == 1 ? "1 error" : problems[1] + " errors";
            out.print(problems[0] == 1 ? "1 problem (" + errors + ")\n" : problems[0] + " problems (" + errors + ")\n");
        }
        out.flush();
        result.diagnostics = text.toString();
        result.ok = problems[1] == 0;
        result.incomplete = platform.incomplete;
        return result;
    }

    private static void accept(CompilationResult unit, int directory, Result result, PrintWriter out, int[] problems) {
        if (unit.hasProblems()) {
            CategorizedProblem[] all = unit.getAllProblems();
            char[] source = unit.compilationUnit.getContents();
            boolean first = true;
            for (CategorizedProblem problem : all) {
                if (problem == null) continue;
                problems[0]++;
                if (problem.isError()) problems[1]++;
                if (problem instanceof DefaultProblem) ((DefaultProblem) problem).reportError();
                if (first) out.print("----------\n");
                first = false;
                out.print(problems[0] + (problem.isError() ? ". ERROR in " : ". WARNING in ")
                        + new String(problem.getOriginatingFileName()));
                out.print(excerpt(problem, source) + "\n" + problem.getMessage() + "\n----------\n");
            }
        }
        if (unit.hasErrors()) return;
        for (ClassFile file : unit.getClassFiles()) {
            String name = new String(file.fileName()) + ".class";
            result.classes.put(name, file.getBytes());
            result.sources.put(name, new String(unit.getFileName()).substring(directory));
        }
    }

    /** Main.Logger.errorReportSource. */
    private static String excerpt(CategorizedProblem problem, char[] source) {
        int start = problem.getSourceStart();
        int end = problem.getSourceEnd();
        int length = source == null ? 0 : source.length;
        if (start > end || (start < 0 && end < 0) || length == 0) return "";

        StringBuilder text = new StringBuilder();
        text.append(" (at line ").append(problem.getSourceLineNumber()).append(")\n\t");
        int from = start >= length ? length - 1 : start;
        while (from > 0 && source[from - 1] != '\n' && source[from - 1] != '\r') from--;
        int to = end >= length ? length - 1 : end;
        while (to + 1 < length && source[to + 1] != '\n' && source[to + 1] != '\r') to++;
        while (source[from] == ' ' || source[from] == '\t') from++;
        text.append(source, from, to - from + 1).append("\n\t");
        for (int i = from; i < start; i++) text.append(source[i] == '\t' ? '\t' : ' ');
        for (int i = start; i <= (end >= length ? length - 1 : end); i++) text.append('^');
        return text.toString();
    }
}
