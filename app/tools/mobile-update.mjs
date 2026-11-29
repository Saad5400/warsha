// Prepare a signed maintenance update locally. Publishing the archive and then its manifest
// are separate operations so a normal website deploy never promotes unreviewed mobile code.
import { createCipheriv, createHash, createPrivateKey, createPublicKey, privateEncrypt, randomBytes, sign } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { zipSync } from 'fflate'

const [baseline, output, platform, shell, build, sequenceText] = process.argv.slice(2)
const sequence = Number(sequenceText)
if (!baseline || !output || !['ios', 'android', 'both'].includes(platform) || !/^\d+(\.\d+){0,2}$/.test(shell) ||
    !/^\d+$/.test(build) || !Number.isSafeInteger(sequence) || sequence < 1 || !process.env.WARSHA_UPDATE_PRIVATE_KEY) {
  throw new Error('Set WARSHA_UPDATE_PRIVATE_KEY and run npm run mobile:update -- BASELINE OUTPUT ios|android|both STORE_VERSION BUILD POSITIVE_SEQUENCE')
}
if (existsSync(output)) throw new Error('Choose a new output directory')
const fresh = resolve(import.meta.dirname, '../dist-native')
const readBuild = (dir) => JSON.parse(readFileSync(join(dir, 'mobile-build.json'), 'utf8'))
const base = readBuild(baseline)
const patch = readBuild(fresh)
if (!base.contract || base.contract !== patch.contract) throw new Error('Native contract changed; use a store build.')
const key = createPrivateKey(readFileSync(process.env.WARSHA_UPDATE_PRIVATE_KEY))
const pem = createPublicKey(key).export({type: 'pkcs1', format: 'pem'})
if (pem.trim() !== readFileSync(resolve(import.meta.dirname, '../mobile/update-public.pem'), 'utf8').trim()) {
  throw new Error('Signing key does not match the key pinned in Warsha')
}

function* files(dir, prefix = '') {
  for (const item of readdirSync(join(dir, prefix), {withFileTypes: true})) {
    const name = prefix + item.name
    if (item.isDirectory()) yield* files(dir, name + '/')
    else if (item.isFile()) yield name
  }
}
const eligible = (name) => name === 'index.html' || name === 'privacy.html' ||
  (name.startsWith('assets/') && /\.(css|js)$/.test(name)) || (name.startsWith('tutorials/') && /\.(png|webp|jpg|json)$/.test(name))
const contents = Object.create(null)
for (const name of files(fresh)) {
  if (eligible(name)) contents[name] = readFileSync(join(fresh, name))
  else if (name.startsWith('assets/') && (!existsSync(join(baseline, name)) ||
      !readFileSync(join(fresh, name)).equals(readFileSync(join(baseline, name))))) {
    throw new Error('New bundled binary needs a store release: ' + name)
  }
}
const sha = (data) => createHash('sha256').update(data).digest()
const revision = patch.revision
contents['mobile-build.json'] = Buffer.from(JSON.stringify({revision, contract: base.contract}))
const zip = zipSync(contents, {level: 6})
const iv = randomBytes(16)
const aes = randomBytes(16)
const cipher = createCipheriv('aes-128-cbc', aes, iv)
const encrypted = Buffer.concat([cipher.update(zip), cipher.final()])
const archive = sha(encrypted).toString('hex')
// Capgo v2 protocol: RSA-2048 PKCS#1 type-1 blocks for the AES key and plaintext checksum.
const checksum = privateEncrypt(key, sha(zip)).toString('hex')
const sessionKey = iv.toString('base64') + ':' + privateEncrypt(key, aes).toString('base64')
const dir = join(output, 'mobile-updates', shell, build)
mkdirSync(dir, {recursive: true})
writeFileSync(join(output, 'warsha-web.zip'), encrypted)
for (const os of platform === 'both' ? ['android', 'ios'] : [platform]) {
  const payload = Buffer.from(JSON.stringify({app: 'sa.sb.warsha', platform: os, shell, build, sequence, revision, contract: base.contract, archive, checksum, sessionKey}))
  writeFileSync(join(dir, os + '.json'), JSON.stringify({
    payload: payload.toString('base64'), signature: sign('RSA-SHA256', payload, key).toString('base64'),
  }) + '\n')
}
console.log('Prepared archive for GitHub release tag mobile-web-' + archive)
console.log('Publish warsha-web.zip first, then deploy the generated mobile-updates/ manifest(s) on the existing website.')
