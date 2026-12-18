package warsha;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.util.function.Consumer;
import java.util.function.Function;

/**
 * Runs the student's main method and reports what happened.
 *
 * Called by the resident Server rather than run as a main of its own: a
 * cheerpjRunMain per run would reload every class each time (see Server). The
 * student's classes load through a FRESH URLClassLoader over this run's out/
 * directory instead, which is what a fresh classpath used to provide: two runs
 * can never see each other's classes, and an edited class can never be shadowed
 * by a stale one.
 *
 * Never calls System.exit: one CheerpJ JVM serves every run in a session, so
 * exiting would strand all later runs. The exit status is returned to Server,
 * which reports it through Bridge.phaseDone.
 *
 * Uncaught throwables are rendered by Traces, in Java, where frames are still
 * structured objects. Doing it here rather than by pattern-matching text in JS
 * is what makes "Exception in thread ..." identical to a real JVM's: the
 * message restoration and the "... N more" collapsing both need the object
 * graph, not the string.
 */
public class Launcher {

    /**
     * The name a real JVM prints for the thread running main.
     *
     * Hardcoded rather than read from Thread.currentThread(): CheerpJ runs
     * cheerpjRunMain on a thread of its own choosing and we are not going to
     * show a student "Exception in thread "cheerpj-1"" for their own main
     * method. Threads the student starts themselves report their real names --
     * those go through the default handler installed below.
     */
    private static final String MAIN_THREAD = "main";

    /**
     * Runs the entry class of `runId` and returns its status: 0 for a clean
     * return, 1 for an uncaught throwable or a missing/invalid entry point.
     * The Bridge streams are already installed by Server, once per session.
     */
    static int launch(String runId) {
        final Traces traces = Traces.forRun(runId);
        Dbg.reset();
        installThreadHandler(traces);

        int status = 0;
        try {
            String mainClass = readMainClass(runId);
            ClassLoader junit = junitLoader(runId);
            URLClassLoader loader = new URLClassLoader(
                    new URL[] { Build.outDir(runId).toURI().toURL() },
                    junit != null ? junit : Launcher.class.getClassLoader());
            Class<?> entry = Class.forName(mainClass, true, loader);
            Method main;
            try {
                main = entry.getMethod("main", String[].class);
            } catch (NoSuchMethodException e) {
                // No main, in a project compiled against JUnit: a test class.
                // Run it the way an IDE's Run does on a test file.
                if (junit == null) throw e;
                return runTests(entry, loader, traces);
            }
            try {
                main.invoke(null, (Object) new String[0]);
            } catch (InvocationTargetException e) {
                Throwable cause = e.getCause() == null ? e : e.getCause();
                System.err.print(traces.format(cause, MAIN_THREAD));
                status = 1;
            }
        } catch (ClassNotFoundException e) {
            System.err.println("Error: could not find or load main class " + e.getMessage());
            status = 1;
        } catch (NoSuchMethodException e) {
            System.err.println("Error: no main method found. A Java program starts with:");
            System.err.println("    public static void main(String[] args)");
            status = 1;
        } catch (Throwable t) {
            System.err.print(traces.format(t, MAIN_THREAD));
            status = 1;
        }

        System.out.flush();
        System.err.flush();
        return status;
    }

    /** JUnit + Warsha's runner, loaded once per JVM; see junitLoader. */
    private static URLClassLoader junitLoader = null;

    /**
     * The parent for this run's class loader when it was compiled against JUnit
     * (Build's marker), else null: a loader over the JUnit jar and Warsha's
     * runner jar, so the student's test classes (in the per-run child) see
     * JUnit, and the runner sees them through the Class it is handed.
     *
     * Made ONCE per JVM and shared by every test run, unlike the per-run child:
     * JUnit is several hundred classes, and a fresh loader per run made CheerpJ
     * load and JIT them all again (an unchanged second test run took 2.45 s).
     * Safe to share because it holds only JUnit and the runner, never anything
     * of the student's. Nothing of JUnit is on the Server's own classpath, which
     * every other run's class lookups would otherwise pay to search.
     */
    private static ClassLoader junitLoader(String runId) throws java.net.MalformedURLException {
        if (Build.junitJar == null || Build.junitRunnerJar == null) return null;
        if (!Build.junitMarkerFile(runId).isFile()) return null;
        if (junitLoader == null) {
            junitLoader = new URLClassLoader(new URL[] {
                    new File(Build.junitJar).toURI().toURL(),
                    new File(Build.junitRunnerJar).toURI().toURL() },
                    Launcher.class.getClassLoader());
        }
        return junitLoader;
    }

    /**
     * Runs a test class through warsha.junit.Runner (warsha-junit.jar), which
     * prints the report and returns the failure count. Exit status 1 when any
     * test failed, like a build tool's test task. JUnit looks things up through
     * the thread's context class loader, so it is the run's loader for the
     * duration.
     */
    private static int runTests(Class<?> testClass, ClassLoader loader, final Traces traces) throws Exception {
        Thread thread = Thread.currentThread();
        ClassLoader previous = thread.getContextClassLoader();
        thread.setContextClassLoader(loader);
        try {
            Method run = Class.forName("warsha.junit.Runner", true, loader)
                    .getMethod("run", Class.class, Function.class, Consumer.class);
            Function<Throwable, String> describe = new Function<Throwable, String>() {
                @Override
                public String apply(Throwable t) {
                    return traces.testFailure(t);
                }
            };
            Consumer<String> report = new Consumer<String>() {
                @Override
                public void accept(String json) {
                    Bridge.testReport(json);
                }
            };
            Object failed = run.invoke(null, testClass, describe, report);
            System.out.flush();
            return failed instanceof Integer && ((Integer) failed).intValue() == 0 ? 0 : 1;
        } finally {
            thread.setContextClassLoader(previous);
        }
    }

    /**
     * Makes an exception on a thread the student started look like one on main.
     *
     * Without this the JVM's own handler prints the trace, which under CheerpJ
     * means bare "(Unknown Source)" frames and no "/ by zero" -- the output this
     * class exists to replace. It reports the thread's real name, as java does.
     *
     * Guarded: if CheerpJ ever refuses the call, a single-threaded program
     * (which is all the curriculum has) must not lose its own trace over it.
     */
    private static void installThreadHandler(final Traces traces) {
        try {
            Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
                @Override
                public void uncaughtException(Thread thread, Throwable problem) {
                    System.err.print(traces.format(problem, thread.getName()));
                    System.err.flush();
                }
            });
        } catch (Throwable ignored) {
            // The main path below does not depend on this.
        }
    }

    private static String readMainClass(String runId) throws java.io.IOException {
        BufferedReader reader = new BufferedReader(
                new InputStreamReader(new FileInputStream(Build.mainClassFile(runId)), "UTF-8"));
        try {
            String line = reader.readLine();
            if (line == null || line.trim().isEmpty()) throw new java.io.IOException("no main class recorded");
            return line.trim();
        } finally {
            reader.close();
        }
    }
}
