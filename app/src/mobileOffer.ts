type Offer = { app: string; platform: string; shell: string; build: string; sequence: number;
  revision: string; contract: string; archive: string; checksum: string; sessionKey: string }

const hex = /^[0-9a-f]{64}$/
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

export async function verifyMobileOffer(keyData: JsonWebKey, envelope: { payload?: string; signature?: string }, platform: string, shell: string, build: string, contract: string): Promise<Offer | null> {
  if (typeof envelope?.payload !== 'string' || envelope.payload.length > 8192 ||
      typeof envelope.signature !== 'string' || envelope.signature.length !== 344) return null
  const key = await crypto.subtle.importKey('jwk', keyData,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const payload = bytes(envelope.payload)
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, bytes(envelope.signature), payload)) return null
  const o = JSON.parse(new TextDecoder().decode(payload)) as Offer
  return o.app === 'sa.sb.warsha' && o.platform === platform && o.shell === shell && o.build === build && o.contract === contract &&
    Number.isSafeInteger(o.sequence) && o.sequence > 0 && hex.test(o.revision) && hex.test(o.archive) &&
    /^[a-f0-9]{512}$/.test(o.checksum) && typeof o.sessionKey === 'string' ? o : null
}
