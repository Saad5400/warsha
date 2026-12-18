import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

import org.junit.jupiter.api.Test;

/**
 * Offline check of src/junit/Runner.java on a desktop JVM (validate.sh): the
 * counts it returns, the IDE-style lines it prints (passes on stdout, failures
 * on stderr) and its JSON report. Bridge and CheerpJ are not involved -- the
 * runner was written to depend on neither.
 */
public class JUnitRunnerSelfTest {

    public static class Passing {
        @Test
        public void adds() {
            assertEquals(4, 2 + 2);
        }

        @Test
        public void throwsOnDivideByZero() {
            int zero = 0;
            assertThrows(ArithmeticException.class, () -> System.out.println(1 / zero));
        }

        @Test
        public void isTrue() {
            assertTrue("abc".startsWith("a"));
        }
    }

    public static class Failing {
        @Test
        public void wrongSum() {
            assertEquals(5, 2 + 2);
        }

        @Test
        public void fine() {
            assertEquals(1, 1);
        }
    }

    public static class Vintage {
        @org.junit.Test
        public void junit4Style() {
            org.junit.Assert.assertEquals(3, 1 + 2);
        }
    }

    private static int checks = 0;

    private static void expect(boolean ok, String what) {
        checks++;
        if (!ok) throw new AssertionError("FAILED: " + what);
        System.out.println("ok   " + what);
    }

    private static final class Captured {
        int failed;
        String out;
        String err;
        String json;
    }

    private static Captured run(Class<?> c) {
        PrintStream out = System.out;
        PrintStream err = System.err;
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        ByteArrayOutputStream e = new ByteArrayOutputStream();
        Captured r = new Captured();
        final String[] json = new String[1];
        try {
            System.setOut(new PrintStream(o, true, StandardCharsets.UTF_8));
            System.setErr(new PrintStream(e, true, StandardCharsets.UTF_8));
            r.failed = warsha.junit.Runner.run(c, t -> t + "\n", j -> json[0] = j);
        } finally {
            System.setOut(out);
            System.setErr(err);
        }
        r.out = o.toString(StandardCharsets.UTF_8);
        r.err = e.toString(StandardCharsets.UTF_8);
        r.json = json[0];
        return r;
    }

    public static void main(String[] args) {
        Captured pass = run(Passing.class);
        expect(pass.failed == 0, "a passing class reports 0 failures");
        expect(pass.out.contains("✔ adds()") && pass.out.contains("✔ throwsOnDivideByZero()"), "a ✔ line per passing test on stdout");
        expect(pass.out.contains("Tests passed: 3 of 3 tests"), "passing summary on stdout");
        expect(pass.err.isEmpty(), "nothing on stderr when everything passes");
        expect(pass.json != null && pass.json.contains("\"passed\":3") && pass.json.contains("\"failed\":0"), "JSON report counts");

        Captured fail = run(Failing.class);
        expect(fail.failed == 1, "a failing class reports its failure count");
        expect(fail.err.contains("✘ wrongSum()") && fail.err.contains("expected: <5> but was: <4>"), "the ✘ line and the assertion message on stderr");
        expect(fail.out.contains("✔ fine()"), "the passing test of a failing class on stdout");
        expect(fail.err.contains("Tests failed: 1, passed: 1 of 2 tests"), "failing summary on stderr");
        expect(fail.json.contains("\"status\":\"failed\"") && fail.json.contains("expected: <5> but was: <4>"), "JSON carries the failure message");

        Captured vintage = run(Vintage.class);
        expect(vintage.failed == 0 && vintage.out.contains("✔ junit4Style"), "a JUnit 4 @org.junit.Test runs on the Vintage engine");

        System.out.println("\n" + checks + "/" + checks + " junit runner checks passed");
    }
}
