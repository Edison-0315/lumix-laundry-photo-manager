import {makeLensMap} from './glass-optics.js';
const ns='http://www.w3.org/2000/svg';
const instances=new Set(),cache=new Map();let serial=0,definitions;
let deferUntil=0;
export function prioritizeNavigation(){deferUntil=performance.now()+245}
const preferenceQueries=['(prefers-reduced-transparency: reduce)','(prefers-contrast: more)','(forced-colors: active)'].map(q=>matchMedia(q));
const solid=()=>preferenceQueries.some(q=>q.matches);
function svg(tag,attrs={}){const node=document.createElementNS(ns,tag);for(const [key,value]of Object.entries(attrs))node.setAttribute(key,String(value));return node}
function defs(){
  if(definitions)return definitions;
  const root=svg('svg',{id:'glass-definitions',width:0,height:0,'aria-hidden':true,focusable:false});root.style.cssText='position:fixed;left:0;top:0;pointer-events:none';
  definitions=svg('defs');root.append(definitions);document.body.prepend(root);return definitions;
}
function mapFor(width,height,radius,strength){
  const key=[width,height,radius,strength].join(':');if(cache.has(key))return cache.get(key);
  const map=makeLensMap(width,height,{radius,strength}),canvas=document.createElement('canvas');canvas.width=map.width;canvas.height=map.height;
  // ImageData is CPU-owned; avoid uploading just to synchronously read it back.
  canvas.getContext('2d',{willReadFrequently:true}).putImageData(new ImageData(map.data,map.width,map.height),0,0);
  const pending=new Promise((resolve,reject)=>{
    canvas.toBlob(blob=>{
      if(!blob){reject(new Error('Glass map encoding failed'));return}
      const reader=new FileReader();reader.onload=()=>resolve({url:reader.result,scale:map.scale});reader.onerror=()=>reject(reader.error||new Error('Glass map reading failed'));reader.readAsDataURL(blob);
    },'image/png');
  });
  cache.set(key,pending);while(cache.size>20)cache.delete(cache.keys().next().value);
  pending.catch(()=>{if(cache.get(key)===pending)cache.delete(key)});
  return pending;
}
export function attachGlass(host,{radius,strength=12,blur=10}={}){
  const layer=document.createElement('div');layer.className='lens-backdrop';layer.setAttribute('aria-hidden','true');host.classList.add('lens-surface');host.prepend(layer);
  const id='glass-lens-'+(++serial),filter=svg('filter',{id,filterUnits:'userSpaceOnUse',primitiveUnits:'userSpaceOnUse','color-interpolation-filters':'sRGB'});
  const image=svg('feImage',{result:'lensMap',preserveAspectRatio:'none'}),displace=svg('feDisplacementMap',{in:'SourceGraphic',in2:'lensMap',xChannelSelector:'R',yChannelSelector:'G'});filter.append(image,displace);defs().append(filter);
  let frame=0,timer=0,geometry='',requested='',request=0,destroyed=false;
  const optical=()=>layer.style.backdropFilter=`url("#${id}") blur(${blur}px) saturate(1.2)`;
  function update(){
    clearTimeout(timer);
    cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{
      frame=0;if(destroyed||!host.isConnected)return;
      if(solid()){request++;requested='';layer.style.backdropFilter='none';return}
      const width=host.offsetWidth,height=host.offsetHeight;if(!width||!height){request++;requested='';return}
      const corner=radius??(parseFloat(getComputedStyle(host).borderTopLeftRadius)||18),next=[width,height,corner,strength].join(':');
      if(next===geometry){request++;requested='';optical();return}
      if(next===requested)return;
      const delay=deferUntil-performance.now();
      if(delay>0&&host.classList.contains('workspace-tools')&&!cache.has(next)){
        request++;requested='';timer=setTimeout(update,delay+1);return;
      }
      const ticket=++request;requested=next;
      // Retain the previous map (or CSS material on first display) while encoding.
      mapFor(width,height,corner,strength).then(map=>{
        if(destroyed||ticket!==request)return;
        if(!host.isConnected||solid()){requested='';return;}
        if(host.offsetWidth!==width||host.offsetHeight!==height){requested='';update();return}
        geometry=next;requested='';const margin=Math.ceil(map.scale);
        for(const [key,value]of Object.entries({x:-margin,y:-margin,width:width+margin*2,height:height+margin*2}))filter.setAttribute(key,value);
        for(const [key,value]of Object.entries({x:0,y:0,width,height,href:map.url}))image.setAttribute(key,value);
        displace.setAttribute('scale',map.scale);optical();
      }).catch(()=>{
        if(destroyed||ticket!==request)return;
        requested='';if(!solid()&&!geometry)layer.style.backdropFilter=`blur(${blur}px) saturate(1.2)`;
      });
    });
  }
  const observer=new ResizeObserver(update);observer.observe(host);
  const instance={update,destroy(){destroyed=true;request++;clearTimeout(timer);cancelAnimationFrame(frame);observer.disconnect();filter.remove();layer.remove();host.classList.remove('lens-surface');instances.delete(instance)}};
  instances.add(instance);update();return instance;
}
for(const query of preferenceQueries)query.addEventListener('change',()=>instances.forEach(instance=>instance.update()));
