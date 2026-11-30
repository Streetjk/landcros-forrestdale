import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const require=createRequire(import.meta.url);
const {normalizeVideo}=require('../scene-video-normalize');
const {decodeVideo,MAX_VIDEO_BYTES}=require('../scene-video-validation');
function ffmpeg(args){return execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin',...args],{timeout:20000,stdio:['ignore','pipe','pipe']});}
function metadata(file){return JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,pix_fmt,color_transfer:format=duration','-of','json',file],{timeout:5000}));}
let encoders='';
try{encoders=execFileSync('ffmpeg',['-hide_banner','-encoders'],{encoding:'utf8',timeout:5000});
execFileSync('ffprobe',['-version'],{stdio:'ignore',timeout:5000});}catch{encoders='';}
const hasAvc=/libx264\s/.test(encoders),hasHevc=/libx265\s/.test(encoders);
test('malformed and oversized MP4s are rejected before processing',async()=>{
  await assert.rejects(normalizeVideo(Buffer.from('bad')), {status:400});
  await assert.rejects(normalizeVideo(Buffer.alloc(MAX_VIDEO_BYTES+1)),{status:413});
});
test('compatible H.264/AAC stays unchanged; incompatible real HEVC converts to complete H.264/AAC', {skip:!hasAvc||!hasHevc},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sitenav-video-test-'));
  try{
    for(const codec of ['libx264','libx265']){
      const input=join(dir,codec+'.mp4'),output=join(dir,codec+'-out.mp4');
      ffmpeg(['-f','lavfi','-i','testsrc2=size=160x90:rate=25:duration=1',
        '-f','lavfi','-i','sine=frequency=440:duration=1','-c:v',codec,'-threads','1',
        ...(codec==='libx265'?['-x265-params','pools=1:frame-threads=1:log-level=error','-tag:v','hvc1']:[]),
        '-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','-y',input]);
      const source=readFileSync(input);
      if(codec==='libx265'){
        assert.throws(()=>decodeVideo(source),/H\.264/);
        assert.equal(decodeVideo(source,{allowOtherCodecs:true}).bytes,source);
      }
      const normalized=await normalizeVideo(source);
      assert.equal(normalized.equals(source),codec==='libx264');
      assert.equal(decodeVideo(normalized).extension,'mp4');
      assert.ok(normalized.length<=MAX_VIDEO_BYTES);
      writeFileSync(output,normalized);
      const m=metadata(output);
      assert.ok(m.streams.some(s=>s.codec_name==='h264'&&s.pix_fmt==='yuv420p'));
      assert.ok(m.streams.some(s=>s.codec_name==='aac'));
      assert.ok(Math.abs(Number(m.format.duration)-1)<0.15);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('PQ-tagged 10-bit HEVC converts to 8-bit H.264 with SDR metadata', {skip:!hasAvc||!hasHevc},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sitenav-video-hdr-test-'));
  try{
    const input=join(dir,'hdr.mp4'),output=join(dir,'converted.mp4');
    ffmpeg(['-f','lavfi','-i','testsrc2=size=160x90:rate=25:duration=1',
      '-c:v','libx265','-threads','1','-x265-params','pools=1:frame-threads=1:log-level=error','-tag:v','hvc1',
      '-pix_fmt','yuv420p10le','-color_primaries','bt2020','-color_trc','smpte2084','-colorspace','bt2020nc',
      '-movflags','+faststart','-y',input]);
    writeFileSync(output,await normalizeVideo(readFileSync(input)));
    const m=metadata(output);
    assert.ok(m.streams.some(s=>s.codec_name==='h264'&&s.pix_fmt==='yuv420p'&&s.color_transfer==='bt709'));
    assert.ok(Math.abs(Number(m.format.duration)-1)<0.15);
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test('large HEVC records use fast 720px and 15fps profile without shortening audio or video', {skip:!hasAvc||!hasHevc},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sitenav-video-fast-test-'));
  try{
    const input=join(dir,'input.mp4'),output=join(dir,'converted.mp4');
    ffmpeg(['-f','lavfi','-i','testsrc2=size=1280x720:rate=30:duration=2',
      '-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libx265','-preset','ultrafast','-threads','1',
      '-x265-params','pools=1:frame-threads=1:log-level=error','-tag:v','hvc1',
      '-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','-y',input]);
    writeFileSync(output,await normalizeVideo(readFileSync(input)));
    const m=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,avg_frame_rate,duration:format=duration','-of','json',output],{timeout:5000}));
    const v=m.streams.find(s=>s.codec_name==='h264'),a=m.streams.find(s=>s.codec_name==='aac');
    assert.ok(v && a);
    assert.equal(v.width,720);assert.equal(v.height,404);assert.equal(v.avg_frame_rate,'15/1');
    assert.ok(Math.abs(Number(v.duration)-2)<0.1);
    assert.ok(Math.abs(Number(a.duration)-2)<0.1);
    assert.ok(Math.abs(Number(m.format.duration)-2)<0.15);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('already compatible AVC video is copied without resolution loss when audio alone needs conversion',{skip:!hasAvc},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'sitenav-video-copy-test-'));
  try{
    const input=join(dir,'input.mp4'),output=join(dir,'converted.mp4');
    ffmpeg(['-f','lavfi','-i','testsrc2=size=960x540:rate=25:duration=1',
      '-f','lavfi','-i','sine=frequency=440:duration=1','-c:v','libx264','-preset','ultrafast','-threads','1',
      '-pix_fmt','yuv420p','-c:a','alac','-movflags','+faststart','-y',input]);
    writeFileSync(output,await normalizeVideo(readFileSync(input)));
    const videoHash=file=>ffmpeg(['-i',file,'-map','0:v:0','-c:v','copy','-f','md5','-']).toString();
    assert.equal(videoHash(input),videoHash(output),'H.264 packet bytes must remain unchanged');
    assert.ok(metadata(output).streams.some(s=>s.codec_name==='aac'));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

