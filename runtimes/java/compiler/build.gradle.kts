// ECJ compiled to WebAssembly (TeaVM). build.sh runs this; see README.md.
import org.teavm.gradle.api.OptimizationLevel

plugins {
    java
    id("org.teavm") version "0.17.1"
}

repositories { mavenCentral() }

val work = layout.buildDirectory

// Build-time helpers of the WebAssembly compiler; not part of ecj.wasm.
sourceSets.create("plugin")

sourceSets.main { java.srcDir(work.dir("gen")) }

dependencies {
    implementation(files(work.dir("ecj")))
    runtimeOnly(sourceSets["plugin"].output)
    implementation(teavm.libs.jso)
    implementation(teavm.libs.jsoApis)
    "pluginImplementation"("org.teavm:teavm-classlib:0.17.1")
    "pluginImplementation"("org.teavm:teavm-core:0.17.1")
}

java { toolchain { languageVersion = JavaLanguageVersion.of(17) } }

teavm.wasmGC {
    mainClass = "warsha.ecj.WasmMain"
    targetFileName = "ecj.wasm"
    optimization = OptimizationLevel.AGGRESSIVE
    obfuscated = true
    modularRuntime = true
}
