package warsha.junit;

import java.lang.annotation.Annotation;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.function.Function;

import org.junit.jupiter.engine.JupiterTestEngine;
import org.junit.platform.engine.TestExecutionResult;
import org.junit.platform.engine.discovery.DiscoverySelectors;
import org.junit.platform.launcher.Launcher;
import org.junit.platform.launcher.LauncherDiscoveryRequest;
import org.junit.platform.launcher.TestExecutionListener;
import org.junit.platform.launcher.TestIdentifier;
import org.junit.platform.launcher.TestPlan;
import org.junit.platform.launcher.core.LauncherConfig;
import org.junit.platform.launcher.core.LauncherDiscoveryRequestBuilder;
import org.junit.platform.launcher.core.LauncherFactory;
import org.junit.vintage.engine.VintageTestEngine;

/**
 * Runs one test class on the JUnit Platform and reports it the way an IDE's
 * test runner does: a line per test as it finishes, the failure under it, a
 * summary at the end. Passes go to stdout; a failure, its detail and a failing
 * summary go to stderr, so the console draws them red.
 *
 * <pre>
 * CalculatorTest
 *   ✔ testAddPositiveNumbers()  4 ms
 *   ✘ testDivideNormally()  2 ms
 *       org.opentest4j.AssertionFailedError: expected: &lt;5&gt; but was: &lt;4&gt;
 *       	at CalculatorTest.testDivideNormally(CalculatorTest.java)
 *
 * Tests failed: 1, passed: 3 of 4 tests – 61 ms
 * </pre>
 *
 * Lives in its own jar (warsha-junit.jar), NOT in warsha-boot.jar: it is
 * compiled against JUnit, and it must be loaded by the same class loader as
 * JUnit and the student's test classes (Launcher builds that loader only for a
 * project that imports org.junit). Classes in the boot jar sit in the parent
 * loader, which cannot see JUnit -- so this class depends on nothing of
 * Warsha's: Launcher hands it a formatter for failures (bootstrap/Traces, which
 * knows the student's file names) and a sink for the machine-readable report
 * (Bridge.testReport). Output goes to System.out, which Server already points at
 * the console.
 *
 * Engines are registered by hand rather than through ServiceLoader: under
 * CheerpJ every class and every META-INF/services lookup costs real time, and
 * a class needs exactly one engine -- Jupiter for org.junit.jupiter.api.Test,
 * Vintage for JUnit 4's org.junit.Test.
 */
public final class Runner {

    private Runner() {
    }

    /**
     * Runs every test in `testClass`. Returns the number of tests that failed
     * (an aborted or failed container -- a constructor or @BeforeAll that threw
     * -- counts as one), so 0 means the class passed.
     */
    public static int run(Class<?> testClass, Function<Throwable, String> describe, Consumer<String> report) {
        boolean vintage = usesJUnit4(testClass);
        LauncherConfig config = LauncherConfig.builder()
                .enableTestEngineAutoRegistration(false)
                .enableLauncherSessionListenerAutoRegistration(false)
                .enableLauncherDiscoveryListenerAutoRegistration(false)
                .enablePostDiscoveryFilterAutoRegistration(false)
                .enableTestExecutionListenerAutoRegistration(false)
                .addTestEngines(vintage ? new VintageTestEngine() : new JupiterTestEngine())
                .build();
        LauncherDiscoveryRequest request = LauncherDiscoveryRequestBuilder.request()
                .selectors(DiscoverySelectors.selectClass(testClass))
                .configurationParameter("junit.jupiter.extensions.autodetection.enabled", "false")
                .build();

        Listener listener = new Listener(testClass, describe);
        Launcher launcher = LauncherFactory.create(config);
        launcher.execute(request, listener);
        listener.finish();
        try {
            report.accept(listener.json());
        } catch (Throwable ignored) {
            // The console already has the whole report.
        }
        return listener.failed;
    }

    private static boolean usesJUnit4(Class<?> testClass) {
        try {
            for (Method method : testClass.getMethods()) {
                for (Annotation annotation : method.getAnnotations()) {
                    if (annotation.annotationType().getName().equals("org.junit.Test")) return true;
                }
            }
        } catch (Throwable ignored) {
            // Jupiter, then.
        }
        return false;
    }

    /** One finished test, for the JSON report. */
    private static final class Outcome {
        final String name;
        final String status;
        final long ms;
        final String message;

        Outcome(String name, String status, long ms, String message) {
            this.name = name;
            this.status = status;
            this.ms = ms;
            this.message = message;
        }
    }

    private static final class Listener implements TestExecutionListener {
        private final Class<?> testClass;
        private final Function<Throwable, String> describe;
        private final java.util.Map<String, Long> started = new java.util.HashMap<String, Long>();
        private final List<Outcome> outcomes = new ArrayList<Outcome>();
        private final long begun = System.currentTimeMillis();
        private long elapsed;
        int passed;
        int failed;
        int skipped;

        Listener(Class<?> testClass, Function<Throwable, String> describe) {
            this.testClass = testClass;
            this.describe = describe;
        }

        @Override
        public void testPlanExecutionStarted(TestPlan plan) {
            System.out.println(testClass.getSimpleName());
            System.out.flush();
        }

        @Override
        public void executionStarted(TestIdentifier id) {
            started.put(id.getUniqueId(), System.currentTimeMillis());
        }

        @Override
        public void executionSkipped(TestIdentifier id, String reason) {
            if (!id.isTest()) return;
            skipped++;
            String why = reason == null || reason.isEmpty() ? "" : "  " + reason;
            System.out.println("  ↷ " + id.getDisplayName() + "  skipped" + why);
            System.out.flush();
            outcomes.add(new Outcome(id.getDisplayName(), "skipped", 0, reason));
        }

        @Override
        public void executionFinished(TestIdentifier id, TestExecutionResult result) {
            Long start = started.remove(id.getUniqueId());
            long ms = start == null ? 0 : System.currentTimeMillis() - start;
            TestExecutionResult.Status status = result.getStatus();
            Optional<Throwable> thrown = result.getThrowable();

            if (!id.isTest()) {
                // A class (or the engine) that failed around its tests: a
                // constructor, a field initialiser or @BeforeAll threw.
                if (status != TestExecutionResult.Status.SUCCESSFUL && id.getParentId().isPresent()) {
                    failed++;
                    String detail = thrown.isPresent() ? describe.apply(thrown.get()) : status.toString();
                    System.out.flush();
                    System.err.println("  ✘ " + id.getDisplayName() + "  could not run");
                    System.err.print(indent(detail));
                    System.err.flush();
                    outcomes.add(new Outcome(id.getDisplayName(), "failed", ms, firstLine(detail)));
                }
                return;
            }

            if (status == TestExecutionResult.Status.SUCCESSFUL) {
                passed++;
                System.out.println("  ✔ " + id.getDisplayName() + "  " + ms + " ms");
                outcomes.add(new Outcome(id.getDisplayName(), "passed", ms, null));
            } else if (status == TestExecutionResult.Status.ABORTED) {
                // An assumption that did not hold: not a failure, as in any IDE.
                skipped++;
                String why = thrown.isPresent() && thrown.get().getMessage() != null ? "  " + thrown.get().getMessage() : "";
                System.out.println("  ↷ " + id.getDisplayName() + "  skipped" + why);
                outcomes.add(new Outcome(id.getDisplayName(), "skipped", ms, why.trim()));
            } else {
                failed++;
                String detail = thrown.isPresent() ? describe.apply(thrown.get()) : "failed\n";
                System.out.flush();
                System.err.println("  ✘ " + id.getDisplayName() + "  " + ms + " ms");
                System.err.print(indent(detail));
                System.err.flush();
                outcomes.add(new Outcome(id.getDisplayName(), "failed", ms, firstLine(detail)));
            }
            System.out.flush();
        }

        void finish() {
            elapsed = System.currentTimeMillis() - begun;
            int total = passed + failed + skipped;
            StringBuilder line = new StringBuilder("\n");
            if (total == 0) {
                line.append("No tests found in ").append(testClass.getSimpleName())
                        .append(" -- a test method needs @Test");
            } else if (failed == 0) {
                line.append("Tests passed: ").append(passed).append(" of ").append(total)
                        .append(total == 1 ? " test" : " tests");
            } else {
                line.append("Tests failed: ").append(failed).append(", passed: ").append(passed)
                        .append(" of ").append(total).append(total == 1 ? " test" : " tests");
            }
            if (total > 0 && skipped > 0) line.append(" (").append(skipped).append(" skipped)");
            line.append(" – ").append(elapsed).append(" ms");
            // Red when anything failed, as the console's exit-code note expects.
            java.io.PrintStream to = failed == 0 && total > 0 ? System.out : System.err;
            System.out.flush();
            to.println(line);
            to.flush();
        }

        /** {"class":..,"passed":n,"failed":n,"skipped":n,"ms":n,"tests":[{"name","status","ms","message"}]} */
        String json() {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"class\":").append(quote(testClass.getName()))
              .append(",\"passed\":").append(passed)
              .append(",\"failed\":").append(failed)
              .append(",\"skipped\":").append(skipped)
              .append(",\"ms\":").append(elapsed)
              .append(",\"tests\":[");
            for (int i = 0; i < outcomes.size(); i++) {
                Outcome o = outcomes.get(i);
                if (i > 0) sb.append(',');
                sb.append("{\"name\":").append(quote(o.name))
                  .append(",\"status\":").append(quote(o.status))
                  .append(",\"ms\":").append(o.ms);
                if (o.message != null) sb.append(",\"message\":").append(quote(o.message));
                sb.append('}');
            }
            return sb.append("]}").toString();
        }
    }

    private static String indent(String text) {
        StringBuilder sb = new StringBuilder();
        for (String line : text.split("\n", -1)) {
            if (line.isEmpty()) continue;
            sb.append("      ").append(line).append('\n');
        }
        return sb.toString();
    }

    private static String firstLine(String text) {
        int nl = text.indexOf('\n');
        return (nl < 0 ? text : text.substring(0, nl)).trim();
    }

    private static String quote(String s) {
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        return sb.append('"').toString();
    }
}
