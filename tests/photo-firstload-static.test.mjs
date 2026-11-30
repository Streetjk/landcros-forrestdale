import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
const gallery = read('scene-photo-gallery-view.js');
const manifest = read('static-public-files.js');

test('static gallery prioritises visible signed image ahead of deferred thumbnails',()=>{
  assert.match(gallery,/main\.fetchPriority='high'/);
  assert.match(gallery,/img\.fetchPriority='low'/);
  assert.match(gallery,/main\.addEventListener\('load',startThumbnails/);
  assert.match(gallery,/main\.addEventListener\('error',startThumbnails/);
  assert.match(gallery,/thumbnailAbort\.signal\.aborted/);
  assert.match(gallery,/for\(const \{img,url\} of thumbnailQueue\) img\.src=url/);
  assert.match(gallery,/frame\._thumbAbort\?\.abort\(\)/);
});

test('photo loader remains restricted to authorised photoUrls, not a new static endpoint',()=>{
  assert.match(gallery,/const photos=scenePhotoItems\(props\)/);
  assert.doesNotMatch(gallery,/localStorage|sessionStorage|indexedDB|new Request\(/);
  assert.match(manifest,/'scene-photo-gallery-view\.js'/);
  assert.match(manifest,/'photo-zoom\.js'/);
});


test('every local static media-gallery import is included in the public build manifest', () => {
  const visited = new Set();
  const walk = file => {
    if (visited.has(file)) return;
    visited.add(file);
    assert.ok(manifest.includes("'"+file+"'"), file+' must be published');
    const src=read(file);
    for(const match of src.matchAll(/(?:from\s*|import\s*\(\s*|import\s*)['"]\.\/([^'"?#]+)(?:[?#][^'"]*)?['"]/g)) walk(match[1]);
  };
  walk('scene-photo-gallery-view.js');
  assert.ok(visited.has('scene-video-player.js'));
});
