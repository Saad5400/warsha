import { javaLanguage as stockJavaLanguage } from '@codemirror/lang-java'
import { LanguageSupport, type LRLanguage } from '@codemirror/language'
import { ExternalTokenizer, type InputStream, type LRParser, type Stack } from '@lezer/lr'

/**
 * Java for the editor and the read-only highlighter: @codemirror/lang-java's
 * language (its indent, fold and highlight props), with one tokenizer fix over
 * the @lezer/java 1.2.x grammar.
 *
 * Why 1.2.x at all: 1.1.3 put an error node on every class literal
 * (`assertThrows(ArithmeticException.class, () -> …)` in a JUnit test), and on
 * switch expressions, records, sealed types and instanceof patterns — all valid
 * Java 17 that compiles and runs.
 *
 * Why the fix: since 1.2.0 (switch expressions) the grammar's `>` and `>>`
 * tokens share a token group, so the longer `>>` always wins — even where it can
 * only close two type-argument lists. `Map<String, List<Integer>> m`,
 * `List<Class<?>>`, `<T extends Comparable<T>>` and a record component of a
 * nested generic type all got a false syntax error. The tokenizer below hands
 * back a single `>` exactly when the parse state can close a type-argument list
 * and cannot take a shift operator; everywhere else (`a >> 2`, `x >>>= 1`,
 * `i < n >> 1`) the grammar's own tokens stand. Checked against the grammar's
 * own test suite (unchanged) and 1.1.3's trees for nested-generic code
 * (identical).
 */

/** Term ids in @lezer/java 1.2.4's parse tables (package-lock pins it):
 *  the anonymous `>` that closes `TypeArguments`, and the `BitOp` token for
 *  `<<` / `>>` / `>>>`. A grammar bump that moves them fails the self-check
 *  below (and tests/editor/javaGrammar.test.ts), not silently. */
const CLOSE_TYPE_ARGS = 266
const SHIFT_OP = 70
const GT = 62 // '>'

/** Wraps each of the grammar's tokenizers; the wrapper only ever speaks at `>>`. */
function splitNestedTypeArgClose(stock: LRParser) {
  // `tokenizers` and their `token` method are not in the public typings, but
  // `configure({ tokenizers })` maps over every entry, the grammar's own token
  // groups included.
  type Tokenizer = ExternalTokenizer & { token(input: InputStream, stack: Stack): void }
  const groups = (stock as unknown as { tokenizers: Tokenizer[] }).tokenizers
  return groups.map((group) => ({
    from: group,
    to: new ExternalTokenizer(
      (input, stack) => {
        if (input.next === GT && input.peek(1) === GT && stack.canShift(CLOSE_TYPE_ARGS) && !stack.canShift(SHIFT_OP)) {
          input.acceptToken(CLOSE_TYPE_ARGS, 1)
          return
        }
        group.token(input, stack)
      },
      // Its answer depends on the parse state, not just the position.
      { contextual: true },
    ),
  }))
}

function parsesClean(parser: LRParser, src: string): boolean {
  let clean = true
  parser.parse(src).iterate({
    enter: (n) => {
      if (n.type.isError) clean = false
      return clean
    },
  })
  return clean
}

/** The patched language, or the stock one if the fix no longer fits the grammar
 *  (a bump that renumbered the terms) — never a worse parser than upstream's. */
function build(): LRLanguage {
  const tokenizers = splitNestedTypeArgClose(stockJavaLanguage.parser)
  const probe = stockJavaLanguage.parser.configure({ tokenizers })
  if (!parsesClean(probe, 'class T { Map<String, List<Integer>> m; void f() { m = a >> 2 >>> b; } }')) {
    console.warn('[warsha] the Java nested-generics fix does not fit this @lezer/java; using the stock parser')
    return stockJavaLanguage
  }
  return stockJavaLanguage.configure({ tokenizers })
}

export const javaLanguage: LRLanguage = build()

/** Drop-in for lang-java's `java()`. */
export function java(): LanguageSupport {
  return new LanguageSupport(javaLanguage)
}
