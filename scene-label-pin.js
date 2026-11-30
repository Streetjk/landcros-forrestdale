import { labelScaleForZoom } from './label-layout.js';

// Shared scene pin presentation for editor and viewer.
// Match the orange building-label zoom curve, normalized so nearby pins
// retain their current size. The farthest camera view never shrinks them
// below two-thirds of their designed visual size.
export function markerScaleForZoom(zoom) {
  const nearbyScale = labelScaleForZoom(0); // 0.66
  return Math.min(1, Math.max(2 / 3, labelScaleForZoom(zoom) / nearbyScale));
}

export function createSceneLabelPin(title, onActivate) {
  const root = document.createElement('div');
  root.className = 'scene-location-pin';
  // A thin screen-space tether anchors the floating marker to the projected
  // centre of its floor square regardless of camera angle.
  const tether = document.createElement('span');
  tether.className = 'scene-location-pin__tether';
  tether.setAttribute('aria-hidden', 'true');
  root.appendChild(tether);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'scene-location-pin__button';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 30 42');
  svg.setAttribute('class', 'scene-location-pin__icon');
  svg.setAttribute('aria-hidden', 'true');
  const outline = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  outline.setAttribute('d', 'M15 1C7.8 1 2 6.8 2 14c0 10.6 13 26 13 26s13-15.4 13-26C28 6.8 22.2 1 15 1Z');
  outline.setAttribute('fill', '#2563eb');
  outline.setAttribute('stroke', '#fff');
  outline.setAttribute('stroke-width', '2');
  svg.appendChild(outline);
  const hole = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  hole.setAttribute('cx', '15');
  hole.setAttribute('cy', '14');
  hole.setAttribute('r', '5');
  hole.setAttribute('fill', '#fff');
  svg.appendChild(hole);
  const caption = document.createElement('span');
  caption.className = 'scene-location-pin__caption';
  // Scale only the painted marker; never the CSS2D world anchor or the
  // accessible tap target. This keeps floor alignment and touch accuracy.
  const visual = document.createElement('span');
  visual.className = 'scene-location-pin__visual';
  visual.append(svg, caption);
  button.appendChild(visual);
  root.appendChild(button);
  const setTitle = text => {
    caption.textContent = String(text ?? '');
    button.setAttribute('aria-label', 'Show details: ' + String(text ?? ''));
    button.title = String(text ?? '');
  };
  setTitle(title);
  button.addEventListener('pointerup', event => {
    event.stopPropagation();
    event.preventDefault();
    onActivate?.();
  });
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (event.detail === 0) onActivate?.();
  });
  return { root, setTitle, button };
}


// Matches the existing SiteNav _addPinToScene floor frame, including its
// ground clearance and pulsing animation API. Shared by scene editor/viewer.
// The hit volume remains in world space, but the visible pin is anchored at
// the floor and lifted in pixels. This avoids perspective-induced sideways
// drift of its head from the projected ground-square centre.
export const SCENE_PIN_FLOAT_HEIGHT = 1.3;
export const SCENE_PIN_GROUND_Y = 0.05;
export const SCENE_PIN_FLOAT_PIXELS = 24;

export function createSceneGroundFrame(THREE, color = 0x2563eb) {
  const half = 0.455;
  const lineWidth = 0.12;
  const thickness = 0.01;
  const material = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.85,
    depthTest: false, depthWrite: false,
  });
  const group = new THREE.Group();
  group.name = 'scene-pin-ground-frame';
  for (const [x, z, width, depth] of [
    [0, -half, half * 2 + lineWidth, lineWidth],
    [0,  half, half * 2 + lineWidth, lineWidth],
    [-half, 0, lineWidth, half * 2 - lineWidth],
    [ half, 0, lineWidth, half * 2 - lineWidth],
  ]) {
    const strip = new THREE.Mesh(
      new THREE.BoxGeometry(width, thickness, depth), material,
    );
    strip.position.set(x, 0.05, z);
    strip.renderOrder = 999;
    group.add(strip);
  }
  return {
    group, material,
    setSelected(selected) { material.color.setHex(selected ? 0xffcc00 : color); },
    dispose() {
      group.children.forEach(child => child.geometry.dispose());
      material.dispose();
      group.parent?.remove(group);
    },
  };
}

// Response-only photo gallery, including legacy single-photo scenes.
export function scenePhotoItems(props) {
  if (!props || typeof props !== 'object') return [];
  if (Array.isArray(props.photoItems)) {
    return props.photoItems.filter(item =>
      item && typeof item.path === 'string' && typeof item.url === 'string'
      && item.url.startsWith('https://')).slice(0,6).map(item => ({
        path:item.path, url:item.url,
        ...(item.type==='video' || item.path.endsWith('.mp4') ? {type:'video'} : {}),
        ...(typeof item.thumbUrl === 'string' && item.thumbUrl.startsWith('https://')
          ? {thumbUrl:item.thumbUrl} : {}),
      }));
  }
  if (typeof props.photoUrl === 'string' && props.photoUrl.startsWith('https://')) {
    return [{path:props.photoPath || 'legacy',url:props.photoUrl}];
  }
  return [];
}

// Scene photos are private signed URLs, scoped to the single scene the
// recipient opened. Warm at most two small images in memory (not persistent
// storage) so tapping a pin does not start a cold network fetch.
//
// The viewer uses cross-origin isolation for WebGL. A photo preload MUST use
// the same anonymous CORS mode as the visible <img>, otherwise it cannot share
// the decoded resource and may be blocked by the embedder policy.
export function preloadSceneLabelPhotos(objects, {
  maxPhotos = 2,
  saveData = false,
  createImage = () => new Image(),
} = {}) {
  const warmed = new Map();
  if (saveData || !Array.isArray(objects)) return warmed;

  const cap = Math.max(0, Math.min(2, Math.floor(maxPhotos) || 0));
  for (const obj of objects) {
    if (warmed.size >= cap) break;
    if (obj?.kind !== 'label') continue;
    const first = scenePhotoItems(obj.props).find(item=>item.type!=='video');
    const url = first?.url || obj.props?.photoUrl;
    if (typeof url !== 'string' || !url.startsWith('https://') || warmed.has(url)) continue;

    const image = createImage();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.loading = 'eager';
    image.decoding = 'async';
    // The small thumbnail gets network priority for newer uploads. Keep
    // the first old-format JPEG high priority because it has no preview.
    image.fetchPriority = warmed.size === 0 && !first?.thumbUrl ? 'high' : 'low';
    warmed.set(url, image);
    image.addEventListener?.('error', () => warmed.delete(url), { once: true });
    image.src = url;
    // Populate the browser's decoded-image cache before the visitor opens a pin.
    if (typeof image.decode === 'function') {
      void image.decode().catch(() => {});
    }
  }
  return warmed;
}

// New gallery images have dedicated up-to-800px thumbnails. Warm a bounded set
// before the viewer finishes loading so a pin can show a useful image while
// its inspection-size photo is still downloading. Older JPEG pins continue
// to use the separate two-full-photo preload above.
export function preloadSceneLabelThumbnails(objects, {
  maxThumbnails = 8,
  saveData = false,
  createImage = () => new Image(),
} = {}) {
  const warmed = new Map();
  if (saveData || !Array.isArray(objects)) return warmed;
  const cap = Math.max(0, Math.min(8, Math.floor(maxThumbnails) || 0));
  for (const obj of objects) {
    if (warmed.size >= cap) break;
    if (obj?.kind !== 'label') continue;
    const url = scenePhotoItems(obj.props)[0]?.thumbUrl;
    if (!url || warmed.has(url)) continue;
    const image = createImage();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.loading = 'eager';
    image.decoding = 'async';
    image.fetchPriority = warmed.size === 0 ? 'high' : 'low';
    warmed.set(url, image);
    image.addEventListener?.('error', () => warmed.delete(url), {once:true});
    image.src = url;
  }
  return warmed;
}
