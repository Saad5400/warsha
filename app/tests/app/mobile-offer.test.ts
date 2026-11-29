import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { verifyMobileOffer } from '../../src/mobileOffer'

test('only the signed offer for this publisher, shell, build, platform and native contract can be queued', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const key = publicKey.export({format: 'jwk'})
  const offer = { app: 'sa.sb.warsha', platform: 'android', shell: '1.0', build: '1', sequence: 1,
    contract: 'c'.repeat(64), revision: 'a'.repeat(64), archive: 'b'.repeat(64), checksum: '1'.repeat(512), sessionKey: 'fixture' }
  const payload = Buffer.from(JSON.stringify(offer))
  const signed = { payload: payload.toString('base64'), signature: sign('RSA-SHA256', payload, privateKey).toString('base64') }
  const check = (data = signed, platform = 'android', build = '1', contract = offer.contract) =>
    verifyMobileOffer(key, data, platform, '1.0', build, contract)
  assert.deepEqual(await check(), offer)
  assert.equal(await check(signed, 'ios'), null)
  assert.equal(await check(signed, 'android', '2'), null)
  assert.equal(await check(signed, 'android', '1', 'another-contract'), null)
  const modified = Buffer.from(JSON.stringify({...offer, revision: '9'.repeat(64)})).toString('base64')
  assert.equal(await check({...signed, payload: modified}), null)
})
