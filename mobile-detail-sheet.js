// Mobile visitor details: summary -> full -> dismissed. No data is written.
export function nextDetailState(current, event) {
  const state = current || { stage: 'idle', key: null };
  if (event.type === 'reset') return { stage: 'idle', key: null };
  if (event.type === 'dismiss') return { stage: 'closed', key: null };
  if (event.type === 'select') {
    const same = state.key === event.key && ['summary', 'full'].includes(state.stage);
    return { stage: same ? 'full' : 'summary', key: String(event.key) };
  }
  if (event.type === 'expand' && state.key) return { ...state, stage: 'full' };
  if (event.type === 'summary' && state.key) return { ...state, stage: 'summary' };
  return state;
}

// Summary reads the approved full-detail list; it never maintains a second matrix.
export function compactPpeEntries(detail) {
  const sourcePpe = detail?.querySelector?.('#detail-ppe');
  if (!sourcePpe || sourcePpe.hidden) return [];
  return [...sourcePpe.querySelectorAll('.ppe-icon-cell')].map(cell => ({
    src:cell.querySelector('img')?.getAttribute('src') || '',
    label:cell.querySelector('.ppe-icon-label')?.textContent?.trim() || '',
  })).filter(entry => entry.src && entry.label);
}

// A drag, orbit, or two-finger gesture must not be mistaken for an empty-map tap.
export function trackMapTaps(canvas) {
  let gesture = null, last = null;
  const pointers = new Set();
  canvas.addEventListener('pointerdown', event => {
    pointers.add(event.pointerId);
    if (pointers.size === 1) gesture = { x:event.clientX, y:event.clientY, moved:false, multi:false };
    else if (gesture) gesture.multi = true;
    last = null;
  }, { passive:true });
  canvas.addEventListener('pointermove', event => {
    if (gesture && Math.hypot(event.clientX-gesture.x, event.clientY-gesture.y) > 8) gesture.moved = true;
  }, { passive:true });
  const finish = event => {
    if (!pointers.has(event.pointerId)) return;
    if (gesture && Math.hypot(event.clientX-gesture.x, event.clientY-gesture.y) > 8) gesture.moved = true;
    pointers.delete(event.pointerId);
    if (!pointers.size) {
      last = { valid:!!gesture && !gesture.moved && !gesture.multi && event.type !== 'pointercancel', at:Date.now() };
      gesture = null;
    }
  };
  window.addEventListener('pointerup', finish, { passive:true });
  window.addEventListener('pointercancel', finish, { passive:true });
  return event => event.detail === 0 || (!!last?.valid && Date.now()-last.at < 1000);
}

export function createMobileDetailSheet({ onDismiss = () => {}, enabled = () => true, onLayout = () => {} } = {}) {
  let state = { stage:'idle', key:null };
  let ui = null;
  let syncQueued = false;
  let focusWorld = null;
  let lastLayoutSignature = '';
  let initialBrowseShown = false;
  const compact = () => window.innerWidth <= 1024 && enabled();
  const el = id => document.getElementById(id);
  const usable = () => compact() && el('side-panel') && el('point-detail');

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function ensure() {
    if (ui) return ui;
    const panel = el('side-panel'), detail = el('point-detail'), app = el('app');
    if (!panel || !detail || !app) return null;
    const header = make('div','sn-detail-header');
    header.id = 'sn-detail-header';
    const expand = make('button','sn-detail-expand','View full details');
    expand.type = 'button'; expand.id = 'sn-detail-expand';
    expand.setAttribute('aria-controls','point-detail');
    expand.addEventListener('click', () => change({type:state.stage === 'full' ? 'summary' : 'expand'}));
    const close = make('button','sn-detail-close','×');
    close.type = 'button'; close.id = 'sn-detail-close';
    close.setAttribute('aria-label','Close location details');
    close.addEventListener('click', dismiss);
    header.append(expand, close);
    const summary = make('button','sn-detail-summary');
    summary.id = 'sn-detail-summary'; summary.type = 'button';
    summary.setAttribute('aria-controls','point-detail');
    summary.setAttribute('aria-expanded','false');
    const text = make('span','sn-summary-text');
    const kind = make('span','sn-summary-kind');
    const title = make('span','sn-summary-title');
    const description = make('span','sn-summary-description');
    text.append(kind,title,description);
    const picture = make('span','sn-summary-picture');
    const image = make('img','sn-summary-image');
    image.crossOrigin = 'anonymous'; image.referrerPolicy = 'no-referrer';
    image.decoding = 'async'; image.loading = 'eager';
    const photoCount = make('span','sn-summary-photo-count');
    picture.append(image,photoCount);
    // Reuse the already-rendered full-detail PPE matrix; never infer new rules.
    const ppe = make('span','sn-summary-ppe');
    ppe.hidden = true;
    const ppeHeading = make('span','sn-summary-ppe-heading','PPE REQUIREMENTS');
    const ppeGrid = make('span','sn-summary-ppe-grid');
    ppe.append(ppeHeading,ppeGrid);
    const footer = make('span','sn-summary-footer','View full details →');
    summary.append(text,picture,ppe,footer);
    summary.addEventListener('click', () => change({type:'expand'}));
    image.addEventListener('error', () => { picture.hidden = true; summary.classList.remove('has-photo'); });
    panel.insertBefore(header,detail);
    panel.insertBefore(summary,detail);
    const browse = make('button','sn-details-browse','Location information');
    browse.id = 'sn-details-browse'; browse.type = 'button';
    browse.setAttribute('aria-label','Open location information');
    browse.addEventListener('click', browseLocations);
    app.appendChild(browse);
    ui = { panel, detail, app, header, expand, close, summary, title, kind, description,
      ppe, ppeGrid, picture, image, photoCount, footer, browse };
    const observer = new MutationObserver(() => {
      if (syncQueued) return;
      syncQueued = true;
      queueMicrotask(() => { syncQueued = false; refresh(); });
    });
    observer.observe(detail,{subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:['src','hidden']});
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => updateHeight()).observe(panel);
    }
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && compact() && ['summary','full'].includes(state.stage)) dismiss();
    });
    return ui;
  }

  function updateHeight() {
    if (!ui || !compact() || !['summary','full'].includes(state.stage)) return;
    const rect = ui.panel.getBoundingClientRect();
    const height = Math.round(rect.height);
    const width = Math.round(rect.width);
    const bottomInset = Math.max(0,Math.round(window.innerHeight-rect.bottom));
    ui.app.style.setProperty('--sn-active-detail-height',height+'px');
    const focusKey = focusWorld ? [focusWorld.x,focusWorld.y,focusWorld.z].join(',') : '';
    const signature = [state.stage,state.key,height,width,bottomInset,window.innerWidth,window.innerHeight,focusKey].join('|');
    if (signature === lastLayoutSignature) return;
    lastLayoutSignature = signature;
    onLayout({stage:state.stage,height,width,bottomInset,focusWorld});
  }
  function refresh() {
    if (!ui || !state.key) return;
    const {detail,title,kind,description,ppe,ppeGrid,picture,image,photoCount,summary,footer,expand} = ui;
    const titleText = el('detail-label')?.textContent?.trim() || 'Location';
    title.textContent = titleText;
    kind.textContent = el('detail-chip')?.textContent?.trim() || 'Location';
    const entries = compactPpeEntries(detail);
    // All PPE department summaries share one sheet height, independent of icon count.
    ui.panel.dataset.summaryLayout = entries.length ? 'ppe' : 'default';
    const signature = entries.map(entry => entry.src+'|'+entry.label).join('||');
    if (ppeGrid.dataset.signature !== signature) {
      ppeGrid.replaceChildren();
      for (const entry of entries) {
        const cell = make('span','sn-summary-ppe-cell');
        const icon = make('img','sn-summary-ppe-icon');
        icon.src = entry.src;
        icon.alt = '';
        icon.setAttribute('aria-hidden','true');
        const label = make('span','sn-summary-ppe-label',entry.label);
        cell.append(icon,label);
        ppeGrid.appendChild(cell);
      }
      ppeGrid.dataset.signature = signature;
    }
    ppeGrid.dataset.count = String(entries.length);
    ppe.hidden = entries.length === 0;
    const notes = el('detail-notes')?.textContent?.trim() || '';
    description.textContent = notes || (entries.length ? '' : 'Tap to view location details.');
    description.hidden = !description.textContent;
    summary.setAttribute('aria-label','View full details for '+titleText
      + (entries.length ? '. PPE requirements: '+entries.map(entry=>entry.label).join(', ') : ''));
    const candidates = [...detail.querySelectorAll('#detail-scene-photo[src], #detail-photo[src], #detail-photos img[src]')]
      .filter(img => !img.closest('[hidden]') && img.parentElement?.style.display !== 'none');
    const source = candidates[0];
    const media=detail.querySelector('.scene-photo-gallery-view:not([hidden])');
    const count=Number(media?.dataset.mediaCount)||detail.querySelectorAll('.scene-gallery-thumb').length||candidates.length;
    const videos=Number(media?.dataset.videoCount)||0;
    const label=videos ? (videos===count ? ' video' : ' media item') : ' photo';
    picture.hidden = !source;
    summary.classList.toggle('has-photo', !!source);
    if (source) {
      // Use only the image already authorized and rendered by the detail card.
      const url = source.getAttribute('src');
      if (image.getAttribute('src') !== url) image.src = url;
      image.alt = source.alt || titleText;
      photoCount.textContent = count+label+(count === 1 ? '' : 's');
    } else image.removeAttribute('src');
    footer.textContent = (videos===1 && count===1 ? 'View video' : 'View full details') + (count ? ' · '+count+label+(count===1?'':'s') : '') + ' →';
    expand.textContent = state.stage === 'full' ? '⌄  Summary' : '⌃  Full details';
    expand.setAttribute('aria-expanded',String(state.stage==='full'));
    expand.setAttribute('aria-label',state.stage==='full'?'Collapse to summary':'Expand full location details');
    requestAnimationFrame(updateHeight);
  }

  function apply() {
    const parts = ensure();
    if (!parts) return;
    const {app,panel,detail} = parts;
    const selected = compact() && ['summary','full'].includes(state.stage);
    app.classList.toggle('sn-details-active',selected);
    app.classList.toggle('sn-details-full',selected && state.stage==='full');
    app.classList.toggle('sn-details-dismissed',compact() && state.stage==='closed');
    if (selected) {
      panel.dataset.detailStage = state.stage;
      panel.classList.remove('panel-folded');
      panel.classList.toggle('sheet-mid',state.stage==='summary');
      panel.classList.toggle('sheet-full',state.stage==='full');
      panel.classList.add('detail-open');
      detail.classList.add('visible');
      detail.style.removeProperty('height');
      app.classList.add('sheet-open');
      window._updateCamPresetsBottom?.();
    } else {
      delete panel.dataset.detailStage;
      delete panel.dataset.summaryLayout;
      if (!compact() && state.key) app.classList.add('panel-open');
      if (lastLayoutSignature !== 'closed') {
        lastLayoutSignature = 'closed';
        onLayout({stage:'closed',height:0,width:0,bottomInset:0,focusWorld:null});
      }
    }
    refresh();
  }
  function change(event) {
    const previous = state;
    state = nextDetailState(state,event);
    if(previous.stage==='full' && state.stage!=='full')ui?.detail.querySelectorAll('video').forEach(video=>video.pause());
    apply();
    if (ui && state.stage === 'full' && previous.stage !== 'full') ui.detail.scrollTop = 0;
  }
  function open(key, {focusWorld:nextFocusWorld = null} = {}) {
    if (!usable()) return false;
    // New selections always start in summary even after an expanded card.
    state = {stage:'summary',key:String(key)};
    focusWorld = nextFocusWorld && [nextFocusWorld.x,nextFocusWorld.y,nextFocusWorld.z].every(Number.isFinite)
      ? {x:nextFocusWorld.x,y:nextFocusWorld.y,z:nextFocusWorld.z} : null;
    if (el('detail-notes')?.querySelector('form,textarea,input,select')) state.stage='full';
    apply();
    if (ui) ui.detail.scrollTop = 0;
    return true;
  }
  function repeat(key) {
    if (!usable() || state.key !== String(key) || !['summary','full'].includes(state.stage)) return false;
    change({type:'expand'});
    return true;
  }
  // The visitor starts with the same compact dock shown after dismissing a pin.
  // Run once so a later resize does not close a list the visitor opened manually.
  function initialize() {
    if (initialBrowseShown || state.stage !== 'idle' || !usable()) return false;
    initialBrowseShown = true;
    state = {stage:'closed',key:null};
    apply();
    return true;
  }
  function browseLocations() {
    const parts = ensure();
    if (!parts) return false;
    reset();
    parts.panel.classList.remove('panel-folded','sheet-full');
    parts.panel.classList.add('sheet-mid');
    window.SiteNavPanelState?.openDetail?.();
    window._updateCamPresetsBottom?.();
    return true;
  }
  function reset({preserveFraming = false} = {}) {
    state = {stage:'idle',key:null};
    focusWorld = null;
    if (!ui) return;
    // A department replacement occurs within one input event. Do not send a
    // temporary 'closed' camera target between the old and new selections.
    lastLayoutSignature = preserveFraming ? 'replacing' : 'closed';
    if (!preserveFraming) onLayout({stage:'closed',height:0,width:0,bottomInset:0,focusWorld:null});
    // Keep the existing sheet on screen until the replacement opens; removing
    // its classes here makes the panel collapse and pop back within one tap.
    if (!preserveFraming) {
      delete ui.panel.dataset.detailStage;
      delete ui.panel.dataset.summaryLayout;
      ui.app.classList.remove('sn-details-active','sn-details-full','sn-details-dismissed');
    }
    ui.image.removeAttribute('src');
    ui.detail.scrollTop = 0;
  }
  function dismiss() {
    if (!usable() || !['summary','full'].includes(state.stage)) return false;
    // Existing code cancels detail-photo requests and clears pin highlights.
    onDismiss();
    state = {stage:'closed',key:null};
    focusWorld = null;
    apply();
    return true;
  }
  window.addEventListener('resize', () => { if (!initialize() && ui) apply(); });
  return Object.freeze({initialize,open,repeat,reset,dismiss,browseLocations,refresh,snapshot:()=>({...state}),isCompact:compact});
}
