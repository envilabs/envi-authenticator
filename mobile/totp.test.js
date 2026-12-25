const{test}=require('node:test');const assert=require('node:assert');
const{hotp,totp,parseOtpAuth}=require('./totp');
// RFC 4226 secret "12345678901234567890" base32
const S='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
test('RFC4226 vectors',()=>{assert.equal(hotp(S,0),'755224');assert.equal(hotp(S,1),'287082');assert.equal(hotp(S,9),'520489');});
test('totp period',()=>assert.equal(totp(S,30,6,59000),hotp(S,1)));
test('parse otpauth',()=>{const a=parseOtpAuth('otpauth://totp/GitHub:haki?secret='+S+'&issuer=GitHub');assert.equal(a.issuer,'GitHub');assert.equal(a.account,'haki');});
test('reject bad',()=>assert.throws(()=>parseOtpAuth('hello')));
