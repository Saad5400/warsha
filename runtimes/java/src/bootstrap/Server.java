package warsha;

import java.io.File;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The resident command loop: one Server.main outlives every run in a session.
 *
 * Why residency matters: each cheerpjRunMain gets a FRESH classloader, so
 * anything run through its own main -- the old per-run Build and Launcher --
 * reloads ECJ and re-pays its warm-up on every single compile (~1.7s of the
 * ~2.1s a "warm" compile used to cost, measured 2026-08-05). One long-lived
 * main keeps ECJ's classes loaded and JIT-warmed, and gives Build a place to
 * keep state between runs (the compiled-output reuse cache).
 *
 * These classes ship prebuilt in warsha-boot.jar, built by build-bootstrap.sh
 * and served from the site root. They used to be compiled in the browser on
 * first visit and cached in IndexedDB behind a source hash; that whole
 * mechanism is gone, because on Java 17 it could not work -- the in-browser
 * compile needs Platform.prepare() to have run first, and each cheerpjRunMain
 * gets a fresh classloader, so there was no run in which our own code could
 * have prepared anything. Shipping the classes is also 5-15s faster on a first
 * visit, and means a broken deploy fails here rather than half-way through a
 * student's first Run.
 *
 * Commands arrive through Bridge.nextCommand, tab-separated. The loop is
 * single-threaded on purpose: the worker serializes commands, so one compile
 * or one student program runs at a time, exactly as before.
 *
 * Never calls System.exit -- see Bridge.
 */
public class Server {

    /**
     * args: [junit jar, junit runner jar, ecj jar], CheerpJ paths (/app/...),
     * all optional -- a deploy without the first two simply cannot run tests.
     */
    public static void main(String[] args) {
        if (args.length >= 2 && !args[0].isEmpty() && !args[1].isEmpty()) {
            Build.junitJar = args[0];
            Build.junitRunnerJar = args[1];
        }
        if (args.length >= 3 && !args[2].isEmpty()) Build.compilerJar = args[2];
        // Force-load the whole bootstrap now. An incomplete or mismatched
        // warsha-boot.jar must fail HERE, where the worker reports a broken
        // engine, and not later inside a student's run.
        try {
            Class.forName("warsha.Bridge");
            Class.forName("warsha.Build");
            Class.forName("warsha.Dbg");
            Class.forName("warsha.Launcher");
            Class.forName("warsha.Platform");
            Class.forName("warsha.Program");
            Class.forName("warsha.Traces");
            Class.forName("warsha.Workspace");
        } catch (Throwable t) {
            // Bridge itself may be the broken class, so report nothing: the
            // settling of main is the signal the worker acts on.
            return;
        }

        try {
            Bridge.installStdout();
            Bridge.installStdin();
        } catch (Throwable t) {
            Bridge.writeInternal("warsha-server: stream install failed: " + t);
            Bridge.phaseDone("server", "3");
            return;
        }

        installExitReporter();
        Bridge.phaseDone("server", "0");

        while (true) {
            String command = Bridge.nextCommand();
            if (command == null) return; // worker shutting the loop down
            try {
                handle(command);
            } catch (Throwable t) {
                // A failure here is ours, not the student's; label it as such
                // and keep the loop alive for the next run.
                StringWriter sw = new StringWriter();
                t.printStackTrace(new PrintWriter(sw));
                Bridge.writeDiag("warsha: internal command failure\n" + sw);
                Bridge.phaseDone(kindOf(command), "70");
            }
        }
    }

    /**
     * "&lt;run|warm|prebuild&gt;\t&lt;runId&gt;\t&lt;entryPath&gt;", which compile here, or
     * "launch\t&lt;runId&gt;\t&lt;main class&gt;\t&lt;junit 0|1&gt;" for a program compiled
     * outside this JVM and staged as /str/warsha-program-&lt;runId&gt;.
     */
    private static void handle(String command) throws java.io.IOException {
        String[] parts = command.split("\t", 4);
        String kind = parts[0];
        String runId = parts[1];
        if (kind.equals("launch")) {
            Program program = Program.delivered(new File("/str/warsha-program-" + runId), parts[2], parts[3].equals("1"));
            launch(runId, program);
            // After the report, so nobody waits for it.
            Build.gcOldRuns(runId);
            return;
        }
        String entryPath = parts[2];

        if (kind.equals("prebuild")) {
            // A compile ahead of the Run: the project the student has open,
            // compiled into the reuse cache while they read or type, so that
            // pressing Run finds it already built and only launches. Never
            // launched here, and its diagnostics are dropped by the worker --
            // the Run that follows reports its own, from its own compile or
            // from this one's reuse.
            Build.Result result = Build.buildOrReuse(runId, entryPath, true);
            Bridge.phaseDone("prebuild", String.valueOf(result.code));
            return;
        }

        if (kind.equals("warm")) {
            // Compile-only, never cached for reuse and never launched: its one
            // job is paying ECJ's first-compile warm-up before the student's
            // first Run has to.
            Build.Result result = Build.buildOrReuse(runId, entryPath, false);
            Bridge.phaseDone("warm", String.valueOf(result.code));
            return;
        }

        Build.Result result = Build.buildOrReuse(runId, entryPath, true);
        Bridge.phaseDone("compile", String.valueOf(result.code));
        if (result.code != 0) return;

        // result.runId, not runId: an unchanged project reuses the previous
        // run's compiled output, and the launcher must read main.txt and
        // classes.tsv from the directory that actually exists.
        launch(runId, Program.built(result.runId));
    }

    /**
     * The workspace is staged from THIS run's manifest whatever classes it
     * launches: the data files may have changed while the sources did not.
     */
    private static void launch(String runId, Program program) {
        Map<String, String> staged = stageWorkspace(runId);
        int status = Launcher.launch(program);
        reportWorkspace(staged);
        Bridge.phaseDone("run", String.valueOf(status));
    }

    // --- the program's files (see Workspace) ---------------------------------------

    /** What the running program's workspace was staged with; null between runs. */
    private static volatile Map<String, String> activeStaged = null;
    /** Where it was staged (Workspace.rootFor the run). */
    private static volatile File activeRoot = null;

    /** Mirrors the project's data files into the workspace and makes it the cwd. Never fatal. */
    private static Map<String, String> stageWorkspace(String runId) {
        File root = Workspace.rootFor(runId);
        Map<String, String> staged = new LinkedHashMap<String, String>();
        try {
            for (String[] entry : Build.readManifest(runId)) {
                if (Workspace.isDataFile(entry[1])) {
                    staged.put(entry[1], Build.readAll(new java.io.File("/str/" + entry[0])));
                }
            }
            long started = System.currentTimeMillis();
            int writes = Workspace.stage(root, staged);
            Bridge.writeInternal("warsha-workspace: staged " + staged.size() + " file(s), wrote " + writes
                    + " in " + (System.currentTimeMillis() - started) + "ms");
        } catch (Throwable t) {
            // The program can still run; it just may not find its data files.
            Bridge.writeInternal("warsha-workspace: staging failed: " + t);
        }
        Bridge.writeInternal(Workspace.enter(root) + " " + Workspace.probeRelative(root, staged));
        activeRoot = root;
        activeStaged = staged;
        return staged;
    }

    /** Sends the program's file changes to the worker. At most once per run. */
    private static void reportWorkspace(Map<String, String> staged) {
        synchronized (Server.class) {
            if (activeStaged != staged) return; // already reported (exit hook)
            activeStaged = null;
        }
        try {
            Workspace.Changes changes = Workspace.diff(activeRoot, staged);
            for (Map.Entry<String, String> written : changes.written.entrySet()) {
                Bridge.fileWritten(written.getKey(), written.getValue());
            }
            for (String path : changes.deleted) Bridge.fileDeleted(path);
            for (String path : changes.skipped) Bridge.fileSkipped(path);
        } catch (Throwable t) {
            Bridge.writeInternal("warsha-workspace: diff failed: " + t);
        }
    }

    /**
     * A student's System.exit() takes this whole JVM down before launch() can
     * return, and their output files are exactly what they expect to survive
     * that. A shutdown hook still runs on exit, so it reports for the run in
     * flight, if any. Best effort: the JVM is going away.
     */
    private static void installExitReporter() {
        try {
            Runtime.getRuntime().addShutdownHook(new Thread(new Runnable() {
                @Override
                public void run() {
                    Map<String, String> staged = activeStaged;
                    if (staged != null) reportWorkspace(staged);
                }
            }, "warsha-files"));
        } catch (Throwable ignored) {
            // Only the System.exit case loses its files.
        }
    }

    private static String kindOf(String command) {
        int tab = command.indexOf('\t');
        String kind = tab > 0 ? command.substring(0, tab) : command;
        if (kind.equals("launch")) return "run";
        return kind.equals("warm") || kind.equals("prebuild") ? kind : "compile";
    }
}
