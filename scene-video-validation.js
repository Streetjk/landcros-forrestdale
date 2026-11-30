// Validate bounded ISO BMFF structure and browser-compatible AVC video.
const MAX_VIDEO_BYTES=20_000_000;
function invalid(message='Invalid MP4 video') {
  throw Object.assign(new Error(message),{status:400});
}
function boxes(bytes,start,end) {
  const result=[];
  for(let pos=start;pos<end;) {
    if(end-pos<8 || result.length>=10000)invalid();
    let size=bytes.readUInt32BE(pos),header=8;
    const type=bytes.toString('ascii',pos+4,pos+8);
    if(size===1) {
      if(end-pos<16)invalid();
      const large=bytes.readBigUInt64BE(pos+8);
      if(large>BigInt(end-pos))invalid();
      size=Number(large);header=16;
    } else if(size===0)size=end-pos;
    if(size<header || size>end-pos)invalid();
    result.push({type,start:pos+header,end:pos+size});
    pos+=size;
  }
  return result;
}
function decodeVideo(bytes,{allowOtherCodecs=false}={}) {
  if(!Buffer.isBuffer(bytes) || bytes.length<32)invalid();
  if(bytes.length>MAX_VIDEO_BYTES)throw Object.assign(new Error('MP4 exceeds 20 MB'),{status:413});
  const root=boxes(bytes,0,bytes.length);
  const ftyp=root[0],moov=root.find(b=>b.type==='moov');
  if(ftyp?.type!=='ftyp' || ftyp.end-ftyp.start<8 || !moov || !root.some(b=>b.type==='mdat' && b.end>b.start))invalid();
  const children=box=>boxes(bytes,box.start,box.end);
  const child=(box,type)=>box && children(box).find(b=>b.type===type);
  let video=false;
  for(const trak of children(moov).filter(b=>b.type==='trak')) {
    const mdia=child(trak,'mdia'), hdlr=child(mdia,'hdlr');
    if(!hdlr || hdlr.end-hdlr.start<12)invalid();
    const handler=bytes.toString('ascii',hdlr.start+8,hdlr.start+12);
    if(!['vide','soun'].includes(handler))continue;
    const stsd=child(child(child(mdia,'minf'),'stbl'),'stsd');
    if(!stsd || stsd.end-stsd.start<8)invalid();
    const entries=boxes(bytes,stsd.start+8,stsd.end);
    if(!entries.length || entries.length!==bytes.readUInt32BE(stsd.start+4))invalid();
    if(handler==='vide') {
      if(!allowOtherCodecs && !entries.every(e=>['avc1','avc3'].includes(e.type)))invalid('Use an H.264 MP4 video for compatible playback');
      video=true;
    } else if(!allowOtherCodecs && !entries.every(e=>e.type==='mp4a'))invalid('Use AAC audio in your MP4 video');
  }
  if(!video)invalid('MP4 must contain a video track');
  return {bytes,contentType:'video/mp4',extension:'mp4'};
}
module.exports={decodeVideo,MAX_VIDEO_BYTES};
