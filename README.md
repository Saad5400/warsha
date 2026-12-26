# Engine files served to Warsha through jsDelivr

This branch shares no history with `main`. It only holds third-party engine files that
[Warsha](https://warsha.sb.sa) downloads in the browser, so that a CDN with servers near
students can deliver them. `.bin` is only a name the CDN accepts. The files are
**unmodified**, except `java/java-compiler-*`, which Warsha builds. The app pins the exact commit and checks every file's SHA-256.

| Files | What | Origin | Licence | Source |
|---|---|---|---|---|
| `java/ecj-3.46.0.bin` | Eclipse Compiler for Java 3.46.0 (`.jar`) | Maven Central, `org.eclipse.jdt:ecj:3.46.0` | EPL-2.0 | https://repo1.maven.org/maven2/org/eclipse/jdt/ecj/3.46.0/ecj-3.46.0-sources.jar |
| `java/junit-platform-console-standalone-1.11.4.bin` | JUnit 5 console 1.11.4 (`.jar`) | Maven Central, `org.junit.platform:junit-platform-console-standalone:1.11.4` | EPL-2.0 (bundled parts: see `META-INF` in the jar) | https://github.com/junit-team/junit5/tree/r5.11.4 |
| `java/java-compiler-1.bin`, `java/java-compiler-more-1.bin` (gzip) | **Modified** ECJ 3.46.0 compiled to WebAssembly with TeaVM 0.17.1, and the class declarations (no code) of OpenJDK 17.0.20 | Built by [`runtimes/java/compiler/build.sh`](https://github.com/Saad5400/warsha/tree/main/runtimes/java/compiler) on `main`, which holds every change | ECJ: EPL-2.0. TeaVM's class library: Apache-2.0. Declarations: GPL-2.0 with the Classpath Exception. See `licenses/` | ECJ: as above, plus the build directory. https://github.com/konsoletyper/teavm/tree/0.17.1, https://github.com/adoptium/jdk17u/tree/jdk-17.0.20%2B8 |
| `clang/clang-16.gz.NN.bin` | The `clang/clang` 0.160000.1 Wasmer package (Clang 16, wasm-ld, WASI sysroot), gzipped and cut into 4 MiB parts | https://cdn.wasmer.io/webcimages/c127b7bfc0041d02c94045f40be7fb4b3eeb98cede25fad96261b7b90a82f405.webc | Apache-2.0 WITH LLVM-exception; wasi-libc and musl: see `licenses/` | https://github.com/llvm/llvm-project, https://github.com/WebAssembly/wasi-libc |

CheerpJ is not here and must never be: its free licence forbids redistribution.

Rebuild the clang parts (byte-identical content after `gunzip`):

    gzip -9 -n -c c127b7bf….webc | split -b 4194304 -d -a 2 --additional-suffix=.bin - clang/clang-16.gz.
    cat clang/*.bin | gunzip | sha256sum   # c127b7bf…

To update a file: add the new one in a new commit here, then change the commit and the
SHA-256 in the runtime worker on `main`. Never rewrite this branch: deployed versions
of the app point at its commits.
