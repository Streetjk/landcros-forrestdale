import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const src=readFileSync(new URL('../coi-serviceworker.js',import.meta.url),'utf8');
function worker(response=new Response('body')){
  const handlers={};let fetches=0;
  runInNewContext(src,{URL,Headers,Response,fetch:async()=>{fetches++;return response;},
    self:{location:{origin:'https://site.test'},addEventListener:(type,fn)=>handlers[type]=fn}});
  return {
    dispatch(url,{destination='',headers={},mode='cors',cache='default'}={}){
      let handled;
      handlers.fetch({request:{url,destination,headers:new Headers(headers),mode,cache},
        respondWith:promise=>{handled=promise;}});
      return handled;
    },
    get fetches(){return fetches;}
  };
}
test('COI worker never intercepts cross-origin media, range, or other CORS requests',()=>{
  const w=worker();
  for(const [url,opts] of [
    ['https://storage.test/video.mp4',{destination:'video',headers:{Range:'bytes=0-'}}],
    ['https://storage.test/photo.webp',{destination:'image'}],
    ['https://storage.test/api',{}],
    ['https://site.test/video.mp4',{headers:{Range:'bytes=0-'}}],
    ['https://site.test/video.mp4',{destination:'video'}],
    ['https://site.test/audio.mp3',{destination:'audio'}]
  ]) assert.equal(w.dispatch(url,opts),undefined);
  assert.equal(w.fetches,0);
});
test('COI worker retains navigation isolation and leaves unexpected partial responses untouched',async()=>{
  const w=worker();
  const r=await w.dispatch('https://site.test/',{destination:'document',mode:'navigate'});
  assert.equal(r.headers.get('Cross-Origin-Opener-Policy'),'same-origin');
  assert.equal(r.headers.get('Cross-Origin-Embedder-Policy'),'credentialless');
  const partial=new Response('data',{status:206,headers:{'Content-Range':'bytes 0-3/4'}});
  assert.equal(await worker(partial).dispatch('https://site.test/asset'),partial);
});
test('already isolated pages controlled by an old worker register the versioned update without reload',async()=>{
  const calls=[];
  const navigator={serviceWorker:{controller:{},register:async(src,options)=>{calls.push({src,options});return {active:{}};}}};
  runInNewContext(src,{window:{crossOriginIsolated:true},navigator,document:{currentScript:{src:'https://site.test/coi-serviceworker.js?v=media-range-20261130'}},
    location:{reload:()=>assert.fail('must not force reload isolated pages')},console});
  await Promise.resolve();await Promise.resolve();
  assert.equal(calls.length,1);
  assert.equal(calls[0].options.updateViaCache,'none');
  assert.match(calls[0].src,/media-range-20261130/);
});

