// Normalize private pin video uploads before the gallery DB transaction.
// Native FFmpeg/ffprobe are provided by Render's Node runtime.
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {decodeVideo,MAX_VIDEO_BYTES}=require('./scene-video-validation');
const exec=promisify(execFile);
const MAX_CONVERSION_SECONDS=120;
const TRANSCODE_TIMEOUT_MS=180_000;
const PROBE_TIMEOUT_MS=20_000;
const MAX_OUTPUT_EDGE=720;
const MAX_OUTPUT_FPS=15;
const MAX_PIXELS=4096*2304;
const INPUT_OPTIONS=['-max_alloc','67108864','-max_pixels',String(MAX_PIXELS),'-protocol_whitelist','file','-f','mov',
  '-enable_drefs','0','-use_absolute_path','0','-threads','1'];
let busy=false;
function error(message,status=422) {return Object.assign(new Error(message),{status});}
async function run(binary,args,timeout) {
  try {
    return await exec(binary,args,{timeout,killSignal:'SIGKILL',maxBuffer:128*1024,windowsHide:true,
      env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
  }catch(e){
    if(e.code==='ENOENT')throw error('Video processing is temporarily unavailable. Try again later.',503);
    if(e.killed || e.signal==='SIGKILL'){
      console.warn('[scene-video] '+binary+' exceeded '+timeout+' ms');
      throw error(binary==='ffprobe'?'Video inspection took too long. Try a shorter clip.':
        'Video conversion took too long on this server. Try a shorter or lower-resolution recording.',422);
    }
    // Do not return FFmpeg diagnostics or local filesystem paths to clients.
    throw error('Unable to process this MP4. The video may be damaged or use an unsupported format.',422);
  }
}
async function probe(file){
  const {stdout}=await run('ffprobe',['-v','error',...INPUT_OPTIONS,'-show_entries',
    'format=duration:stream=index,codec_type,codec_name,pix_fmt,width,height,duration,avg_frame_rate,color_transfer,color_primaries,color_space,channels:stream_disposition=attached_pic',
    '-of','json','-i',file],PROBE_TIMEOUT_MS);
  let data;
  try{data=JSON.parse(stdout);}catch{throw error('Invalid MP4 metadata.');}
  const streams=Array.isArray(data.streams)?data.streams:[];
  const videos=streams.filter(s=>s.codec_type==='video' && !s.disposition?.attached_pic);
  const audios=streams.filter(s=>s.codec_type==='audio');
  const video=videos[0],audio=audios[0];
  const duration=Number(data.format?.duration||video?.duration);
  if(!video || !Number.isFinite(duration) || duration<=0 ||
      !Number.isInteger(video.width) || !Number.isInteger(video.height) ||
      video.width<2 || video.height<2)throw error('MP4 must contain a valid video recording.');
  if(!Number.isInteger(video.index) || (audio && !Number.isInteger(audio.index)))throw error('Invalid MP4 track metadata.');
  return {video,audio,videos,audios,duration,streams};
}
function isHdr(video){
  return ['smpte2084','arib-std-b67'].includes(video.color_transfer);
}
function canCopyVideo(video){
  return video.codec_name==='h264' && video.pix_fmt==='yuv420p' && !isHdr(video);
}
function compatible(meta){
  return canCopyVideo(meta.video) && meta.videos.length===1 &&
    meta.audios.length<=1 && (!meta.audio || (meta.audio.codec_name==='aac' && meta.audio.channels<=2));
}
function filterFor(video){
  const filters=[];
  const [n,d]=String(video.avg_frame_rate||'0/1').split('/').map(Number);
  // Drop output frames before scaling and tone mapping. Do not alter playback
  // speed, trim the clip, upscale small recordings or remove audio.
  if(!(d>0 && n>0) || n/d>MAX_OUTPUT_FPS)filters.push('fps='+MAX_OUTPUT_FPS);
  filters.push("scale=w='min("+MAX_OUTPUT_EDGE+",iw)':h='min("+MAX_OUTPUT_EDGE+",ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear");
  if(isHdr(video)){
    // Convert PQ/HLG to SDR so standard screens retain useful evidence detail.
    const inputTransfer=video.color_transfer;
    filters.push('zscale=pin=2020:min=2020_ncl:tin='+inputTransfer+':t=linear:npl=100',
      'format=gbrpf32le','zscale=p=709','tonemap=tonemap=hable:desat=0',
      'zscale=t=709:m=709:r=tv');
  }
  filters.push('format=yuv420p');
  return filters.join(',');
}
async function normalizeVideo(bytes){
  // Require a structurally valid, bounded MP4 before launching a media parser.
  decodeVideo(bytes,{allowOtherCodecs:true});
  if(busy)throw error('Another video is being prepared. Please retry in a moment.',429);
  busy=true;
  let directory;
  try{
    directory=await fs.mkdtemp(path.join(os.tmpdir(),'sitenav-video-'));
    const input=path.join(directory,'input.mp4'),output=path.join(directory,'output.mp4');
    await fs.writeFile(input,bytes,{mode:0o600,flag:'wx'});
    const meta=await probe(input);
    if(compatible(meta)){
      try{decodeVideo(bytes);return bytes;}catch{/* Other track/sample entries need conversion. */}
    }
    if(meta.duration>MAX_CONVERSION_SECONDS)throw error('This video needs conversion. Use a clip of 2 minutes or less.');
    if(meta.video.width>4096 || meta.video.height>4096 || meta.video.width*meta.video.height>MAX_PIXELS)
      throw error('This video needs conversion. Use a recording up to 4K.');
    const rate=Math.min(1800,Math.max(128,Math.floor(MAX_VIDEO_BYTES*8*0.85/meta.duration/1000)-(meta.audio?96:0)));
    const args=['-hide_banner','-loglevel','error','-nostdin','-xerror',...INPUT_OPTIONS,'-i',input,
      '-map','0:'+meta.video.index,...(meta.audio?['-map','0:'+meta.audio.index]:[]),
      '-map_metadata','-1','-map_chapters','-1','-sn','-dn','-filter_threads','1',
      // If only the audio or container needs conversion, stream-copy AVC.
      // Otherwise use a lightweight inspection-video profile.
      ...(canCopyVideo(meta.video)?['-c:v','copy']:['-vf',filterFor(meta.video),
        '-c:v','libx264','-threads','1','-preset','ultrafast','-crf','25',
        '-pix_fmt','yuv420p','-maxrate',rate+'k','-bufsize',(rate*2)+'k',
        ...(isHdr(meta.video)?['-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709']:[])]),
      ...(meta.audio?['-c:a','aac','-ac','2','-b:a','96k']:[]),
      '-movflags','+faststart','-fs',String(MAX_VIDEO_BYTES),'-f','mp4','-y',output];
    await run('ffmpeg',args,TRANSCODE_TIMEOUT_MS);
    const stat=await fs.stat(output);
    if(stat.size>MAX_VIDEO_BYTES || stat.size<32)throw error('Converted video exceeds the 20 MB limit. Try a shorter clip.',413);
    const result=await probe(output);
    // -fs bounds the temporary file; never silently publish a clipped recording.
    const expectedVideo=Number(meta.video.duration)||meta.duration;
    const actualVideo=Number(result.video.duration)||result.duration;
    if(!compatible(result) || (meta.audio && !result.audio) ||
        Math.abs(result.duration-meta.duration)>0.5 || Math.abs(actualVideo-expectedVideo)>0.5)
      throw error('The full video could not be converted within the size limit. Try a shorter clip.',422);
    const converted=await fs.readFile(output);
    decodeVideo(converted);
    return converted;
  }finally{
    try{if(directory)await fs.rm(directory,{recursive:true,force:true});}finally{busy=false;}
  }
}
module.exports={normalizeVideo,MAX_CONVERSION_SECONDS,MAX_OUTPUT_EDGE,MAX_OUTPUT_FPS};

