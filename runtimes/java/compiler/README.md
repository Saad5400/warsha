# The Java compiler, as WebAssembly

ECJ inside CheerpJ needs ~11 s before its first class file: CheerpJ has to load and
translate thousands of compiler classes. This directory builds the same ECJ 3.46.0 into
WebAssembly (GC) with [TeaVM](https://teavm.org). It starts in ~0.5 s, compiles in
milliseconds, and runs in a second worker while the JVM boots.

    JAVA_HOME=<JDK 17> ./build.sh                                  # ~1 minute
    JAVA_HOME=<JDK 17> JUNIT_JAR=… ./build.sh --check <projects>…  # and compare with ECJ

Output, in `build/` (the same bytes every time, given the same JDK 17 build):

| File | Holds |
|---|---|
| `java-compiler.bin` | TeaVM's loader, the compiler, the declarations of `java.base` and `java.logging` |
| `java-compiler-more.bin` | the declarations of the other modules CheerpJ has; fetched only when a program names one of their packages |

## How it differs from ECJ

ECJ's own compiler is untouched; what surrounds it is not:

- `src/main/java/warsha/ecj/` replaces its batch front end: sources come from memory, and
  the platform from a pack of class declarations (`PackEnvironment`) instead of a JDK.
- `src/main/java/org/eclipse/…` are stand-ins for ECJ classes that use threads or files.
- `src/plugin/` redirects or empties calls that TeaVM's class library lacks, at build time.
- `src/tools/` writes the packs, the options the batch compiler would use, and compares.

The result must be **byte for byte** what `ecj.jar` gives, class files and messages alike:
a project may be compiled by either. `--check` proves it for a directory of projects.

## When it is not used

`ecj.jar` in the JVM (`../src/bootstrap/Build.java`) compiles instead when the browser has
no WebAssembly GC, the project has a `module-info.java`, or this compiler cannot be loaded
or fails.

## Publishing a change

1. `./build.sh --check …`, then add the files to the `engines` branch under **new** names
   (`java-compiler-2.bin`): deployed versions still read the old ones.
2. Put its commit, name and hash in `MIRRORED` (`../src/jvm.worker.js`) and
   `../fetch-compiler.sh`.
3. Run the Java suites in `tools/qa`.

ECJ and the declarations have to match what runs them: update `ecj.jar`, this build and
`cheerpj-modules.txt` together. Licences: `docs/legal/THIRD-PARTY.md`.
