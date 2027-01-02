// node tests/cdp/webauthn.mjs out/blood-browser
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { withPage } from '../platform/browser.mjs';

const sha256 = data => createHash('sha256').update(data).digest();
const origin = 'https://login.example.co.uk';
const rpId = 'example.co.uk';

await withPage('data:text/html,initial', async ({ page, send, sessionId, event, until, log }) => {
  const auth = (method, params) => page('WebAuthn.' + method, params);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    });
    assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
    return result.value;
  };
  const { targetInfo: { targetId } } = await page('Target.getTargetInfo');
  const { sessionId: other } = await send('Target.attachToTarget', { targetId, flatten: true });
  const options = {
    protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    defaultBackupEligibility: true, defaultBackupState: true, hasLargeBlob: true,
  };
  await assert.rejects(auth('addVirtualAuthenticator', { options }));
  await auth('enable', { enableUI: false });
  const device = await auth('addVirtualAuthenticator', { options });
  const command = (method, params = {}) => auth(method, { ...device, ...params });
  const events = method => log.filter(e => e.method === 'WebAuthn.' + method);
  const credentials = async () => (await command('getCredentials')).credentials;

  // Fulfill locally while exercising the real HTTPS origin and navigation path.
  await page('Fetch.enable', { patterns: [{ urlPattern: origin + '/*' }] });
  const before = log.length;
  const navigation = page('Page.navigate', { url: origin + '/' });
  const { params: { requestId } } = await event('Fetch.requestPaused');
  await page('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
    body: Buffer.from('<title>Passkeys</title>').toString('base64'),
  });
  await navigation;
  await until((e, i) => i >= before && e.method === 'Page.loadEventFired' && e.sessionId === sessionId, 'HTTPS load');
  await page('Fetch.disable');
  assert.equal(await evaluate('location.origin'), origin);
  assert.equal(await evaluate('PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()'), true);
  assert.equal(await evaluate('PublicKeyCredential.isConditionalMediationAvailable()'), false);
  assert.equal((await evaluate('PublicKeyCredential.getClientCapabilities()')).userVerifyingPlatformAuthenticator, true);
  await evaluate(`
    var bytes = b => Array.from(new Uint8Array(b)), challenge = new Uint8Array([1, 2, 255]);
    var register = async alg => {
      const c = await navigator.credentials.create({publicKey:{
        rp:{id:'example.co.uk', name:'Example'}, user:{name:'alice', displayName:'Alice', id:new Uint8Array([255])},
        challenge, pubKeyCredParams:[{type:'public-key',alg}],
        authenticatorSelection:{residentKey:'required',userVerification:'required'}, extensions:{credProps:true}
      }});
      const r = c.response;
      return [c.id, c instanceof PublicKeyCredential, r instanceof AuthenticatorAttestationResponse,
        r.getPublicKeyAlgorithm(), r.getTransports(), c.getClientExtensionResults(), bytes(r.getPublicKey()),
        bytes(r.getAuthenticatorData()), bytes(r.attestationObject), bytes(r.clientDataJSON)];
    };
    var login = async (rpId='example.co.uk') => {
      const c = await navigator.credentials.get({publicKey:{rpId,challenge,userVerification:'required'}});
      const r = c.response;
      return [bytes(r.authenticatorData), bytes(r.clientDataJSON), bytes(r.signature), bytes(r.userHandle),
        c instanceof PublicKeyCredential && r instanceof AuthenticatorAssertionResponse, c.getClientExtensionResults()];
    };
    void 0
  `);
  assert.equal(await evaluate("login('co.uk').catch(e=>e.name)"), 'SecurityError');
  assert.equal(await evaluate("login('other.co.uk').catch(e=>e.name)"), 'SecurityError');

  for (const alg of [-7, -257]) {
    const [id, instance, response, algorithm, transports, extensions, spki, data, attestation, client] =
      await evaluate(`register(${alg})`);
    assert.ok(instance && response);
    assert.equal(algorithm, alg);
    assert.deepEqual(transports, ['internal']);
    assert.deepEqual(extensions, { credProps: { rk: true } });
    const key = createPublicKey({ key: Buffer.from(spki), type: 'spki', format: 'der' });
    assert.equal(key.asymmetricKeyType, alg === -7 ? 'ec' : 'rsa');
    const raw = Buffer.from(data);
    assert.deepEqual(raw.subarray(0, 32), sha256(rpId));
    assert.equal(raw[32], 0x5d);
    assert.equal(raw.subarray(55, 55 + raw.readUInt16BE(53)).toString('base64url'), id);
    // Compare the complete COSE key with the independently decoded SPKI.
    const jwk = key.export({ format: 'jwk' });
    const hex = s => Buffer.from(s, 'hex');
    const field = s => Buffer.from(s, 'base64url');
    const cose = alg === -7
      ? [hex('a5010203262001215820'), field(jwk.x), hex('225820'), field(jwk.y)]
      : [hex('a401030339010020590100'), field(jwk.n), hex('2143'), field(jwk.e)];
    assert.deepEqual(raw.subarray(55 + raw.readUInt16BE(53)), Buffer.concat(cose));
    const cbor = Buffer.from(attestation);
    const offset = cbor.indexOf('authData') + 8;
    const long = alg === -257;
    assert.equal(cbor[offset], long ? 0x59 : 0x58);
    assert.equal(long ? cbor.readUInt16BE(offset + 1) : cbor[offset + 1], raw.length);
    assert.deepEqual(cbor.subarray(offset + (long ? 3 : 2)), raw);
    assert.deepEqual(JSON.parse(Buffer.from(client)), { type: 'webauthn.create', challenge: 'AQL_', origin, crossOrigin: false });

    const [record] = await credentials();
    const ref = { credentialId: record.credentialId };
    assert.equal(Buffer.from(id, 'base64url').toString('base64'), ref.credentialId);
    assert.equal(record.signCount, raw.readUInt32BE(33));
    assert.equal(record.userHandle, '/w==');
    assert.equal(record.rpId, rpId);
    assert.deepEqual(events('credentialAdded').at(-1).params, { ...device, credential: record });
    assert.deepEqual((await command('getCredential', ref)).credential, record);
    const checkLogin = async expected => {
      const [authData, json, sig, user, valid, results] = await evaluate('login()');
      assert.ok(valid);
      assert.deepEqual(results, {});
      assert.deepEqual(user, [255]);
      const bytes = Buffer.from(authData);
      assert.deepEqual(bytes.subarray(0, 32), sha256(rpId));
      assert.equal(bytes.readUInt32BE(33), expected);
      assert.equal(JSON.parse(Buffer.from(json)).type, 'webauthn.get');
      assert.ok(verify('sha256', Buffer.concat([bytes, sha256(Buffer.from(json))]), key, Buffer.from(sig)));
    };
    await checkLogin(record.signCount + 1);
    const [updated] = await credentials();
    assert.equal(updated.signCount, record.signCount + 1);
    assert.deepEqual(events('credentialAsserted').at(-1).params, { ...device, credential: updated });
    await command('removeCredential', ref);
    assert.deepEqual(await credentials(), []);
    await assert.rejects(command('getCredential', ref));
    assert.equal(await evaluate('login().catch(e=>e.name)'), 'NotAllowedError');

    const imported = { ...updated, signCount: -1, largeBlob: 'AAH/' };
    await command('addCredential', { credential: imported });
    assert.deepEqual((await command('getCredential', ref)).credential, imported);
    await assert.rejects(command('addCredential', { credential: updated }));
    await checkLogin(0);
    assert.equal((await credentials())[0].signCount, -1);
    await command('setCredentialProperties', { ...ref, backupState: false, signCount: 10 });
    await command('setResponseOverrideBits', { isBadUP: true, isBadUV: true, isBogusSignature: true });
    const [bad, , bogus] = await evaluate('login()');
    assert.equal(bad[32], 8);
    assert.ok(bogus.length && bogus.every(b => b === 0));
    await command('setResponseOverrideBits');
    await checkLogin(12);
    const count = events('credentialAsserted').length;
    await command('setUserVerified', { isUserVerified: false });
    assert.equal(await evaluate('login().catch(e=>e.name)'), 'NotAllowedError');
    await command('setUserVerified', { isUserVerified: true });
    await command('setAutomaticPresenceSimulation', { enabled: false });
    assert.equal(await evaluate('login().catch(e=>e.name)'), 'NotAllowedError');
    assert.equal(events('credentialAsserted').length, count);
    assert.equal((await credentials())[0].signCount, 12);
    await command('setAutomaticPresenceSimulation', { enabled: true });
    await command('clearCredentials');
  }
  assert.ok(log.every(e => e.sessionId !== other || !e.method?.startsWith('WebAuthn.')));
  await send('WebAuthn.enable', {}, other);
  await evaluate('register(-7)');
  assert.deepEqual(events('credentialAdded').slice(-2).map(e => e.sessionId).sort(), [sessionId, other].sort());
  await send('WebAuthn.disable', {}, other);
  await command('removeVirtualAuthenticator');
  await assert.rejects(credentials());
  await auth('disable');
  assert.equal(await evaluate('typeof PublicKeyCredential'), 'undefined');
});
console.log('WebAuthn CDP registration, assertion, import, overrides and session events passed (ES256 and RS256)');
