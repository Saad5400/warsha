/* Packs the compiler for the browser: node bundle.mjs <build dir>
 *
 * java-compiler.bin       gzip of: int32 length + the TeaVM loader (JavaScript),
 *                         int32 length + ecj.wasm, then the java.base platform pack
 * java-compiler-more.bin  gzip of the platform pack of every other module
 *
 * One file, so that a first Run waits for one download, checked by one hash. */
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const build = process.argv[2]
const read = (path) => readFileSync(`${build}/${path}`)
const sized = (body) => {
  const length = Buffer.alloc(4)
  length.writeInt32BE(body.length)
  return [length, body]
}
const wasm = 'generated/teavm/wasm-gc/ecj.wasm'
const files = {
  'java-compiler.bin': gzipSync(
    Buffer.concat([...sized(read(wasm + '-runtime.js')), ...sized(read(wasm)), gunzipSync(read('packs/base.bin.gz'))]),
    { level: 9 },
  ),
  'java-compiler-more.bin': gzipSync(gunzipSync(read('packs/more.bin.gz')), { level: 9 }),
}
for (const [name, body] of Object.entries(files)) {
  writeFileSync(`${build}/${name}`, body)
  console.log(name, body.length, createHash('sha256').update(body).digest('hex'))
}
