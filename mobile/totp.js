// Pure JS SHA-1 + HMAC + TOTP (RFC 4226/6238), no native deps so Expo Go works.
function sha1(bytes){
  let h=[0x67452301,0xEFCDAB89,0x98BADCFE,0x10325476,0xC3D2E1F0];
  const ml=bytes.length*8; const msg=[...bytes,0x80];
  while(msg.length%64!==56)msg.push(0);
  for(let i=7;i>=0;i--)msg.push(Math.floor(ml/Math.pow(2,i*8))&0xff);
  const rol=(x,n)=>((x<<n)|(x>>>(32-n)))>>>0;
  for(let c=0;c<msg.length;c+=64){
    const w=new Array(80);
    for(let i=0;i<16;i++)w[i]=(msg[c+i*4]<<24)|(msg[c+i*4+1]<<16)|(msg[c+i*4+2]<<8)|msg[c+i*4+3];
    for(let i=16;i<80;i++)w[i]=rol(w[i-3]^w[i-8]^w[i-14]^w[i-16],1);
    let[a,b,cc,d,e]=h;
    for(let i=0;i<80;i++){
      let f,k;
      if(i<20){f=(b&cc)|(~b&d);k=0x5A827999}else if(i<40){f=b^cc^d;k=0x6ED9EBA1}
      else if(i<60){f=(b&cc)|(b&d)|(cc&d);k=0x8F1BBCDC}else{f=b^cc^d;k=0xCA62C1D6}
      const t=(rol(a,5)+f+e+k+w[i])>>>0; e=d;d=cc;cc=rol(b,30);b=a;a=t;
    }
    h=[(h[0]+a)>>>0,(h[1]+b)>>>0,(h[2]+cc)>>>0,(h[3]+d)>>>0,(h[4]+e)>>>0];
  }
  const out=[]; for(const x of h)for(let i=3;i>=0;i--)out.push((x>>>(i*8))&0xff);
  return out;
}
function hmacSha1(key,msg){
  if(key.length>64)key=sha1(key);
  const k=[...key,...Array(64-key.length).fill(0)];
  return sha1([...k.map(x=>x^0x5c),...sha1([...k.map(x=>x^0x36),...msg])]);
}
function base32Decode(s){
  const A='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits=0,val=0; const out=[];
  for(const ch of s.toUpperCase().replace(/[\s=-]/g,'')){
    const i=A.indexOf(ch); if(i<0)throw new Error('Invalid secret key');
    val=(val<<5)|i; bits+=5;
    if(bits>=8){out.push((val>>>(bits-8))&0xff); bits-=8;}
  }
  if(!out.length)throw new Error('Invalid secret key');
  return out;
}
function hotp(secret,counter,digits=6){
  const msg=[]; let c=counter;
  for(let i=0;i<8;i++){msg.unshift(c&0xff); c=Math.floor(c/256);}
  const hash=hmacSha1(base32Decode(secret),msg);
  const o=hash[19]&0x0f;
  const code=((hash[o]&0x7f)<<24)|((hash[o+1]&0xff)<<16)|((hash[o+2]&0xff)<<8)|(hash[o+3]&0xff);
  return String(code%Math.pow(10,digits)).padStart(digits,'0');
}
function totp(secret,period=30,digits=6,now=Date.now()){
  return hotp(secret,Math.floor(now/1000/period),digits);
}
function parseOtpAuth(uri){
  const m=String(uri).trim().match(/^otpauth:\/\/totp\/([^?]+)\?(.+)$/i);
  if(!m)throw new Error('Not a TOTP setup link');
  const label=decodeURIComponent(m[1]); const q={};
  for(const p of m[2].split('&')){const[k,v]=p.split('=');q[decodeURIComponent(k)]=decodeURIComponent(v||'');}
  if(!q.secret)throw new Error('Setup link has no secret');
  base32Decode(q.secret);
  const issuer=q.issuer||(label.includes(':')?label.split(':')[0]:'Account');
  const account=label.includes(':')?label.split(':').slice(1).join(':'):label;
  return{issuer,account,secret:q.secret.toUpperCase().replace(/\s/g,''),
    period:Math.min(120,Math.max(10,parseInt(q.period)||30)),
    digits:[6,7,8].includes(parseInt(q.digits))?parseInt(q.digits):6};
}
module.exports={sha1,base32Decode,hotp,totp,parseOtpAuth};
