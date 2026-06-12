// Three.js WebGL procedural planet viewer — based on dgreenheck/threejs-procedural-planets
// Exposes: window.initPlanetViewer(canvas, params), window.updatePlanetViewer(params), window.destroyPlanetViewer()
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { getRenderer, registerView, setViewActive, setViewportRect } from './webgl-stage.js';

let _viewer = null;
let _lastParams = null;
let _registered = false;

// Per-frame render driven by the shared stage loop: throttled to half rate, renders the globe into the
// slot's live rect via scissor on the shared renderer (no per-screen canvas).
function planetFrame() {
  const v = _viewer; if (!v) return;
  // Use the slot's CONTENT box (inside the border ring), not the border-box, so NDC radius 1 lands
  // exactly on the ring's inner edge — the globe/clouds clip up to the ring regardless of slot size.
  const br = v.slotEl.getBoundingClientRect();
  const left = br.left + v.slotEl.clientLeft, top = br.top + v.slotEl.clientTop;
  const width = v.slotEl.clientWidth, height = v.slotEl.clientHeight;
  const rect = { left, top, width, height, right: left + width, bottom: top + height };
  v._fc++; if (v._fc % 2 !== 0) return;
  v.controls.update();
  const t = v.clock.getElapsedTime();
  if (v.atmoPoints) { v.atmoTimeRef.value = t; v.atmoPoints.rotation.y += 0.0002; }
  v.pUni.time.value = t;
  const asp = rect.height > 0 ? rect.width / rect.height : 1;
  if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
  if (!setViewportRect(rect)) return;
  v.renderer.setClearColor(0x000000, 0);          // transparent: corners outside the round slot stay clear
  v.renderer.clear(true, true, true);             // clear just this slot box (scissor is on) — drawn frames only
  v.renderer.render(v.discScene, v.discCam);      // circular dark backdrop (inscribed circle)
  v.renderer.render(v.scene, v.camera);
}

// ── Simplex 3D noise + fractal + terrainHeight (Ian McEwan / Ashima Arts) ────────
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
float terrainHeight(int type,vec3 v,float amplitude,float sharpness,float offset,float period,float persistence,float lacunarity,int octaves){
  float h=0.0;
  if(type==1){
    h=amplitude*simplex3(v/period);
  }else if(type==2){
    h=amplitude*fractal3(v,sharpness,period,persistence,lacunarity,octaves);
    h=amplitude*pow(max(0.0,(h+1.0)/2.0),sharpness);
  }else if(type==3){
    h=fractal3(v,sharpness,period,persistence,lacunarity,octaves);
    h=amplitude*pow(max(0.0,1.0-abs(h)),sharpness);
  }
  return max(0.0,h+offset);
}
`;

// ── Planet vertex shader ──────────────────────────────────────────────────────────
const PLANET_VERT = /* glsl */`
${NOISE_GLSL}
attribute vec3 tangent;
uniform int type;
uniform float radius;
uniform float amplitude;
uniform float sharpness;
uniform float offset;
uniform float period;
uniform float persistence;
uniform float lacunarity;
uniform int octaves;
uniform float bumpStrength;
uniform float bumpOffset;
uniform vec3 uOff;
varying vec3 fragPosition;
varying vec3 fragNormal;
varying vec3 fragTangent;
varying vec3 fragBitangent;
void main(){
  float h=terrainHeight(type,position+uOff,amplitude,sharpness,offset,period,persistence,lacunarity,octaves);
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
uniform int type;
uniform float radius;
uniform float amplitude;
uniform float sharpness;
uniform float offset;
uniform float period;
uniform float persistence;
uniform float lacunarity;
uniform int octaves;
uniform vec3 uOff;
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
varying vec3 fragPosition;
varying vec3 fragNormal;
varying vec3 fragTangent;
varying vec3 fragBitangent;
void main(){
  float h=terrainHeight(type,fragPosition+uOff,amplitude,sharpness,offset,period,persistence,lacunarity,octaves);
  vec3 dx=bumpOffset*fragTangent;
  float h_dx=terrainHeight(type,fragPosition+uOff+dx,amplitude,sharpness,offset,period,persistence,lacunarity,octaves);
  vec3 dy=bumpOffset*fragBitangent;
  float h_dy=terrainHeight(type,fragPosition+uOff+dy,amplitude,sharpness,offset,period,persistence,lacunarity,octaves);
  vec3 pos=fragPosition*(radius+h);
  vec3 pos_dx=(fragPosition+dx)*(radius+h_dx);
  vec3 pos_dy=(fragPosition+dy)*(radius+h_dy);
  vec3 bumpNormal=normalize(cross(pos_dx-pos,pos_dy-pos));
  vec3 N=normalize(mix(fragNormal,bumpNormal,bumpStrength));
  vec3 L=normalize(-lightDirection);
  vec3 V=normalize(cameraPosition-pos);
  vec3 R=normalize(reflect(L,N));
  float diffuse=diffuseIntensity*max(0.0,dot(N,-L));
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
  gl_FragColor=vec4(light*finalColor*lightColor,1.0);
}
`;

// ── Atmosphere vertex shader ──────────────────────────────────────────────────────
const ATMO_VERT = /* glsl */`
attribute float size;
varying vec3 fragPosition;
void main(){
  gl_PointSize=size;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
  fragPosition=(modelMatrix*vec4(position,1.0)).xyz;
}
`;

// ── Atmosphere fragment shader ────────────────────────────────────────────────────
const ATMO_FRAG = /* glsl */`
${NOISE_GLSL}
uniform float time;
uniform float speed;
uniform float opacity;
uniform float density;
uniform float scale;
uniform vec3 lightDirection;
uniform vec3 color;
uniform sampler2D pointTexture;
varying vec3 fragPosition;
void main(){
  vec3 R=normalize(fragPosition);
  vec3 L=normalize(lightDirection);
  float light=max(0.05,dot(R,L));
  float n=simplex3(time*speed+fragPosition/scale);
  float alpha=opacity*clamp(n+density,0.0,1.0);
  gl_FragColor=vec4(light*color,alpha)*texture2D(pointTexture,gl_PointCoord);
}
`;

// Fixed color palettes for special planet types
const LAVA_COLORS = [[0.02,0.01,0.01],[0.12,0.03,0.01],[0.30,0.07,0.01],[0.75,0.22,0.03],[0.98,0.55,0.05]];
const ICE_COLORS  = [[0.05,0.07,0.14],[0.14,0.20,0.32],[0.30,0.40,0.55],[0.52,0.64,0.76],[0.74,0.83,0.92]];
// Lightness gradient for seed-based planets (dark low → bright peaks)
const LAYER_L = [0.12, 0.25, 0.38, 0.52, 0.72];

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

function planetSeed(id) {
  const sid = Math.abs(id);
  const hue = (sid * 222.492) % 360;  // golden-angle variant; avoids green clusters at low IDs
  return {
    hue,
    hue2: (hue + 120 + (sid * 11.3 % 30) - 15 + 360) % 360,
    hue3: (hue + 240 + (sid * 17.7 % 30) - 15 + 360) % 360,
    period:       0.45 + (sid * 0.217 % 0.35),
    sharpness:    2.0  + (sid * 0.113 % 1.2),
    persistence:  0.40 + (sid * 0.073 % 0.18),
    lacunarity:   1.60 + (sid * 0.051 % 0.60),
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
    const { hue, hue2 } = hues || planetSeed(planetId);
    const sat = 0.50;
    const seaW = Math.pow(Math.sin(t * Math.PI), 0.8);
    colors = LAYER_L.map((l, i) => {
      const h = i < 2 ? hue2 : hue;
      const w = i < 2 ? seaW : 1;
      const tinted = hslToRgb(h / 360, sat, l);
      const neutral = hslToRgb(h / 360, 0.08, l);
      return lerpArr(neutral, tinted, w);
    });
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

  // Cloud color: tinted by planet hue (light, low saturation)
  const { hue3 } = hues || planetSeed(planetId);
  const cc = hslToRgb(hue3 / 360, 0.28, 0.82);

  return {
    colors,
    b12: 0.10,  b23: 0.10,  b34: 0.10,  b45: 0.15,
    amb, diff, spec, shin, cc, lavaBlend, snowLine, snowAtmo,
    atmoParticles: atmosphere > 5 ? Math.round(a * 4000) : 0,
    atmoThickness: a * 1.5,
    atmoOpacity:   0.40 + a * 0.35,
    atmoDensity:   0,
    atmoScale:     8,
  };
}

function _seaLevel(atmosphere) {
  const f = Math.min(Math.max(atmosphere, 0), 100) / 100;
  return f * f * 1.50 - 0.20;
}

// ── Atmosphere builder (used by init and update) ──────────────────────────────────
function buildAtmo(bp, scene, lightDir, cloudTex) {
  const count = bp.atmoParticles;
  if (count <= 0) return { atmoPoints: null, atmoTimeRef: null, aUni: null };

  const timeU = { value: 0 };
  const aUni = {
    time:          timeU,
    speed:         { value: 0.02 },
    opacity:       { value: bp.atmoOpacity },
    density:       { value: bp.atmoDensity },
    scale:         { value: bp.atmoScale   },
    color:         { value: new THREE.Color(...bp.cc) },
    lightDirection:{ value: lightDir },
    pointTexture:  { value: cloudTex },
  };

  const baseR = 14.0;
  const thick = bp.atmoThickness;
  const verts = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const tmp   = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const r = baseR + Math.random() * thick;
    tmp.set(2 * Math.random() - 1, 2 * Math.random() - 1, 2 * Math.random() - 1)
       .normalize().multiplyScalar(r);
    verts[i * 3] = tmp.x; verts[i * 3 + 1] = tmp.y; verts[i * 3 + 2] = tmp.z;
    sizes[i] = 55 + Math.random() * 65;
  }

  const aGeo = new THREE.BufferGeometry();
  aGeo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  aGeo.setAttribute('size',     new THREE.BufferAttribute(sizes, 1));

  const aMat = new THREE.ShaderMaterial({
    uniforms:       aUni,
    vertexShader:   ATMO_VERT,
    fragmentShader: ATMO_FRAG,
    blending:       THREE.NormalBlending,
    depthWrite:     false,
    transparent:    true,
  });
  // Clip the cloud sprites to the disc's stencil circle so they aren't cut square at the scissor edges.
  aMat.stencilWrite = true; aMat.stencilFunc = THREE.EqualStencilFunc; aMat.stencilRef = 1;

  const atmoPoints = new THREE.Points(aGeo, aMat);
  scene.add(atmoPoints);
  return { atmoPoints, atmoTimeRef: timeU, aUni };
}

function removeAtmo(scene) {
  if (!_viewer?.atmoPoints) return;
  scene.remove(_viewer.atmoPoints);
  _viewer.atmoPoints.geometry.dispose();
  _viewer.atmoPoints.material.dispose();
  _viewer.atmoPoints  = null;
  _viewer.atmoTimeRef = null;
  _viewer.aUni        = null;
}

// ── Public API ────────────────────────────────────────────────────────────────────
window.initPlanetViewer = function(slotEl, {
  planetId = 0, atmosphere = 0, temperature = 0,
  grass = 0, plants = 0, trees = 0,
  hue = null, hue2 = null, hue3 = null,
} = {}) {
  _lastParams = { slotEl, planetId, atmosphere, temperature, grass, plants, trees, hue, hue2, hue3 };

  window.destroyPlanetViewer();

  // Shared WebGL stage: render the globe into the slot's rect (scissor) on the single persistent
  // renderer instead of a per-screen canvas. slotEl is the .planet-viewer element — it sources the
  // viewport rect and hosts the OrbitControls gestures (it sits in the DOM overlay above the stage).
  const renderer = getRenderer();

  const scene = new THREE.Scene();

  // Circular dark backdrop (screen-space disc): fills the slot's inscribed circle so the globe sits on
  // dark without the square corners a rectangular scissor would leave. The disc also writes the stencil
  // buffer over that circle, so the globe and (oversized) cloud point-sprites are clipped to the circle
  // instead of being cut square at the scissor edges.
  const discScene = new THREE.Scene();
  // Visible dark backdrop, fills out to the slot's progress ring (radius 1).
  discScene.add(new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ color: 0x05080c, depthWrite: false })));
  // Invisible stencil mask at radius 1: with the content-box viewport (see planetFrame) NDC 1 is the
  // ring's inner edge, so the globe + clouds clip right up to the ring — touching it, not overlapping.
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
  const cloudTex = new THREE.TextureLoader().load('/vendor/cloud.png');
  cloudTex.flipY = false;

  // Planet mesh
  const seed = planetSeed(planetId);
  // Sea level: quadratic with atmosphere. atmo=0 → no sea, atmo=99 → fully submerged.
  // All transitions are offsets from seaLevel so they stay ordered (t2<t3<t4<t5).
  const sl = _seaLevel(atmosphere);
  const pUni = {
    type:             { value: 2              },
    radius:           { value: 12.0           },
    amplitude:        { value: 1.2            },
    sharpness:        { value: seed.sharpness },
    offset:           { value: -0.016         },
    period:           { value: seed.period    },
    persistence:      { value: seed.persistence },
    lacunarity:       { value: seed.lacunarity  },
    octaves:          { value: 6 },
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
  };

  const pGeo = new THREE.SphereGeometry(1, 64, 64);
  pGeo.computeTangents();
  const pMat = new THREE.ShaderMaterial({
    vertexShader: PLANET_VERT,
    fragmentShader: PLANET_FRAG,
    uniforms: pUni,
  });
  // Clip to the disc's stencil circle (drawn only where the backdrop disc wrote stencil = 1).
  pMat.stencilWrite = true; pMat.stencilFunc = THREE.EqualStencilFunc; pMat.stencilRef = 1;
  scene.add(new THREE.Mesh(pGeo, pMat));

  const clock = new THREE.Clock(true);

  _viewer = { renderer, controls, scene, camera, slotEl, discScene, discCam, pUni, pGeo, pMat, lightDir, cloudTex, clock,
    atmoPoints: null, atmoTimeRef: null, aUni: null, atmoParticleCount: 0, planetId, hues, _fc: 0 };

  if (atmosphere > 5) {
    const atmo = buildAtmo(bp, scene, lightDir, cloudTex);
    _viewer.atmoPoints       = atmo.atmoPoints;
    _viewer.atmoTimeRef      = atmo.atmoTimeRef;
    _viewer.aUni             = atmo.aUni;
    _viewer.atmoParticleCount = bp.atmoParticles;
  }

  if (!_registered) { registerView('planet', { frame: planetFrame }); _registered = true; }
  setViewActive('planet', true);
};

window.updatePlanetViewer = function({
  planetId = null, atmosphere = 0, temperature = 0,
  grass = 0, plants = 0, trees = 0,
  hue = null, hue2 = null, hue3 = null,
} = {}) {
  if (!_viewer) return;
  const { scene, pUni, lightDir, cloudTex } = _viewer;

  if (planetId !== null && planetId !== _viewer.planetId) {
    const sid = Math.abs(planetId) % 1000;
    pUni.uOff.value.set(
      (sid * 0.137) % 3.0,
      (sid * 0.251) % 3.0,
      (sid * 0.493) % 3.0,
    );
    const seed = planetSeed(planetId);
    pUni.sharpness.value   = seed.sharpness;
    pUni.period.value      = seed.period;
    pUni.persistence.value = seed.persistence;
    pUni.lacunarity.value  = seed.lacunarity;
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

  // Update sea level based on atmosphere
  const sl = _seaLevel(atmosphere);
  pUni.transition2.value = sl - 0.15;
  pUni.transition3.value = sl;
  pUni.transition4.value = sl + 0.30;
  pUni.transition5.value = sl + 0.70;

  // Update atmosphere: rebuild geometry only when crossing the "has atmo" threshold.
  // Within the same tier, update uniforms in-place to avoid recreating 4000 particles.
  const hadAtmo = _viewer.atmoParticleCount > 0;
  const hasAtmo = bp.atmoParticles > 0;
  if (hadAtmo !== hasAtmo) {
    removeAtmo(scene);
    if (hasAtmo) {
      const atmo = buildAtmo(bp, scene, lightDir, cloudTex);
      _viewer.atmoPoints       = atmo.atmoPoints;
      _viewer.atmoTimeRef      = atmo.atmoTimeRef;
      _viewer.aUni             = atmo.aUni;
    } else {
      _viewer.aUni = null;
    }
    _viewer.atmoParticleCount = bp.atmoParticles;
  } else if (hasAtmo && _viewer.aUni) {
    _viewer.aUni.opacity.value = bp.atmoOpacity;
    _viewer.aUni.color.value.setRGB(...bp.cc);
  }
};

window.destroyPlanetViewer = function() {
  if (!_viewer) return;
  const v = _viewer;
  _viewer = null;
  v.controls.dispose();
  if (v.atmoPoints) {
    v.atmoPoints.geometry.dispose();
    v.atmoPoints.material.dispose();
  }
  v.pMat.dispose();
  v.pGeo.dispose();
  v.discScene?.traverse(o => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
  // The renderer is shared (owned by webgl-stage); never dispose it here.
};

window.pausePlanetViewer = function() { setViewActive('planet', false); };

window.resumePlanetViewer = function() { if (_viewer) setViewActive('planet', true); };
