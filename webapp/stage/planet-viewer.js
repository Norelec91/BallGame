// Three.js WebGL procedural planet viewer — based on dgreenheck/threejs-procedural-planets
// Exposes: window.initPlanetViewer(canvas, params), window.updatePlanetViewer(params), window.destroyPlanetViewer()
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { getRenderer, registerView, setViewActive, setViewportRect } from './webgl-stage.js';

// ── Tunables ───────────────────────────────────────────────────────────────────────
// The JS-side knobs worth tweaking live here. (Shader-internal look constants — atmosphere power/density,
// AO/detail/water strengths, sunset tint — stay inline in their GLSL below.)
const CFG = {
  alienness:      1.0,   // palette: 0 = near-Earth (blue seas/green land), 1 = full Spore (exotic per-planet theme)
  spinSpeed:      0.05,  // planet self-rotation (rad/s) — features spin under a fixed sun
  cloudDrift:     0.02,  // cloud-shell rotation (rad/s)
  cloudRadius:    13.3,  // cloud shell radius (the planet peaks reach ~13.2)
  heightCacheMax: 24,    // per-planet height-texture LRU size
};

let _viewer = null;
let _lastParams = null;
let _registered = false;

// ── Per-planet height-map textures (server-generated equirectangular terrain) ─────────────────────
// Lazy-loaded + LRU-cached by planetId. The shared globe material binds the right texture per planet each
// frame; until a planet's map has loaded the globe renders flat (hasHeight=0) and pops into relief when it
// arrives. Prefetch on dive/selection hides the pop. See game/terrain.py + /planets/{id}/heightmap.png.
const _heightCache = new Map();   // planetId -> { tex, loaded }
const _texLoader = new THREE.TextureLoader();
const _blankHeight = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
_blankHeight.needsUpdate = true;
function _apiBase() {
  const b = window.BALL_SERVER_URL ? window.BALL_SERVER_URL.replace(/\/$/, '') : window.location.origin;
  return b + '/api';
}
function heightEntry(planetId) {
  if (planetId == null) return null;
  let e = _heightCache.get(planetId);
  if (e) { _heightCache.delete(planetId); _heightCache.set(planetId, e); return e; }   // LRU touch
  e = { tex: null, loaded: false };
  const tex = _texLoader.load(
    `${_apiBase()}/planets/${planetId}/heightmap.png`,
    () => { e.loaded = true; },
    undefined,
    () => { e.loaded = false; },   // load failed → stays flat
  );
  tex.wrapS = THREE.RepeatWrapping;      // longitude wraps (seam-free with the 3D-sampled map)
  tex.wrapT = THREE.ClampToEdgeWrapping; // poles
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;   // raw height data, not sRGB colour
  e.tex = tex;
  _heightCache.set(planetId, e);
  // Evict the least-recently-used (won't be the on-screen planets, which are touched every frame).
  while (_heightCache.size > CFG.heightCacheMax) {
    const k = _heightCache.keys().next().value;
    const old = _heightCache.get(k);
    _heightCache.delete(k);
    old.tex?.dispose?.();
  }
  return e;
}
// Bind a planet's height map onto the material (the loaded texture, or the blank fallback while pending).
function bindHeight(pUni, planetId) {
  const e = heightEntry(planetId);
  pUni.heightMap.value = (e && e.loaded) ? e.tex : _blankHeight;
  pUni.hasHeight.value = (e && e.loaded) ? 1.0 : 0.0;
}
export function prefetchHeightmap(planetId) { heightEntry(planetId); }

// Per-frame render driven by the shared stage loop: throttled to half rate, renders the globe into the
// slot's live rect via scissor on the shared renderer (no per-screen canvas).
// Render the globe (disc backdrop + planet) into an explicit rect (CSS px, top-left origin) on the
// shared renderer. Shared by the planet SCREEN (slot rect, via planetFrame) and the in-map dive (the
// galaxy frame calls this directly with the planet's on-screen rect — see galaxy-scene.js).
export function renderPlanetAt(rect, alpha = 1, blend = false) {
  const v = _viewer; if (!v || !rect) return;
  v.controls.update();
  const t = v.clock.getElapsedTime();
  v.pUni.time.value = t;
  if (v.clouds) v.clouds.rotation.y = t * CFG.cloudDrift;   // slow weather drift
  v.pUni.cloudRotY.value = t * CFG.cloudDrift;              // keep cloud shadows aligned with the drift
  v.pUni.planetRotY.value = t * CFG.spinSpeed;             // slow planet self-rotation (features spin under the sun)
  bindHeight(v.pUni, v.planetId);                 // re-bind so hasHeight flips on once the map loads
  // Cross-fade (in-map dive): fade the globe in via material opacity and, when blending, keep the galaxy
  // behind (no colour clear) so the 2D dot progressively becomes the planet. The planet screen passes
  // alpha=1, blend=false → opaque, colour-cleared (unchanged behaviour).
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  v.pUni.uOpacity.value = a;
  const asp = rect.height > 0 ? rect.width / rect.height : 1;
  if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
  if (!setViewportRect(rect)) return;
  v.renderer.setClearColor(0x000000, 0);
  v.renderer.clear(!blend, true, true);           // blend: keep galaxy behind for the cross-fade
  v.renderer.render(v.discScene, v.discCam);      // circular dark backdrop (inscribed circle)
  v.renderer.render(v.scene, v.camera);
}

// Per-frame render for the planet SCREEN: driven by the shared stage loop, throttled to half rate,
// sourced from the slot's CONTENT box (inside the ring) so NDC radius 1 lands on the ring's inner edge.
function planetFrame() {
  const v = _viewer; if (!v) return;
  v._fc++; if (v._fc % 2 !== 0) return;
  const br = v.slotEl.getBoundingClientRect();
  const left = br.left + v.slotEl.clientLeft, top = br.top + v.slotEl.clientTop;
  const width = v.slotEl.clientWidth, height = v.slotEl.clientHeight;
  renderPlanetAt({ left, top, width, height, right: left + width, bottom: top + height });
}

// ── Simplex 3D noise + fractal (Ian McEwan / Ashima Arts) — used for clouds, city lights, detail, water ──
const NOISE_GLSL = /* glsl */`
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x,289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float simplex3(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+2.0*C.xxx;
  vec3 x3=x0-1.0+3.0*C.xxx;
  i=mod(i,289.0);
  vec4 p=permute(permute(permute(
    i.z+vec4(0.0,i1.z,i2.z,1.0))
    +i.y+vec4(0.0,i1.y,i2.y,1.0))
    +i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=1.0/7.0;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fractal3(vec3 v,float sharpness,float period,float persistence,float lacunarity,int octaves){
  float n=0.0,a=1.0,max_amp=0.0,P=period;
  for(int i=0;i<10;i++){
    if(i>=octaves)break;
    n+=a*simplex3(v/P);
    max_amp+=a;
    a*=persistence;
    P/=lacunarity;
  }
  return max_amp>0.0?n/max_amp:0.0;
}
`;

// Equirectangular sampling shared by the vertex + fragment shaders: a 3D direction → height-map UV, using
// the SAME convention as the server (game/terrain.py): u = atan2(z,x)/2π, v = acos(y)/π. Both shaders
// derive UV from the position (not the geometry uv attribute) so the displaced geometry and the fragment
// colours/normals stay perfectly aligned. The 16-bit height is packed in R/G (decode → [0,1]).
const HEIGHT_GLSL = /* glsl */`
const float PI=3.141592653589793;
uniform sampler2D heightMap;
uniform float hasHeight;
uniform float planetRotY;   // planet self-rotation: we spin the SAMPLED feature field, not the mesh, so the
                            // sphere + world lighting stay fixed and the terrain appears to rotate under the sun.
vec3 rotY(vec3 d,float a){ float c=cos(a),s=sin(a); return vec3(c*d.x - s*d.z, d.y, s*d.x + c*d.z); }
vec2 dirToUv(vec3 d){ d=normalize(d); return vec2(atan(d.z,d.x)/(2.0*PI), acos(clamp(d.y,-1.0,1.0))/PI); }
float sampleH(vec3 dir){ vec4 t=texture2D(heightMap, dirToUv(rotY(dir,planetRotY))); return (t.r*256.0+t.g)/257.0; }
`;

// ── Planet vertex shader ──────────────────────────────────────────────────────────
const PLANET_VERT = /* glsl */`
${HEIGHT_GLSL}
attribute vec3 tangent;
uniform float radius;
uniform float amplitude;
varying vec3 fragPosition;
varying vec3 fragNormal;
varying vec3 fragTangent;
varying vec3 fragBitangent;
void main(){
  // Real terrain geometry: displace each vertex by the server-baked height map, so mountains actually rise
  // and the silhouette is genuinely bumpy. Until the map has loaded (hasHeight=0) the globe is a smooth
  // sphere; airless planets show this raw relief, planets with air hide the limb under the atmosphere haze.
  float h = hasHeight>0.5 ? sampleH(position)*amplitude : 0.0;
  vec3 pos=position*(radius+h);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.0);
  fragPosition=position;
  fragNormal=normal;
  fragTangent=tangent;
  fragBitangent=cross(normal,tangent);
}
`;

// ── Planet fragment shader ────────────────────────────────────────────────────────
const PLANET_FRAG = /* glsl */`
${NOISE_GLSL}
${HEIGHT_GLSL}
uniform float radius;
uniform float amplitude;
uniform vec3 uOff;
uniform float uOpacity;
uniform vec3 color1,color2,color3,color4,color5;
uniform float transition2,transition3,transition4,transition5;
uniform float blend12,blend23,blend34,blend45;
uniform float bumpStrength;
uniform float bumpOffset;
uniform float ambientIntensity;
uniform float diffuseIntensity;
uniform float specularIntensity;
uniform float shininess;
uniform vec3 lightDirection;
uniform vec3 lightColor;
uniform float lavaBlend;
uniform float snowLine;
uniform float snowAtmo;
uniform float time;
uniform float poleLine;     // latitude (0..1) where polar ice caps start; from temperature
uniform float cityLights;   // night-side city-light strength (from planet life)
uniform float cloudRotY;    // current cloud rotation (for cloud shadows)
uniform vec3  cloudUOff;    // cloud noise offset (for cloud shadows)
uniform float detail;       // 1 = full screen (extra effects), 0 = cheap in-map globes
uniform vec3  atmoTint;     // atmosphere colour (for the surface rim-light)
uniform float atmoAmt;      // atmosphere intensity (0 = airless → no rim-light)
varying vec3 fragPosition;
varying vec3 fragNormal;
varying vec3 fragTangent;
varying vec3 fragBitangent;
void main(){
  // Terrain height + bump normal from the server-baked height map (was analytic noise). Same cross-product
  // bump math, just texture-sourced; sampleH uses dirToUv so it matches the vertex displacement exactly.
  float h    = hasHeight>0.5 ? sampleH(fragPosition)*amplitude : 0.0;
  vec3 dx=bumpOffset*fragTangent;
  vec3 dy=bumpOffset*fragBitangent;
  float h_dx = hasHeight>0.5 ? sampleH(fragPosition+dx)*amplitude : 0.0;
  float h_dy = hasHeight>0.5 ? sampleH(fragPosition+dy)*amplitude : 0.0;
  vec3 pos=fragPosition*(radius+h);
  vec3 pos_dx=(fragPosition+dx)*(radius+h_dx);
  vec3 pos_dy=(fragPosition+dy)*(radius+h_dy);
  vec3 bumpNormal=normalize(cross(pos_dx-pos,pos_dy-pos));
  vec3 N=normalize(mix(fragNormal,bumpNormal,bumpStrength));
  // High-frequency detail normal: the 512x256 height map is soft, so add fine procedural relief to the
  // shading normal on land (full screen only — invisible on the tiny in-map globes). Rides the spin.
  if(detail>0.5){
    float _df=85.0,_ds=0.012;
    float _dC=simplex3(rotY(fragPosition,planetRotY)*_df);
    float _dU=simplex3(rotY(fragPosition+fragTangent*_ds,planetRotY)*_df);
    float _dV=simplex3(rotY(fragPosition+fragBitangent*_ds,planetRotY)*_df);
    float _landD=smoothstep(transition3,transition3+0.02,h);
    N=normalize(N-0.13*_landD*((_dU-_dC)*fragTangent+(_dV-_dC)*fragBitangent));
  }
  vec3 L=normalize(-lightDirection);
  vec3 V=normalize(cameraPosition-pos);
  vec3 R=normalize(reflect(L,N));
  // Soft wraparound (half-Lambert) diffuse — Spore-style: the terminator is gentle and the light wraps a
  // little past 90°, instead of a hard Lambert cut. Full night still falls to 0 (keeps city lights dark).
  float ndl=dot(N,-L);
  float diffuse=diffuseIntensity*pow(clamp(ndl*0.5+0.5,0.0,1.0),1.6)*smoothstep(-0.35,0.05,ndl);
  float specFalloff=clamp((transition3-h)/transition3,0.0,1.0);
  float specular=max(0.0,specFalloff*specularIntensity*pow(max(0.0,dot(V,R)),shininess));
  float light=ambientIntensity+diffuse+specular;
  vec3 c12=mix(color1,color2,smoothstep(transition2-blend12,transition2+blend12,h));
  vec3 c123=mix(c12,color3,smoothstep(transition3-blend23,transition3+blend23,h));
  vec3 c1234=mix(c123,color4,smoothstep(transition4-blend34,transition4+blend34,h));
  vec3 finalColor=mix(c1234,color5,smoothstep(transition5-blend45,transition5+blend45,h));
  float _sf=1.0-smoothstep(transition3-blend23,transition3+blend23,h);
  if(_sf>0.0&&lavaBlend>0.0){
    float _a=simplex3(fragPosition*6.0+vec3(time*0.04,time*0.02,0.0));
    float _b=simplex3(fragPosition*12.0+vec3(0.0,time*0.05,0.0));
    float _f=clamp((_a+_b*0.5+1.5)/3.0,0.0,1.0);
    vec3 _lc=mix(vec3(0.55,0.02,0.0),mix(vec3(0.95,0.40,0.0),vec3(1.0,0.92,0.2),_f),_f);
    finalColor=mix(finalColor,_lc,_sf*lavaBlend);
  }
  // Snow: starts at mountain peaks (high h), descends as snowLine drops
  // Noise-perturbed edge avoids a clean mathematical line on terrain
  if(snowLine<1.29){
    float _sv=simplex3(fragPosition*6.0)*0.10;
    float _snowF=smoothstep(snowLine+_sv,snowLine+_sv+0.20,h)*snowAtmo;
    if(_snowF>0.0){
      float _sn=simplex3(fragPosition*20.0);
      vec3 _sc=mix(vec3(0.78,0.88,0.96),vec3(0.97,0.98,1.0),clamp(_sn*0.5+0.5,0.0,1.0));
      finalColor=mix(finalColor,_sc,_snowF*0.90);
    }
  }
  // Latitude climate: polar ice caps over land AND sea, fading toward the equator. Caps reach further on
  // cold planets (lower poleLine), need some air (snowAtmo) and vanish on lava worlds (lavaBlend).
  float lat=abs(normalize(fragPosition).y);
  float coldLat=smoothstep(poleLine+simplex3(fragPosition*5.0)*0.05,1.0,lat)*snowAtmo*(1.0-lavaBlend);
  finalColor=mix(finalColor,vec3(0.93,0.96,1.0),clamp(coldLat,0.0,1.0));
  // Subtle latitude biomes (keep the alien per-planet hue): lusher equator, sandy mid-latitudes, drab
  // sub-polar — a gentle modulation of the existing land colour, NOT an Earth recolour.
  float _landB=smoothstep(transition3,transition3+0.03,h);
  if(_landB>0.0){
    float _eq=1.0-smoothstep(0.0,0.45,lat);
    float _mid=smoothstep(0.20,0.45,lat)*(1.0-smoothstep(0.50,0.75,lat));
    float _hi=smoothstep(0.55,0.90,lat);
    vec3 _gray=vec3(dot(finalColor,vec3(0.33)));
    finalColor=mix(finalColor, finalColor*vec3(0.90,1.06,0.85), _eq*_landB*0.16);                 // equator: greener
    finalColor=mix(finalColor, mix(finalColor,_gray,0.35)*vec3(1.12,1.0,0.80), _mid*_landB*0.20);  // mid: sandy
    finalColor=mix(finalColor, mix(finalColor,_gray,0.50)*vec3(1.0,0.98,0.95), _hi*_landB*0.28);    // sub-polar: drab
  }
  // Shoreline: a thin sandy band just above sea level.
  float _beach=smoothstep(transition3,transition3+0.015,h)*(1.0-smoothstep(transition3+0.015,transition3+0.06,h));
  finalColor=mix(finalColor,vec3(0.80,0.72,0.52),_beach*0.6);
  // Water: depth gradient (shallow lighter → abyss darker & bluer) + an animated foam band at the coast.
  float _sea=1.0-smoothstep(transition3-blend23,transition3,h);
  if(_sea>0.0){
    float _depth=clamp((transition3-h)/0.40,0.0,1.0);
    finalColor=mix(finalColor, finalColor*vec3(0.45,0.55,0.78), _sea*_depth*0.7);
    if(detail>0.5){
      float _fn=simplex3(fragPosition*52.0+vec3(time*0.25,0.0,0.0))*0.5+0.5;
      float _foam=_sea*smoothstep(transition3-0.025,transition3,h)*smoothstep(0.40,0.78,_fn);
      finalColor=mix(finalColor, vec3(0.92,0.96,1.0), _foam*0.7);
    }
  }

  vec3 col=light*finalColor*lightColor;

  // Cheap ambient occlusion (everywhere): slopes/valleys (normal tilted off radial) are slightly occluded.
  col*=mix(1.0, clamp(0.35+0.65*dot(N,normalize(fragPosition)),0.0,1.0), 0.6);

  // Cloud shadows (full detail only): darken the terrain under the drifting clouds.
  if(detail>0.5){
    float _ca=cos(-cloudRotY),_sa=sin(-cloudRotY);
    vec3 _rp=vec3(_ca*fragPosition.x-_sa*fragPosition.z,fragPosition.y,_sa*fragPosition.x+_ca*fragPosition.z);
    float _cn=fractal3(_rp*2.2+cloudUOff,1.0,1.0,0.5,2.0,4);
    col*=1.0-0.30*smoothstep(-0.35,0.35,_cn);
  }

  // Water sun-glint: a sharp specular off the sea toward the light, shimmering on the full-screen view.
  if(_sea>0.0){
    float _shim = detail>0.5 ? (0.6+0.4*(simplex3(fragPosition*38.0+vec3(time*0.4,0.0,0.0))*0.5+0.5)) : 1.0;
    col+=vec3(1.0,0.97,0.9)*pow(max(0.0,dot(V,R)),120.0)*_sea*1.3*_shim;
  }

  // Night-side city lights on the land of living planets (emissive, after shading). The pattern rides the
  // rotating feature field (rotY) so the lights stay attached to the land as the planet spins.
  float _cl=cityLights*smoothstep(0.1,-0.2,dot(N,-L))*smoothstep(transition3,transition3+0.05,h);
  if(_cl>0.0){
    col+=vec3(1.0,0.85,0.55)*smoothstep(0.84,0.93,simplex3(rotY(fragPosition,planetRotY)*64.0+uOff))*_cl;
  }

  // Atmospheric rim-light on the SURFACE (Spore-style): the lit edge of the planet catches scattered
  // atmosphere colour, so the day-side limb glows. Fresnel (limb) × lit side × atmosphere amount.
  float _rim=pow(1.0-max(dot(N,V),0.0),2.6)*clamp(ndl,0.0,1.0)*atmoAmt;
  col+=atmoTint*_rim*1.25;

  // Bold, cartoon Spore grade — strong saturation + gentle S-contrast + a touch brighter, keep warm.
  float _luma=dot(col,vec3(0.299,0.587,0.114));
  col=mix(vec3(_luma),col,1.34);
  col=clamp((col-0.5)*1.10+0.5,0.0,2.0)*vec3(1.06,1.02,0.97);

  gl_FragColor=vec4(col,uOpacity);
}
`;

// ── Atmosphere shell vertex shader ────────────────────────────────────────────────
const ATMO_VERT = /* glsl */`
uniform float radius;
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main(){
  vec3 pos=position*radius;
  vec4 wp=modelMatrix*vec4(pos,1.0);
  vWorldPos=wp.xyz;
  vNormalW=normalize(mat3(modelMatrix)*normal);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.0);
}
`;

// ── Atmosphere shell fragment shader ──────────────────────────────────────────────
// Front-faces of a sphere covering the peaks, alpha-blended OVER the planet (not additive): a THIN arc
// of haze concentrated right at the limb (high `power`), transparent over the rest of the disc so the
// surface stays crisp. On the lit side it's opaque enough to HIDE the bumpy silhouette ("Earth from
// space"); the alpha follows day/night so the night limb fades to transparent instead of leaving a flat
// painted blue band. Colour also dims toward the night side.
const ATMO_FRAG = /* glsl */`
uniform vec3 color;
uniform float opacity;
uniform float power;
uniform float density;
uniform vec3 lightDirection;
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main(){
  vec3 N=normalize(vNormalW);
  vec3 V=normalize(cameraPosition-vWorldPos);
  float rim=pow(clamp(1.0-max(dot(N,V),0.0),0.0,1.0),power);   // thin arc, only near the limb
  float band=clamp(rim*density,0.0,1.0);                       // saturates to opaque at the very edge
  vec3 surfDir=normalize(vWorldPos);
  float dotSL=dot(surfDir,normalize(lightDirection));
  float day=smoothstep(-0.15,0.30,dotSL);
  float a=band*opacity*day;                                    // night limb fades out (no painted band)
  vec3 c=color*(0.35+0.65*day);
  // Rayleigh-ish sunset: warm orange tint where the sun grazes the limb (the terminator band), so the
  // atmosphere reads blue on the day side and orange at the day/night boundary.
  float sunset=clamp(1.0-abs(dotSL)*3.5,0.0,1.0);
  c=mix(c,vec3(1.0,0.45,0.18),sunset*0.7);
  c=mix(c,vec3(1.0),pow(rim,4.0)*0.5*day);                     // luminous bloom-ish core at the very lit limb
  gl_FragColor=vec4(c,a);
}
`;

// ── Cloud layer shaders ─────────────────────────────────────────────────────────────
// A thin patchy white shell just above the surface — procedural fractal noise (not sprites), lit by the
// sun and fading on the night side, drifting via a slow mesh rotation. This is the detail that sells
// "Earth from space" over a bare blue marble.
const CLOUD_VERT = /* glsl */`
uniform float radius;
varying vec3 vObjPos;
varying vec3 vNormalW;
void main(){
  vObjPos=position;
  vNormalW=normalize(mat3(modelMatrix)*normal);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position*radius,1.0);
}
`;

const CLOUD_FRAG = /* glsl */`
${NOISE_GLSL}
uniform float opacity;
uniform vec3 uOff;
uniform vec3 tint;
uniform vec3 lightDirection;
varying vec3 vObjPos;
varying vec3 vNormalW;
void main(){
  float n=fractal3(vObjPos*2.1+uOff,1.0,1.0,0.5,2.0,4);  // lower freq → larger, softer cloud masses
  float c=smoothstep(-0.45,0.28,n);                      // wider band → softer/puffier, fuller cover
  vec3 N=normalize(vNormalW);
  float day=max(0.0,dot(N,normalize(lightDirection)));
  float a=c*opacity*smoothstep(-0.05,0.35,day);          // clouds fade out on the night side (a touch later)
  vec3 col=mix(vec3(1.0),tint,0.8);                      // clearly tinted by the planet, still light
  gl_FragColor=vec4(col*(0.4+0.6*day),a);                // brighter even toward the terminator
}
`;

// ── Glow shell fragment shader (fake bloom) ─────────────────────────────────────────
// Back-faces of a sphere a bit larger than the haze, ADDITIVE: a soft wide Fresnel (low power) at low
// opacity so the atmosphere glow bleeds outward beyond the planet, brightest on the lit side. Reuses
// ATMO_VERT. Stencil-clipped to the disc, so it can't extend past the slot circle (no post-processing).
const GLOW_FRAG = /* glsl */`
uniform vec3 color;
uniform float opacity;
uniform float power;
uniform vec3 lightDirection;
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main(){
  vec3 N=normalize(vNormalW);
  vec3 V=normalize(cameraPosition-vWorldPos);
  float rim=pow(clamp(1.0-abs(dot(N,V)),0.0,1.0),power);
  vec3 surfDir=normalize(vWorldPos);
  float day=smoothstep(-0.10,0.40,dot(surfDir,normalize(lightDirection)));
  gl_FragColor=vec4(color,rim*opacity*(0.2+0.8*day));
}
`;

// Fixed color palettes for the temperature extremes (hot lava worlds / cold ice worlds).
const LAVA_COLORS = [[0.02,0.01,0.01],[0.12,0.03,0.01],[0.30,0.07,0.01],[0.75,0.22,0.03],[0.98,0.55,0.05]];
const ICE_COLORS  = [[0.05,0.07,0.14],[0.14,0.20,0.32],[0.30,0.40,0.55],[0.52,0.64,0.76],[0.74,0.83,0.92]];

const _wrapHue = (x) => ((x % 360) + 360) % 360;
// Lerp an EARTH target hue toward the per-planet ALIEN hue along the shortest arc, scaled by CFG.alienness
// (0 = stay Earth-like, 1 = full per-planet exotic theme).
const _alienHue = (earth, alien) => _wrapHue(earth + ((((alien - earth) % 360) + 540) % 360 - 180) * CFG.alienness);

// ── Per-planet color and geometry helpers ─────────────────────────────────────────
function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r)      h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else                h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1/6) return p + (q - p) * 6 * t;
    if (t < 1/2) return q;
    if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
    return p;
  };
  return [hue2rgb(h + 1/3), hue2rgb(h), hue2rgb(h - 1/3)];
}

function setHue(rgb, targetHue) {
  const [, , l] = rgbToHsl(...rgb);
  const s = 0.45 + l * 0.2;
  return hslToRgb((targetHue / 360 + 1) % 1, s, l);
}

// Per-planet hue triad fallback (when a planet has no stored hues). Terrain shape now comes from the
// server height map, so the old noise params (period/sharpness/…) are gone; only the hues matter here.
function planetSeed(id) {
  const sid = Math.abs(id);
  const hue = (sid * 222.492) % 360;  // golden-angle variant; avoids hue clusters at low IDs
  return {
    hue,
    hue2: (hue + 120 + (sid * 11.3 % 30) - 15 + 360) % 360,
    hue3: (hue + 240 + (sid * 17.7 % 30) - 15 + 360) % 360,
  };
}

function biomeParams(atmosphere, temperature, grass, plants, trees, planetId = 0, hues = null) {
  const t = Math.min(Math.max(temperature, 0), 100) / 100;
  const a = Math.min(Math.max(atmosphere, 0), 100) / 100;
  const lerpArr = (A, B, f) => A.map((v, i) => v * (1 - f) + B[i] * f);

  // Quadratic blend toward lava (temp 75→99) and ice (temp 25→0) — no hard jumps
  const lavaBlend = t >= 75/100 ? Math.pow((temperature - 75) / 25, 2) : 0;
  const iceBlend  = t <= 25/100 ? Math.pow((25 - temperature) / 25, 2) : 0;
  let colors, amb, diff, spec, shin;

  if (lavaBlend >= 1) {
    colors = LAVA_COLORS.map(c => [...c]);
    amb = 0.06; diff = 0.90; spec = 1.50; shin = 12;
  } else if (iceBlend >= 1) {
    colors = ICE_COLORS.map(c => [...c]);
    amb = 0.04; diff = 0.96; spec = 0.10; shin = 5;
  } else {
    const huev = hues || planetSeed(planetId);
    const c01 = (x) => Math.min(1, Math.max(0, x));
    // Per-planet exotic theme (full spectrum) — at ALIENNESS=1 sea/land/atmosphere all derive from it via
    // FIXED harmonious offsets, so the planet is alien & colourful yet internally coordinated (no clash).
    const theme = (huev.hue ?? 0);
    const warm  = c01((temperature - 50) / 30);   // temperate → hot
    const cold  = c01((50 - temperature) / 35);   // temperate → cold
    const seaW  = Math.pow(Math.sin(t * Math.PI), 0.8);
    const satBoost = 0.5 + CFG.alienness * 0.32;   // ~0.82 at full alien (Spore-saturated)

    // Sea: theme hue (earth=blue at ALIENNESS 0); shallows shifted toward teal; desaturates at temp extremes.
    const seaHue = _alienHue(210, theme);
    const seaSat = c01((satBoost - cold * 0.15) * (0.45 + 0.55 * seaW));
    const sea0 = hslToRgb(seaHue / 360, seaSat, 0.14);                          // deep
    const sea1 = hslToRgb(_wrapHue(seaHue + 14) / 360, seaSat * 0.95, 0.34);    // shallows: lighter, teal-shifted

    // Land: theme + a per-planet offset (130–190°, varied by hue2) → split-complementary contrast with the
    // sea, each planet a bit different. Vegetation tints it green below; warm → savanna ochre, cold → tundra.
    const landOff = 130 + ((huev.hue2 ?? 0) / 360) * 60;
    const landHue = _alienHue(110, theme + landOff);
    const landSat = c01(satBoost - 0.05);
    let low  = hslToRgb(landHue / 360, landSat, 0.44);
    let mid  = hslToRgb(_wrapHue(landHue - 8) / 360, landSat * 0.9, 0.36);
    let peak = hslToRgb(_wrapHue(landHue + 12) / 360, landSat * 0.5, 0.52);     // peaks lighter, less saturated
    low  = lerpArr(low,  hslToRgb(42 / 360, 0.55, 0.52), warm * 0.4);           // savanna ochre
    mid  = lerpArr(mid,  hslToRgb(38 / 360, 0.50, 0.42), warm * 0.35);
    low  = lerpArr(low,  hslToRgb(landHue / 360, 0.12, 0.60), cold * 0.5);      // pale tundra
    mid  = lerpArr(mid,  hslToRgb(landHue / 360, 0.12, 0.52), cold * 0.5);
    peak = lerpArr(peak, hslToRgb(landHue / 360, 0.06, 0.66), cold * 0.4);

    colors = [sea0, sea1, low, mid, peak];
    // Blend seed colors toward lava/ice palette
    if (lavaBlend > 0)
      colors = colors.map((c, i) => lerpArr(c, LAVA_COLORS[i], lavaBlend));
    else if (iceBlend > 0)
      colors = colors.map((c, i) => lerpArr(c, ICE_COLORS[i], iceBlend));
    const blend = lavaBlend + iceBlend;
    const tAmb  = lavaBlend > 0 ? 0.06 : 0.04;
    const tSpec = lavaBlend > 0 ? 1.50 : 0.10;
    const tShin = lavaBlend > 0 ? 12   : 5;
    const bAmb  = 0.04 + a * 0.02;
    const bSpec = 0.3 + (1 - a) * 0.4;
    const bShin = 5 + t * 10;
    amb  = bAmb  + (tAmb  - bAmb)  * blend;
    diff = 0.90;
    spec = bSpec + (tSpec - bSpec) * blend;
    shin = bShin + (tShin - bShin) * blend;
  }

  // Vegetation tints each layer toward green while preserving the planet's own lightness,
  // so each planet has a unique-colored vegetation rather than uniform green.
  const grassF = Math.min(grass, 5) / 5;
  const plantF = Math.min(plants, 5) / 5;
  const treeF  = Math.min(trees, 5) / 5;
  if (grassF > 0) colors[2] = lerpArr(colors[2], setHue(colors[2],  85), grassF * 0.40);
  if (plantF > 0) colors[3] = lerpArr(colors[3], setHue(colors[3], 115), plantF * 0.40);
  if (treeF  > 0) colors[4] = lerpArr(colors[4], setHue(colors[4], 135), treeF  * 0.40);

  // Snow line: quadratic like iceBlend/lavaBlend, starts at temp 65, full coverage at temp 0
  const snowBlend = temperature < 65 ? Math.pow((65 - temperature) / 65, 2) : 0;
  const snowLine  = 1.30 - 1.70 * snowBlend;
  // Snow requires atmosphere — no air = no precipitation, only bare ice
  const snowAtmo  = Math.pow(a, 0.4);

  // Atmosphere + clouds, coordinated with the planet theme. Atmosphere echoes the sea hue (theme), vivid,
  // and shifts toward orange on hot worlds. Clouds stay light with just a faint theme tint.
  const huev2 = hues || planetSeed(planetId);
  const c01b = (x) => Math.min(1, Math.max(0, x));
  // Atmosphere echoes the sea but is nudged per planet by hue3 (±25°) so worlds vary; orange when hot.
  const atmoHueX = _alienHue(205, (huev2.hue ?? 0) + (((huev2.hue3 ?? 0) / 360) - 0.5) * 50);
  const warmA = c01b((temperature - 50) / 30);
  const atmoColor = lerpArr(hslToRgb(atmoHueX / 360, 0.55 + CFG.alienness * 0.2, 0.58), hslToRgb(28 / 360, 0.72, 0.55), warmA * 0.5);
  const cloudTint = hslToRgb(atmoHueX / 360, 0.22, 0.78);   // light clouds, faint theme tint

  return {
    colors,
    b12: 0.10,  b23: 0.10,  b34: 0.10,  b45: 0.15,
    amb, diff, spec, shin, cloudTint, lavaBlend, snowLine, snowAtmo,
    // Atmosphere halo: absent at 0, then grows gradually with the atmosphere stat — both in intensity
    // (atmoGlow) and in THICKNESS: the rim widens inward (lower atmoPower) and the shell reaches further
    // out (atmoRadius). Colour is the curated blue/teal (orange when hot) computed above.
    atmoColor,
    atmoGlow:   atmosphere > 0 ? Math.min(1, a) : 0,   // ramps from ~0 (no instant pop at atmosphere 1)
    atmoPower:  11.0 - a * 2.0,   // very thin rim; only slightly wider at full air
    atmoRadius: 13.32 + a * 0.3,  // 13.32 → 13.62 at full air; always covers peaks ~13.2
    // White cloud cover: ramps from ~0 with the air (no floor/threshold pop); fuller coverage now.
    cloudAmt:  atmosphere > 0 ? Math.min(0.95, a * 1.1) : 0,
    // Latitude where polar ice caps start (cold planet → lower → caps reach the equator; hot → ~1, none).
    poleLine:  Math.min(1, 0.55 + t * 0.45),
    // Night-side city-light strength from the planet's life (barren planets stay dark).
    cityLights: Math.min(0.8, (grass + plants + trees) / 12),
  };
}

function _seaLevel(atmosphere) {
  const f = Math.min(Math.max(atmosphere, 0), 100) / 100;
  return f * f * 1.50 - 0.20;
}

// ── Atmosphere shell (limb haze) ───────────────────────────────────────────────────
// A single transparent front-face sphere that always covers the peaks (planet reaches ~13.2). Cheap (one
// mesh) → runs on the in-map dive globes too. radius / power / opacity are driven per planet each frame
// so the halo grows with the atmosphere stat (thicker band + bigger shell); atmoGlow is 0 for airless.
function buildAtmoShell(bp, scene, lightDir) {
  const aUni = {
    radius:        { value: bp.atmoRadius },
    color:         { value: new THREE.Color(...bp.atmoColor) },
    opacity:       { value: bp.atmoGlow },
    power:         { value: bp.atmoPower },   // limb falloff: high → thin arc; low → wide band
    density:       { value: 4.0 },            // pushes the lit edge fully opaque so the silhouette is hidden
    lightDirection:{ value: lightDir },
  };
  const aMat = new THREE.ShaderMaterial({
    uniforms:       aUni,
    vertexShader:   ATMO_VERT,
    fragmentShader: ATMO_FRAG,
    side:           THREE.FrontSide,
    blending:       THREE.NormalBlending,   // alpha OVER the planet → occludes the limb relief
    depthWrite:     false,
    transparent:    true,
  });
  // Clip to the disc's stencil circle (same as the planet) so the haze isn't cut square at the scissor.
  aMat.stencilWrite = true; aMat.stencilFunc = THREE.EqualStencilFunc; aMat.stencilRef = 1;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), aMat);
  mesh.renderOrder = 1;   // after the planet (blends over it)
  mesh.visible = bp.atmoGlow > 0;   // airless planets: no haze, raw rocky silhouette
  scene.add(mesh);
  return { atmoShell: mesh, aUni };
}

// ── Cloud layer ────────────────────────────────────────────────────────────────────
// A patchy white shell just above the peaks (below the haze), procedural noise offset per planet by
// uOff. Drifts via a slow mesh rotation set each frame. Always built; opacity is driven per planet
// (cloudAmt is 0 for low-air planets).
function buildClouds(bp, scene, lightDir, uOff) {
  const cUni = {
    radius:        { value: CFG.cloudRadius },
    opacity:       { value: bp.cloudAmt },
    uOff:          { value: uOff.clone() },   // own copy so per-planet updates don't alias pUni.uOff
    tint:          { value: new THREE.Color(...bp.cloudTint) },   // light clouds, faint theme tint
    lightDirection:{ value: lightDir },
  };
  const cMat = new THREE.ShaderMaterial({
    uniforms:       cUni,
    vertexShader:   CLOUD_VERT,
    fragmentShader: CLOUD_FRAG,
    side:           THREE.FrontSide,
    blending:       THREE.NormalBlending,
    depthWrite:     false,
    transparent:    true,
  });
  cMat.stencilWrite = true; cMat.stencilFunc = THREE.EqualStencilFunc; cMat.stencilRef = 1;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), cMat);
  mesh.renderOrder = 0.5;   // between the planet (0) and the haze (1)
  mesh.visible = bp.cloudAmt > 0;
  scene.add(mesh);
  return { clouds: mesh, cUni };
}

// ── Glow shell (fake bloom) ──────────────────────────────────────────────────────────
// A soft additive halo a bit larger than the haze, so the atmosphere glow bleeds outward beyond the
// planet. Cheap (one additive sphere); driven per planet from atmoColor/atmoGlow.
function buildGlowShell(bp, scene, lightDir) {
  const gUni = {
    radius:        { value: bp.atmoRadius + 0.8 },
    color:         { value: new THREE.Color(...bp.atmoColor) },
    opacity:       { value: bp.atmoGlow * 0.7 },
    power:         { value: 2.0 },   // low → wide, soft glow that bleeds outward
    lightDirection:{ value: lightDir },
  };
  const gMat = new THREE.ShaderMaterial({
    uniforms:       gUni,
    vertexShader:   ATMO_VERT,
    fragmentShader: GLOW_FRAG,
    side:           THREE.BackSide,
    blending:       THREE.AdditiveBlending,
    depthWrite:     false,
    transparent:    true,
  });
  gMat.stencilWrite = true; gMat.stencilFunc = THREE.EqualStencilFunc; gMat.stencilRef = 1;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), gMat);
  mesh.renderOrder = 2;   // after the haze
  mesh.visible = bp.atmoGlow > 0;
  scene.add(mesh);
  return { glowShell: mesh, gUni };
}

// ── Public API ────────────────────────────────────────────────────────────────────
window.initPlanetViewer = function(slotEl, {
  planetId = 0, atmosphere = 0, temperature = 0,
  grass = 0, plants = 0, trees = 0,
  hue = null, hue2 = null, hue3 = null,
} = {}, opts = {}) {
  _lastParams = { slotEl, planetId, atmosphere, temperature, grass, plants, trees, hue, hue2, hue3 };

  window.destroyPlanetViewer();

  // Shared WebGL stage: render the globe into the slot's rect (scissor) on the single persistent
  // renderer instead of a per-screen canvas. slotEl is the .planet-viewer element — it sources the
  // viewport rect and hosts the OrbitControls gestures (it sits in the DOM overlay above the stage).
  const renderer = getRenderer();

  const scene = new THREE.Scene();

  // Circular clip (screen-space): an INVISIBLE stencil mask at the slot's inscribed circle so the globe +
  // atmosphere clip to the circle (no square scissor corners). No dark backdrop fill any more — the area
  // around the globe stays transparent, so the planet floats over the galaxy (in-map) / page (screen)
  // instead of sitting inside a black disc ("alone nero").
  const discScene = new THREE.Scene();
  discScene.add(new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({
    depthWrite: false, colorWrite: false,
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
  })));
  const discCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, 0, 42);

  const controls = new OrbitControls(camera, slotEl);
  controls.enableDamping    = true;
  controls.dampingFactor    = 0.06;
  controls.autoRotate       = false;
  controls.autoRotateSpeed  = 0.4;
  controls.enablePan        = false;
  controls.enableZoom       = false;
  controls.minPolarAngle    = Math.PI * 0.15;
  controls.maxPolarAngle    = Math.PI * 0.85;

  const sid  = Math.abs(planetId) % 1000;
  const uOff = new THREE.Vector3(
    (sid * 0.137) % 3.0,
    (sid * 0.251) % 3.0,
    (sid * 0.493) % 3.0,
  );

  const hues = (hue !== null && hue2 !== null && hue3 !== null) ? { hue, hue2, hue3 } : null;
  const bp = biomeParams(atmosphere, temperature, grass, plants, trees, planetId, hues);
  const lightDir = new THREE.Vector3(1, 1, 1);

  // Sea level: quadratic with atmosphere. atmo=0 → no sea, atmo=99 → fully submerged.
  // All transitions are offsets from seaLevel so they stay ordered (t2<t3<t4<t5).
  const sl = _seaLevel(atmosphere);
  const pUni = {
    radius:           { value: 12.0  },   // sphere radius; terrain height (0..amplitude) is added on top
    amplitude:        { value: 1.2   },   // max displacement of the server height map
    bumpStrength:     { value: 1.0   },
    bumpOffset:       { value: 0.001 },
    uOff:             { value: uOff  },
    color1:           { value: new THREE.Color(...bp.colors[0]) },
    color2:           { value: new THREE.Color(...bp.colors[1]) },
    color3:           { value: new THREE.Color(...bp.colors[2]) },
    color4:           { value: new THREE.Color(...bp.colors[3]) },
    color5:           { value: new THREE.Color(...bp.colors[4]) },
    transition2:      { value: sl - 0.15 },
    transition3:      { value: sl        },
    transition4:      { value: sl + 0.30 },
    transition5:      { value: sl + 0.70 },
    blend12:          { value: bp.b12 },
    blend23:          { value: bp.b23 },
    blend34:          { value: bp.b34 },
    blend45:          { value: bp.b45 },
    ambientIntensity: { value: bp.amb  },
    diffuseIntensity: { value: bp.diff },
    specularIntensity:{ value: bp.spec },
    shininess:        { value: bp.shin },
    lightDirection:   { value: lightDir },
    lightColor:       { value: new THREE.Color(1, 1, 1) },
    lavaBlend:        { value: bp.lavaBlend },
    snowLine:         { value: bp.snowLine  },
    snowAtmo:         { value: bp.snowAtmo  },
    time:             { value: 0.0          },
    uOpacity:         { value: 1.0          },
    poleLine:         { value: bp.poleLine   },
    cityLights:       { value: bp.cityLights },
    cloudRotY:        { value: 0.0           },
    cloudUOff:        { value: uOff.clone()  },   // matches the cloud noise offset (cloud shadows)
    detail:           { value: 1.0           },   // full screen; in-map sets 0 (skips cloud shadows)
    heightMap:        { value: _blankHeight  },   // server-baked terrain; bound per planet (bindHeight)
    hasHeight:        { value: 0.0           },
    planetRotY:       { value: 0.0           },   // slow self-rotation (set per frame)
    atmoTint:         { value: new THREE.Color(...bp.atmoColor) },   // surface rim-light colour
    atmoAmt:          { value: bp.atmoGlow },
  };

  const pGeo = new THREE.SphereGeometry(1, 64, 64);
  pGeo.computeTangents();
  const pMat = new THREE.ShaderMaterial({
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
    uniforms: pUni,
    transparent: true,   // uOpacity drives the in-map dive cross-fade (planet screen passes 1.0)
  });
  // Clip to the disc's stencil circle (drawn only where the backdrop disc wrote stencil = 1).
  pMat.stencilWrite = true; pMat.stencilFunc = THREE.EqualStencilFunc; pMat.stencilRef = 1;
  scene.add(new THREE.Mesh(pGeo, pMat));
  bindHeight(pUni, planetId);   // start loading this planet's terrain map (flat until it arrives)

  const clock = new THREE.Clock(true);

  const atmo = buildAtmoShell(bp, scene, lightDir);
  const cloud = buildClouds(bp, scene, lightDir, uOff);
  const glow = buildGlowShell(bp, scene, lightDir);

  _viewer = { renderer, controls, scene, camera, slotEl, discScene, discCam, pUni, pGeo, pMat, lightDir, clock,
    atmoShell: atmo.atmoShell, aUni: atmo.aUni, clouds: cloud.clouds, cUni: cloud.cUni,
    glowShell: glow.glowShell, gUni: glow.gUni, planetId, hues, _fc: 0 };

  if (!_registered) { registerView('planet', { frame: planetFrame }); _registered = true; }
  if (opts.activate !== false) setViewActive('planet', true);   // in-map dive passes {activate:false}
};

window.updatePlanetViewer = function({
  planetId = null, atmosphere = 0, temperature = 0,
  grass = 0, plants = 0, trees = 0,
  hue = null, hue2 = null, hue3 = null,
} = {}) {
  if (!_viewer) return;
  const { pUni } = _viewer;

  if (planetId !== null && planetId !== _viewer.planetId) {
    const sid = Math.abs(planetId) % 1000;
    pUni.uOff.value.set(
      (sid * 0.137) % 3.0,
      (sid * 0.251) % 3.0,
      (sid * 0.493) % 3.0,
    );
    if (_viewer.cUni) _viewer.cUni.uOff.value.copy(pUni.uOff.value);   // clouds get the same per-planet offset
    pUni.cloudUOff.value.copy(pUni.uOff.value);                        // and the cloud-shadow sampler
    _viewer.controls.reset();
    _viewer.planetId = planetId;
  }

  const effectivePlanetId = planetId ?? _viewer.planetId;
  if (hue !== null && hue2 !== null && hue3 !== null) _viewer.hues = { hue, hue2, hue3 };

  const bp = biomeParams(atmosphere, temperature, grass, plants, trees, effectivePlanetId, _viewer.hues);

  // Update color layer uniforms
  pUni.color1.value.setRGB(...bp.colors[0]);
  pUni.color2.value.setRGB(...bp.colors[1]);
  pUni.color3.value.setRGB(...bp.colors[2]);
  pUni.color4.value.setRGB(...bp.colors[3]);
  pUni.color5.value.setRGB(...bp.colors[4]);

  // Update lighting uniforms
  pUni.ambientIntensity.value  = bp.amb;
  pUni.diffuseIntensity.value  = bp.diff;
  pUni.specularIntensity.value = bp.spec;
  pUni.shininess.value         = bp.shin;
  pUni.lavaBlend.value         = bp.lavaBlend;
  pUni.snowLine.value          = bp.snowLine;
  pUni.snowAtmo.value          = bp.snowAtmo;
  pUni.poleLine.value          = bp.poleLine;
  pUni.cityLights.value        = bp.cityLights;
  pUni.atmoTint.value.setRGB(...bp.atmoColor);
  pUni.atmoAmt.value           = bp.atmoGlow;

  // Update sea level based on atmosphere
  const sl = _seaLevel(atmosphere);
  pUni.transition2.value = sl - 0.15;
  pUni.transition3.value = sl;
  pUni.transition4.value = sl + 0.30;
  pUni.transition5.value = sl + 0.70;

  // Drive the atmosphere haze: colour + intensity + thickness from the biome (no rebuild).
  if (_viewer.aUni) {
    _viewer.aUni.opacity.value = bp.atmoGlow;
    _viewer.aUni.color.value.setRGB(...bp.atmoColor);
    _viewer.aUni.power.value = bp.atmoPower;
    _viewer.aUni.radius.value = bp.atmoRadius;
    _viewer.atmoShell.visible = bp.atmoGlow > 0;
  }
  // Drive the cloud layer.
  if (_viewer.cUni) {
    _viewer.cUni.opacity.value = bp.cloudAmt;
    _viewer.cUni.tint.value.setRGB(...bp.cloudTint);
    _viewer.clouds.visible = bp.cloudAmt > 0;
  }
  // Drive the glow shell (fake bloom): soft outer halo from the atmosphere colour/intensity.
  if (_viewer.gUni) {
    _viewer.gUni.opacity.value = bp.atmoGlow * 0.7;
    _viewer.gUni.color.value.setRGB(...bp.atmoColor);
    _viewer.gUni.radius.value = bp.atmoRadius + 0.8;
    _viewer.glowShell.visible = bp.atmoGlow > 0;
  }
};

window.destroyPlanetViewer = function() {
  if (!_viewer) return;
  const v = _viewer;
  _viewer = null;
  v.controls.dispose();
  if (v.atmoShell) {
    v.atmoShell.geometry.dispose();
    v.atmoShell.material.dispose();
  }
  if (v.clouds) {
    v.clouds.geometry.dispose();
    v.clouds.material.dispose();
  }
  if (v.glowShell) {
    v.glowShell.geometry.dispose();
    v.glowShell.material.dispose();
  }
  v.pMat.dispose();
  v.pGeo.dispose();
  v.discScene?.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
  // The renderer is shared (owned by webgl-stage); never dispose it here.
};

window.pausePlanetViewer = function() { setViewActive('planet', false); };

window.resumePlanetViewer = function() { if (_viewer) setViewActive('planet', true); };

// ── In-map dive globes (galaxy map) ──────────────────────────────────────────────
// One shared viewer is built once (no DOM slot, NOT driven by the stage 'planet' view) and re-skinned
// per planet by renderPlanetParamsAt — including the atmosphere limb glow (cheap single shell) — drawn
// directly from the galaxy frame: single render loop, many planets per frame.
export function ensurePlanetField() {
  if (_viewer) return;
  window.initPlanetViewer(document.createElement('div'), { atmosphere: 0 }, { activate: false });
}

// Set the shared sphere uniforms for `params` (terrain seed + biome colours + sea level). No
// OrbitControls — meant to be called once per visible planet, every frame.
// Per-planet uniform values, computed ONCE per planetId and cached — the heavy biomeParams/seed work
// never re-runs per frame (key win for low-end phones); applying is then just plain uniform writes.
const _fieldUniformCache = new Map();
function fieldUniformValues({ planetId = 0, atmosphere = 0, temperature = 0, grass = 0, plants = 0, trees = 0, hue = null, hue2 = null, hue3 = null } = {}) {
  let u = _fieldUniformCache.get(planetId);
  if (u) return u;
  const sid = Math.abs(planetId) % 1000;
  const hues = (hue !== null && hue2 !== null && hue3 !== null) ? { hue, hue2, hue3 } : null;
  const bp = biomeParams(atmosphere, temperature, grass, plants, trees, planetId, hues);
  const sl = _seaLevel(atmosphere);
  u = {
    ox: (sid * 0.137) % 3.0, oy: (sid * 0.251) % 3.0, oz: (sid * 0.493) % 3.0,
    colors: bp.colors, amb: bp.amb, diff: bp.diff, spec: bp.spec, shin: bp.shin,
    lavaBlend: bp.lavaBlend, snowLine: bp.snowLine, snowAtmo: bp.snowAtmo,
    t2: sl - 0.15, t3: sl, t4: sl + 0.30, t5: sl + 0.70,
    atmoColor: bp.atmoColor, atmoGlow: bp.atmoGlow, atmoPower: bp.atmoPower, atmoRadius: bp.atmoRadius,
    cloudAmt: bp.cloudAmt, cloudTint: bp.cloudTint, poleLine: bp.poleLine, cityLights: bp.cityLights,
  };
  _fieldUniformCache.set(planetId, u);
  return u;
}

function applyPlanetUniforms(pUni, params) {
  const u = fieldUniformValues(params);
  pUni.uOff.value.set(u.ox, u.oy, u.oz);
  pUni.color1.value.setRGB(u.colors[0][0], u.colors[0][1], u.colors[0][2]);
  pUni.color2.value.setRGB(u.colors[1][0], u.colors[1][1], u.colors[1][2]);
  pUni.color3.value.setRGB(u.colors[2][0], u.colors[2][1], u.colors[2][2]);
  pUni.color4.value.setRGB(u.colors[3][0], u.colors[3][1], u.colors[3][2]);
  pUni.color5.value.setRGB(u.colors[4][0], u.colors[4][1], u.colors[4][2]);
  pUni.ambientIntensity.value = u.amb; pUni.diffuseIntensity.value = u.diff;
  pUni.specularIntensity.value = u.spec; pUni.shininess.value = u.shin;
  pUni.lavaBlend.value = u.lavaBlend; pUni.snowLine.value = u.snowLine; pUni.snowAtmo.value = u.snowAtmo;
  pUni.transition2.value = u.t2; pUni.transition3.value = u.t3;
  pUni.transition4.value = u.t4; pUni.transition5.value = u.t5;
  pUni.poleLine.value = u.poleLine; pUni.cityLights.value = u.cityLights;
  pUni.atmoTint.value.setRGB(u.atmoColor[0], u.atmoColor[1], u.atmoColor[2]);
  pUni.atmoAmt.value = u.atmoGlow;
  pUni.detail.value = 0.0;  // in-map: skip the expensive full-screen-only effects (cloud shadows, foam, detail)
  bindHeight(pUni, params.planetId);   // per-planet terrain map (flat until loaded)
}

// Draw one planet's globe into `rect` at `alpha`, blended over the galaxy (cross-fade), re-skinning the
// shared viewer first. Sphere + haze + clouds + glow (cloud shadows are skipped in-map via detail=0).
export function renderPlanetParamsAt(rect, params, alpha = 1) {
  const v = _viewer; if (!v || !rect) return;
  applyPlanetUniforms(v.pUni, params);
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  const t = v.clock.getElapsedTime();
  // Atmosphere haze + clouds per planet, faded in with the globe during the dive cross-fade.
  if (v.aUni) {
    const u = fieldUniformValues(params);
    v.atmoShell.visible = u.atmoGlow > 0;
    v.aUni.color.value.setRGB(u.atmoColor[0], u.atmoColor[1], u.atmoColor[2]);
    v.aUni.opacity.value = u.atmoGlow * a;
    v.aUni.power.value = u.atmoPower;
    v.aUni.radius.value = u.atmoRadius;
    if (v.cUni) {
      v.clouds.visible = u.cloudAmt > 0;
      v.cUni.opacity.value = u.cloudAmt * a;
      v.cUni.uOff.value.set(u.ox, u.oy, u.oz);
      v.cUni.tint.value.setRGB(u.cloudTint[0], u.cloudTint[1], u.cloudTint[2]);
      v.clouds.rotation.y = t * CFG.cloudDrift;
    }
    if (v.gUni) {
      v.glowShell.visible = u.atmoGlow > 0;
      v.gUni.color.value.setRGB(u.atmoColor[0], u.atmoColor[1], u.atmoColor[2]);
      v.gUni.opacity.value = u.atmoGlow * 0.7 * a;
      v.gUni.radius.value = u.atmoRadius + 0.8;
    }
  }
  v.pUni.uOpacity.value = a;
  v.pUni.time.value = t;
  v.pUni.planetRotY.value = t * CFG.spinSpeed;   // slow self-rotation (in-map globes spin too)
  const asp = rect.height > 0 ? rect.width / rect.height : 1;
  if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
  if (!setViewportRect(rect)) return;
  v.renderer.setClearColor(0x000000, 0);
  v.renderer.clear(false, true, true);          // blend over the galaxy; clear depth+stencil only
  v.renderer.render(v.discScene, v.discCam);
  v.renderer.render(v.scene, v.camera);
}

export function disposePlanet() { window.destroyPlanetViewer(); }
