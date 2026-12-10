const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyMsChap } = require('../utils/msChap');
const { decodePacket, encodeResponsePacket } = require('../utils/radiusPacket');
const hex = value => Buffer.from(value, 'hex');

test('MS-CHAPv1 NT response (RFC 2433 B.2)', () => {
  const response = Buffer.alloc(50);
  response[1] = 1;
  hex('4e9d3c8f9cfd385d5bf4d3246791956ca4c351ab409a3d61').copy(response, 26);
  const attrs = { msChallenge: hex('102db5df085d3041'), msResponse: response };
  assert.deepEqual(verifyMsChap(attrs, 'User', 'MyPw'), []);
  assert.equal(verifyMsChap(attrs, 'User', 'wrong'), null);
  response[1] = 0;
  assert.equal(verifyMsChap(attrs, 'User', 'MyPw'), null);
});

test('MS-CHAPv2 RADIUS request and mutual authentication (RFC 2759 section 9)', () => {
  const response = Buffer.alloc(50);
  response[0] = 7;
  hex('21402324255e262a28295f2b3a337c7e').copy(response, 2);
  hex('82309ecd8d708b5ea08faa3981cd83544233114a3d85d6df').copy(response, 26);
  const challenge = hex('5b5d7c7d7b3f2f3e3c2c602132262628');
  const microsoft = Buffer.concat([hex('000001370b12'), challenge, hex('1934'), response]);
  const header = Buffer.alloc(20);
  header[0] = 1;
  header.writeUInt16BE(22 + microsoft.length, 2);
  const request = Buffer.concat([header, Buffer.from([26, microsoft.length + 2]), microsoft]);
  const packet = decodePacket(request, 'test');
  const attrs = packet.parsedAttrs;
  const success = verifyMsChap(attrs, 'User', 'clientPass');
  assert.ok(success);
  const reply = encodeResponsePacket({ code: 2, identifier: 0, requestAuthenticator: packet.authenticator, attributes: success, secret: 'test' });
  const vsa = decodePacket(reply, 'test').attributes.find(attr => attr.type === 26);
  assert.equal(vsa.value.subarray(0, 7).toString('hex'), '000001371a2d07');
  assert.equal(vsa.value.subarray(7).toString('ascii'), 'S=407A5589115FD0D6209F510FE9C04566932CDA56');
  assert.equal(verifyMsChap(attrs, 'User', 'wrong'), null);
  assert.equal(verifyMsChap({ ...attrs, password: 'clientPass' }, 'User', 'clientPass'), null);
});
