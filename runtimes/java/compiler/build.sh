#!/usr/bin/env bash
# Builds java-compiler.bin and java-compiler-more.bin: ECJ as WebAssembly (GC),
# with the declarations of the Java 17 platform. See README.md.
#
# Not part of the app's build: that downloads the result, pinned by hash
# (../fetch-compiler.sh). Run this to change the compiler, then publish.
#
# Usage:  JAVA_HOME=<a JDK 17> ./build.sh [--check corpus-dir...]
#
#   --check   also compile every project in the given directories with ECJ itself
#             and with this port, and fail on any difference (CompareWithBatch)
set -euo pipefail
cd "$(dirname "$0")"
sha=(sha256sum)
command -v sha256sum >/dev/null || sha=(shasum -a 256)
bin="${JAVA_HOME:?set JAVA_HOME to a JDK 17}/bin"
"$bin/java" -version 2>&1 | grep -q '"17\.' || { echo "JAVA_HOME must be a JDK 17: the platform declarations are read out of it" >&2; exit 1; }

fetch() { # <file> <sha256> <Maven Central path>
  [ -f "build/$1" ] || curl -fsSL --max-time 300 "https://repo1.maven.org/maven2/$3" -o "build/$1"
  [ "$("${sha[@]}" "build/$1" | cut -d' ' -f1)" = "$2" ] || { echo "$1: checksum mismatch" >&2; rm -f "build/$1"; exit 1; }
}
rm -rf build/ecj build/gen build/packs build/tools
mkdir -p build/ecj build/gen build/packs build/tools
fetch ecj.jar d0d43f8e2d7003e5efed612e2cbb5f01870043397d8f1bbe536fd9128f4fcbf7 org/eclipse/jdt/ecj/3.46.0/ecj-3.46.0.jar
fetch asm.jar 876eab6a83daecad5ca67eb9fcabb063c97b5aeb8cf1fca7a989ecde17522051 org/ow2/asm/asm/9.8/asm-9.8.jar

echo "==> compiler options and platform packs"
"$bin/javac" -nowarn -cp build/ecj.jar:build/asm.jar -d build/tools src/tools/java/warsha/tools/{WriteOptions,PackPlatform}.java
"$bin/java" -cp build/tools:build/ecj.jar warsha.tools.WriteOptions build/gen
"$bin/java" -cp build/tools:build/asm.jar warsha.tools.PackPlatform build/packs cheerpj-modules.txt

if [ "${1:-}" = --check ]; then
  shift
  echo "==> comparing with ECJ's own batch compiler"
  "$bin/javac" -nowarn -cp build/ecj.jar -d build/tools src/main/java/warsha/ecj/{PackEnvironment,WarshaEcj}.java \
    build/gen/warsha/ecj/Options.java src/tools/java/warsha/tools/CompareWithBatch.java
  "$bin/java" -cp build/tools:build/ecj.jar warsha.tools.CompareWithBatch build/packs "${JUNIT_JAR:+junit=$JUNIT_JAR}" "$@"
fi

echo "==> ecj.wasm"
# What src/main replaces, or nothing reaches (javax.tools, annotation processors).
(cd build/ecj && "$bin/jar" xf ../ecj.jar)
rm -rf build/ecj/META-INF build/ecj/org/eclipse/jdt/internal/compiler/{tool,apt} \
  build/ecj/org/eclipse/jdt/internal/compiler/{ReadManager,ProcessTaskManager}*.class
../../../app/android/gradlew -p . --console=plain -q buildWasmGC

echo "==> bundle"
node bundle.mjs build
