const crypto = require('node:crypto');

// RFC 1320. MD4 is needed only for the NT hash and is unavailable in the
// default OpenSSL 3 provider used by modern Node releases.
function md4(input) {
  const padded = Buffer.alloc(Math.ceil((input.length + 9) / 64) * 64);
  input.copy(padded);
  padded[input.length] = 0x80;
  padded.writeBigUInt64LE(BigInt(input.length) * 8n, padded.length - 8);
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  const shifts = [[3, 7, 11, 19], [3, 5, 9, 13], [3, 9, 11, 15]];
  const order3 = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
  for (let offset = 0; offset < padded.length; offset += 64) {
    let [a, b, c, d] = state;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 16; i++) {
        let word = i;
        let mix = (b & c) | (~b & d);
        if (round === 1) {
          word = (i % 4) * 4 + (i >>> 2);
          mix = ((b & c) | (b & d) | (c & d)) + 0x5a827999;
        } else if (round === 2) {
          word = order3[i];
          mix = (b ^ c ^ d) + 0x6ed9eba1;
        }
        const sum = (a + mix + padded.readUInt32LE(offset + word * 4)) | 0;
        const shift = shifts[round][i % 4];
        [a, b, c, d] = [d, (sum << shift) | (sum >>> (32 - shift)), b, c];
      }
    }
    [a, b, c, d].forEach((value, i) => { state[i] = (state[i] + value) >>> 0; });
  }
  const digest = Buffer.alloc(16);
  state.forEach((value, i) => digest.writeUInt32LE(value, i * 4));
  return digest;
}

function ntResponse(hash, challenge) {
  const padded = Buffer.alloc(21);
  hash.copy(padded);
  const blocks = [];
  for (let offset = 0; offset < 21; offset += 7) {
    const key = Buffer.alloc(8);
    // Insert a DES parity bit after every seven bits. OpenSSL ignores parity.
    for (let i = 0; i < 8; i++) {
      const bit = i * 7;
      const index = offset + (bit >>> 3);
      const pair = (padded[index] << 8) | (padded[index + 1] || 0);
      key[i] = (pair >>> (8 - (bit % 8))) & 0xfe;
    }
    // EDE with three identical keys computes single DES without legacy-provider.
    const cipher = crypto.createCipheriv('des-ede3', Buffer.concat([key, key, key]), null);
    cipher.setAutoPadding(false);
    blocks.push(cipher.update(challenge), cipher.final());
  }
  return Buffer.concat(blocks);
}

function sha1(...parts) {
  const hash = crypto.createHash('sha1');
  for (const part of parts) hash.update(part);
  return hash.digest();
}

// Return response attributes on success, null on failed authentication.
function verifyMsChap(attrs, username, password) {
  const { msChallenge, msResponse, msResponse2 } = attrs;
  const response = msResponse2 || msResponse;
  if (!password || !msChallenge || !response || response.length !== 50 ||
      (msResponse && msResponse2) || attrs.chapPassword || attrs.password !== undefined) return null;
  if (msChallenge.length !== (msResponse2 ? 16 : 8)) return null;
  if (msResponse2 ? response[1] !== 0 : response[1] !== 1) return null;
  let challenge = msChallenge;
  if (msResponse2) {
    const bareName = username.split('\\').pop();
    challenge = sha1(response.subarray(2, 18), msChallenge, bareName).subarray(0, 8);
  }
  const hash = md4(Buffer.from(password, 'utf16le'));
  const proof = response.subarray(26);
  if (!crypto.timingSafeEqual(ntResponse(hash, challenge), proof)) return null;
  if (!msResponse2) return [];
  const first = sha1(md4(hash), proof, 'Magic server to client signing constant');
  const signature = sha1(first, challenge, 'Pad to make it do more than one iteration');
  const success = Buffer.from('S=' + signature.toString('hex').toUpperCase(), 'ascii');
  return [{ type: 26, vendorId: 311, vendorType: 26, value: Buffer.concat([response.subarray(0, 1), success]) }];
}

module.exports = { verifyMsChap };
