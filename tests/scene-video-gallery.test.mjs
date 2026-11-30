import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const require=createRequire(import.meta.url);
const {decodeVideo,MAX_VIDEO_BYTES}=require('../scene-video-validation');
const storage=require('../scene-photo-storage');
const gallery=require('../scene-photo-gallery');
const scene='11111111-2222-3333-4444-555555555555',obj='66666666-7777-8888-9999-000000000000';
const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const box=(type,...parts)=>{
  const data=Buffer.concat(parts);const head=Buffer.alloc(8);
  head.writeUInt32BE(data.length+8);head.write(type,4);
  return Buffer.concat([head,data]);
};
// Minimal structure tests, not a playable fixture.
function mp4(codec='avc1',handler='vide'){
  const count=Buffer.alloc(8);count.writeUInt32BE(1,4);
  const hdlr=Buffer.alloc(12);hdlr.write(handler,8);
  return Buffer.concat([box('ftyp',Buffer.from('isom0000')),
    box('moov',box('trak',box('mdia',box('hdlr',hdlr),
      box('minf',box('stbl',box('stsd',count,box(codec))))))),
    box('mdat',Buffer.from([1,2,3]))]);
}
test('bounded MP4 container validator accepts AVC and rejects HEVC, malformed and oversized uploads',()=>{
  assert.equal(decodeVideo(mp4()).contentType,'video/mp4');
  assert.throws(()=>decodeVideo(mp4('hvc1')), /H.264/);
  assert.throws(()=>decodeVideo(mp4('avc1','soun')), /AAC/);
  assert.throws(()=>decodeVideo(mp4().subarray(0,-2)),{status:400});
  assert.throws(()=>decodeVideo(Buffer.alloc(MAX_VIDEO_BYTES+1)),{status:413});
  assert.throws(()=>decodeVideo(Buffer.from('not a video')),{status:400});
});
test('video bucket upgrade preserves private image configuration and higher existing limits',()=>{
  assert.deepEqual(storage.bucketUpgradeOptions({public:false,file_size_limit:5000000,allowed_mime_types:['image/jpeg','image/webp']},{video:true}),
    {public:false,fileSizeLimit:MAX_VIDEO_BYTES,allowedMimeTypes:['image/jpeg','image/webp','video/mp4']});
  assert.equal(storage.bucketUpgradeOptions({public:false,file_size_limit:5000000,allowed_mime_types:['image/jpeg','image/webp']}),null);
  assert.equal(storage.bucketUpgradeOptions({public:false,file_size_limit:50000000,allowed_mime_types:['image/jpeg','image/webp','video/mp4']},{video:true}),null);
  assert.throws(()=>storage.bucketUpgradeOptions({public:true},{video:true}),/private/);
});
test('mixed gallery persists video and photo together, removes only selected video and rejects foreign paths',async()=>{
  const legacy=storage.photoPath(scene,obj);
  let props={photoPath:legacy,text:'synthetic test'};
  const uploaded=[],removed=[];
  const conn={async query(sql,args){
    if(sql.startsWith('select props'))return {rows:[{props}]};
    if(sql.startsWith('update scene_objects')){props=JSON.parse(args[3]);return {rowCount:1};}
    return {};
  },release(){}};
  const deps={getSite:async()=>scene,connect:async()=>conn,upload:async(path,bytes,type)=>uploaded.push({path,type}),remove:async paths=>removed.push(...paths),readProps:async(_s,_o,p)=>p};
  const result=await gallery.createGalleryPhoto('test',scene,obj,null,{...deps,videoBytes:mp4()});
  assert.equal(result.count,2);
  const path=props.photoPaths[0];
  assert.equal(uploaded[0].type,'video/mp4');assert.match(path,/\.mp4$/);
  assert.equal(gallery.validGalleryPaths({photoPaths:[path,'../'+id+'.mp4']},scene,obj).length,1);
  const signed=await storage.withSignedPhotos([{kind:'label',sceneId:scene,id:obj,props}],{signPaths:async paths=>new Map(paths.map(p=>[p,'https://media.test/'+p]))});
  assert.equal(signed[0].props.photoItems[1].type,'video');
  assert.equal(signed[0].props.photoUrls.length,1);
  await gallery.deleteGalleryPhoto('test',scene,obj,path,deps);
  assert.deepEqual(removed,[path]);assert.equal(props.photoPath,legacy);
  assert.equal(props.photoPaths.length,0);
});
test('MP4 route authenticates and authorizes before upload and rejects oversized or invalid requests',async()=>{
  const src=readFileSync(new URL('../server.js',import.meta.url),'utf8');
  const start=src.indexOf('const _videoMatch = '),end=src.indexOf('const _galleryMatch = ',start);
  const execute=runInNewContext('(req,res,url,pathname)=>{'+src.slice(start,end)+'}',{
    SLUG_RE:/^[a-z]+$/,Buffer,
    _rateLimited:()=>false,
    _requireSiteEditor:(req,res,slug,cb)=>req.authorized?cb({}):res.send(401),
    _managedGallerySceneOrRespond:async(res,slug,id,sceneId)=>id===obj?scene:(res.send(403),null),
    _json:(res,status,body)=>res.send(status,body),
    scenePhotos:{MAX_VIDEO_BYTES},
    normalizeVideo:async bytes=>decodeVideo(bytes,{allowOtherCodecs:true}).bytes,
    scenePhotoGallery:{createGalleryPhoto:async(_slug,_scene,_obj,_data,{videoBytes})=>({bytes:decodeVideo(videoBytes).bytes.length})},
    console
  });
  async function invoke({authorized=true,objectId=obj,type='video/mp4',size=0,data=mp4()}={}){
    const pathname='/api/sites/test/scene-photos/gallery-video';
    const url=new URL('https://test'+pathname+'?objectId='+objectId);
    const req={authorized,method:'POST',headers:{'content-type':type,'content-length':size},async *[Symbol.asyncIterator](){yield data;}};
    return await new Promise(resolve=>execute(req,{send:(status,body)=>resolve({status,body})},url,pathname));
  }
  assert.equal((await invoke({authorized:false})).status,401);
  assert.equal((await invoke({objectId:'different'})).status,403);
  assert.equal((await invoke({type:'image/jpeg'})).status,415);
  assert.equal((await invoke({size:MAX_VIDEO_BYTES+1})).status,413);
  assert.equal((await invoke({data:Buffer.alloc(50)})).status,400);
  assert.equal((await invoke()).status,200);
});
