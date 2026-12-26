#!/usr/bin/env bash
# Fetch the in-browser Java compiler. NEVER committed (*.jar is gitignored
# repo-wide) -- this script is the provenance record, and it is what CI runs.
#
# ECJ = Eclipse Compiler for Java, the batch compiler from Eclipse JDT.
#   licence : EPL-2.0 (redistributable; see about.html inside the jar)
#   origin  : Maven Central, org.eclipse.jdt:ecj
#   version : 3.46.0 -- PINNED, and not only for reproducibility. On a modular
#             runtime ECJ cannot find the platform classes by itself under
#             CheerpJ, and warsha.Platform works around that by seeding
#             JRTUtil.JRT_FILE_SYSTEMS, a private static field that exists in
#             the 3.4x series but NOT in, say, 3.33. Moving this pin means
#             re-reading Platform.java and re-running tools/qa's java suite.
#   size    : 3.4 MB, vs 18.3 MB for a JDK tools.jar
#
# Deliberately NOT used: javac. CheerpJ ships a JRE, not a JDK -- there is no
# jdk.compiler module in the image at all (com.sun.tools.javac.Main is absent
# and ToolProvider.getSystemJavaCompiler() returns null), so an in-browser
# javac is not an option on any runtime version.
#
# JUnit = the JUnit 5 platform, Jupiter and Vintage engines in ONE jar
# (junit-platform-console-standalone), which is what a test class compiles and
# runs against -- @Test, assertEquals, assertThrows. Fetched alongside ECJ.
#   licence : EPL-2.0 (redistributable; see META-INF/LICENSE-*.md inside the jar)
#   origin  : Maven Central, org.junit.platform:junit-platform-console-standalone
#   version : 1.11.4 -- the version catodemy's video studio runs its tests with
#   size    : 2.8 MB, read by CheerpJ in byte ranges and ONLY by a project that
#             imports org.junit (bootstrap/Build.java, bootstrap/Launcher.java)
#
# java-compiler.bin, java-compiler-more.bin = the same ECJ 3.46.0 as WebAssembly,
# with the class declarations of OpenJDK 17: what the page normally compiles with
# (ecj.jar, inside CheerpJ, is the spare).
#   licence : EPL-2.0 (ECJ), Apache-2.0 (TeaVM's runtime), GPL-2.0 with the
#             Classpath Exception (the declarations)
#   origin  : built from source by compiler/build.sh, kept on the `engines` branch
#
# Usage:  ./fetch-compiler.sh [destination-dir]
#
#   no argument   -> runtimes/java/ecj.jar + junit.jar     (the harness web root)
#   app/public    -> app/public/ecj.jar + junit.jar        (what the app build wants)
#
# The jar must end up at the DEPLOYED SITE ROOT, because CheerpJ's /app/ mount
# maps to the web server root, not to the page's directory. See INTEGRATION.md.
set -euo pipefail

# macOS ships shasum, Linux ships sha256sum.
sha=(sha256sum)
command -v sha256sum >/dev/null || sha=(shasum -a 256)

here="$(cd "$(dirname "$0")" && pwd)"
dest_dir="${1:-$here}"
mkdir -p "$dest_dir"
dest_dir="$(cd "$dest_dir" && pwd)"

# fetch <file name> <sha256> <url> <what>
fetch() {
  local DEST="$dest_dir/$1" SHA256="$2" URL="$3"
  # The worker prefers a CDN copy it checks against its own pin (MIRRORED).
  grep -q "$SHA256" "$here/src/jvm.worker.js" || {
    echo "$1: jvm.worker.js pins another version of it; update MIRRORED there and the engines branch" >&2
    exit 1
  }
  if [ -f "$DEST" ] && [ "$("${sha[@]}" "$DEST" | cut -d' ' -f1)" = "$SHA256" ]; then
    echo "$1 already present and verified: $DEST"
    return 0
  fi
  echo "fetching $4"
  curl -fsSL --max-time 300 "$URL" -o "$DEST"
  local got
  got="$("${sha[@]}" "$DEST" | cut -d' ' -f1)"
  if [ "$got" != "$SHA256" ]; then
    echo "CHECKSUM MISMATCH for $1" >&2
    echo "  expected $SHA256" >&2
    echo "  got      $got" >&2
    rm -f "$DEST"
    exit 1
  fi
  echo "sha256 : $got (verified)"
  echo "wrote  : $DEST ($(wc -c < "$DEST") bytes)"
}

VERSION="3.46.0"
# Verified digest of the artifact this runtime was tested against.
# Maven Central also publishes ecj-3.46.0.jar.sha1 = e962128cf16c864b61633b5a1c75709b0ba2f017
fetch ecj.jar "d0d43f8e2d7003e5efed612e2cbb5f01870043397d8f1bbe536fd9128f4fcbf7" \
  "https://repo1.maven.org/maven2/org/eclipse/jdt/ecj/${VERSION}/ecj-${VERSION}.jar" \
  "ECJ ${VERSION} (EPL-2.0)"

JUNIT_VERSION="1.11.4"
# Maven Central also publishes the .jar.sha1 = 44650aaff63a4dbb63cb0bf0f3725a4eb9406da1
fetch junit.jar "b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc" \
  "https://repo1.maven.org/maven2/org/junit/platform/junit-platform-console-standalone/${JUNIT_VERSION}/junit-platform-console-standalone-${JUNIT_VERSION}.jar" \
  "JUnit platform console standalone ${JUNIT_VERSION} (EPL-2.0)"

# From where the worker gets them, so there is one pin to move.
mirror() { # <file name on the engines branch>
  sed -n "s/^const MIRROR_BASE = '\(.*\)'$/\1/p; s/^ *name: '\([0-9a-f]*\/java\/$1\)'.*/\1/p" "$here/src/jvm.worker.js" | tr -d '\n'
}
fetch java-compiler.bin "3466a6121032efa5777559f01ef295c64ece00a2f37352248b94201f3522f64c" \
  "$(mirror java-compiler-1.bin)" "the WebAssembly compiler (ECJ ${VERSION})"
fetch java-compiler-more.bin "e40276073d93bb945219c77b726cdfc59fdbe871b1ad0c0bd618281336b313c6" \
  "$(mirror java-compiler-more-1.bin)" "the other platform declarations (OpenJDK 17)"

echo
echo "Deployment: these jars are fetched at BUILD time and deployed as static"
echo "assets at the SITE ROOT, so CheerpJ can read them as /app/ecj.jar and"
echo "/app/junit.jar. EPL-2.0 obligations: keep the licence notices, state that"
echo "the files are unmodified, and link to the -sources.jar at the same Maven"
echo "coordinates. See docs/legal/THIRD-PARTY.md."
