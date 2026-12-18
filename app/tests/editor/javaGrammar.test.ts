/**
 * The Java grammar must not put a red line under valid Java (editor/javaLanguage.ts).
 * Each case here compiles with javac 17; the linter must report nothing for it.
 * Run with: `npm run test:editor`
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { java, javaLanguage } from '../../src/editor/javaLanguage.ts'
import { diagnostics } from '../../src/editor/lint.ts'

const lint = (doc: string) =>
  diagnostics(EditorState.create({ doc, extensions: [java()] }), 'java').map(
    (d) => `${d.severity} at ${d.from}: ${d.message} «${doc.slice(d.from, d.to)}»`,
  )
const clean = (doc: string) => assert.deepEqual(lint(doc), [], doc)
const inMain = (body: string) => `import java.util.*;\n\npublic class Main {\n  public static void main(String[] args) {\n${body}\n  }\n}\n`

test('class literals, and a lambda after one (a JUnit assertThrows)', () => {
  clean(inMain('    Object o = String.class;\n    int z = 1;'))
  clean(inMain('    Class<?> a = int.class, b = int[].class, c = Map.Entry.class;'))
  clean(`import static org.junit.jupiter.api.Assertions.*;
import org.junit.jupiter.api.Test;

class CalculatorTest {
  private final Calculator calc = new Calculator();

  @Test
  void divideByZeroThrows() {
    assertThrows(ArithmeticException.class, () -> calc.divide(5, 0));
    assertEquals(2, calc.divide(4, 2));
  }
}
`)
})

test('records, switch expressions, sealed types and patterns (Java 17)', () => {
  clean('public record Point(int x, int y) {\n  public Point {\n    if (x < 0) throw new IllegalArgumentException();\n  }\n}\n')
  clean(
    inMain(`    int day = 3;
    String kind = switch (day) {
      case 1, 7 -> "weekend";
      default -> {
        String s = "weekday";
        yield s;
      }
    };
    Object o = kind;
    if (o instanceof String s && !s.isEmpty()) System.out.println(s);`),
  )
  clean('sealed interface Shape permits Circle, Square {}\nfinal class Circle implements Shape {}\nnon-sealed class Square implements Shape {}\n')
})

test('nested generics close with >> and >>> (no false error from the 1.2 grammar)', () => {
  clean(
    inMain(`    Map<String, List<Integer>> byName = new HashMap<>();
    HashMap<String, ArrayList<String>> groups = new HashMap<String, ArrayList<String>>();
    List<Class<?>> types = new ArrayList<>();
    Map<String, Map<String, List<Integer>>> deep = new TreeMap<>();
    for (Map.Entry<String, List<Integer>> e : byName.entrySet()) System.out.println(e);
    List<? extends Comparable<? super Integer>> bounded = null;`),
  )
  clean('import java.util.*;\n\nclass Util {\n  static <T extends Comparable<T>> T max(List<T> xs) { return xs.get(0); }\n}\nrecord Index(Map<String, List<Integer>> pages) {}\n')
})

test('shift operators still parse as shifts', () => {
  clean(inMain('    int a = 64, n = 8;\n    int b = a >> 2;\n    int c = a >>> 1;\n    a >>= 1;\n    a >>>= 1;\n    boolean d = a < n >> 1;\n    boolean e = a > n && n < a;'))
  const tree = javaLanguage.parser.parse('class T { int f(int a) { return a >> 2 >>> 1; } }')
  const ops: string[] = []
  tree.iterate({ enter: (n) => void (n.name === 'BitOp' && ops.push(n.name)) })
  assert.equal(ops.length, 2)
})

test('still flags real syntax errors and keeps the string == rule', () => {
  assert.ok(lint(inMain('    int x = ;')).some((d) => d.startsWith('error')))
  assert.ok(lint(inMain('    Map<String, List<Integer> m = null;')).some((d) => d.startsWith('error')))
  const eq = lint(inMain('    String s = "a";\n    if (s == "yes") {}'))
  assert.equal(eq.length, 1)
  assert.ok(eq[0].startsWith('warning'), eq[0])
})
