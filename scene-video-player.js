// Native controls: playback stays in the selected pin, never autoplays.
export function createSceneVideoPlayer(label='Pin video') {
  const container=document.createElement('div');
  container.hidden=true;
  const video=document.createElement('video');
  video.controls=true;
  video.playsInline=true;
  video.preload='metadata';
  video.crossOrigin='anonymous';
  video.setAttribute('aria-label',label);
  video.style.cssText='display:block;width:100%;max-height: min(45vh,420px);background:#111827;border-radius:8px;object-fit:contain;touch-action:auto';
  const status=document.createElement('p');
  status.setAttribute('role','status');
  status.style.cssText='font-size:12px;margin:6px 0;overflow-wrap:anywhere';
  status.hidden=true;
  video.addEventListener('error',()=>{
    if(container.hidden)return;
    status.textContent='Video unavailable. Reload the scene to refresh the link, or check your connection.';
    status.hidden=false;
  });
  container.append(video,status);
  let current=null;
  function clear() {
    container.hidden=true;
    status.hidden=true;
    if(current!==null) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    current=null;
  }
  function show(url) {
    if(url!==current) {
      clear();
      current=url;
      video.src=url;
    }
    container.hidden=false;
  }
  return {container,video,show,clear};
}
