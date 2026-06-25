// Planet viewer — single-file build.
//
// The whole planet renderer in one module (was split across planet-material / atmosphere / water /
// planet-types / surface-scatter / planet-pipeline; merged back here on request). It owns the shared globe
// scene on the persistent webgl-stage: a height-map SURFACE plus atmosphere/cloud shells, advanced water,
// rings, instanced 3D life, and a real-bloom post chain for the full-screen planet. The
// whole look is graded continuously by (atmosphere, temperature) — the gradualità — plus the single per-planet
// `hue` and the bio stats. The full-screen planet renders the live scene with bloom; the in-map dive globes
// re-skin the SAME scene per planet (cheap tier, no bloom). Public API kept stable for game-engine +
// galaxy-scene + index.html.
//
// Sections below, in dependency order:
//   1. surface material (colour helpers, shared GLSL, surface shader, (a,t) appearance)
//   2. atmosphere + clouds
//   3. water
//   4. planet types (rings)
//   5. surface scatter (instanced 3D life)
//   6. bloom post-processing
//   7. orchestrator + public API
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { getRenderer, registerView, setViewActive, setViewportRect, onContextRestore } from './webgl-stage.js';

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 1. SURFACE MATERIAL
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// Terrain comes from the client-baked height map (equirectangular, sampled by direction). The whole LOOK is a
// continuous function of `atmosphere` and `temperature`: the biome colour ramp, snow line, polar caps and
// sea level all ease smoothly with (a, t). NOISE_GLSL/HEIGHT_GLSL are shared by every shader below.

// ── colour helpers (JS) ──────────────────────────────────────────────────────────
function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
// hue in degrees → rgb
const hd = (deg, s, l) => hslToRgb(((deg % 360) + 360) % 360 / 360, s, l);
const lerp = (a, b, f) => a + (b - a) * f;
const lerp3 = (A, B, f) => [lerp(A[0], B[0], f), lerp(A[1], B[1], f), lerp(A[2], B[2], f)];
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const wrapHue = (x) => ((x % 360) + 360) % 360;

// How alien the palette is (0 = near-Earth, 1 = full per-planet exotic theme).
const ALIENNESS = 1.0;
const alienHue = (earth, alien) => wrapHue(earth + ((((alien - earth) % 360) + 540) % 360 - 180) * ALIENNESS);

// ── shared GLSL ──────────────────────────────────────────────────────────────────
// Ashima/McEwan simplex 3D + fractal — used for clouds, city lights, detail, water.
const NOISE_GLSL = /* glsl */`
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x,289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float simplex3(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+2.0*C.xxx; vec3 x3=x0-1.0+3.0*C.xxx;
  i=mod(i,289.0);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=1.0/7.0; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fractal3(vec3 v,float period,float persistence,float lacunarity,int octaves){
  float n=0.0,a=1.0,mx=0.0,P=period;
  for(int i=0;i<8;i++){ if(i>=octaves)break; n+=a*simplex3(v/P); mx+=a; a*=persistence; P/=lacunarity; }
  return mx>0.0?n/mx:0.0;
}`;

// Height-map sampling shared by surface/water/scatter. Direction → equirect UV (matching the GPU bake's
// lon/lat convention, see _BAKE_FRAG), with per-planet self-rotation (planetRotY) applied to the field.
const HEIGHT_GLSL = /* glsl */`
const float PI=3.141592653589793;
uniform sampler2D heightMap;
uniform float hasHeight;
uniform float planetRotY;
vec3 rotY(vec3 d,float a){ float c=cos(a),s=sin(a); return vec3(c*d.x-s*d.z, d.y, s*d.x+c*d.z); }
vec2 dirToUv(vec3 d){ d=normalize(d); return vec2(atan(d.z,d.x)/(2.0*PI), acos(clamp(d.y,-1.0,1.0))/PI); }
float sampleH(vec3 dir){ vec4 t=texture2D(heightMap, dirToUv(rotY(dir,planetRotY))); return (t.r*256.0+t.g)/257.0; }`;

// ── surface vertex shader ──────────────────────────────────────────────────────────
const SURFACE_VERT = /* glsl */`
${HEIGHT_GLSL}
attribute vec3 tangent;
uniform float radius;
uniform float amplitude;
varying vec3 fragPosition;
varying vec3 fragNormal;
varying vec3 fragTangent;
varying vec3 fragBitangent;
void main(){
  float h = hasHeight>0.5 ? sampleH(position)*amplitude : 0.0;
  vec3 pos = position*(radius+h);
  gl_Position = projectionMatrix*modelViewMatrix*vec4(pos,1.0);
  fragPosition = position;
  fragNormal = normal;
  fragTangent = tangent;
  fragBitangent = cross(normal,tangent);
}`;

// ── surface fragment shader ──────────────────────────────────────────────────────────
// Solid surface: height-derived bump normal, 5-band (a,t) biome colour, polar caps + latitude band, snow,
// city lights, cheap AO, soft wraparound light, atmosphere rim-light, vivid grade. Advanced WATER is a
// separate layer; here the sub-sea bands give the base ocean colour. detail>0.5 = full screen.
const SURFACE_FRAG = /* glsl */`
${NOISE_GLSL}
${HEIGHT_GLSL}
uniform float radius, amplitude, bumpStrength, bumpOffset, uOpacity, detail;
uniform vec3 color1,color2,color3,color4,color5;
uniform float seaLevel, blendW, snowLine, snowAtmo, poleLine, cityLights;
uniform vec3 lightDirection, atmoTint;
uniform float atmoAmt;
uniform vec3 uOff;
uniform float cloudRotY;
uniform float lavaAmt;
uniform float time;
varying vec3 fragPosition, fragNormal, fragTangent, fragBitangent;
void main(){
  float dec = hasHeight>0.5 ? sampleH(fragPosition) : 0.0;
  float h = dec*amplitude;
  vec3 dx=bumpOffset*fragTangent, dy=bumpOffset*fragBitangent;
  float hgx = (hasHeight>0.5 ? sampleH(fragPosition+dx) : 0.0)*amplitude;
  float hgy = (hasHeight>0.5 ? sampleH(fragPosition+dy) : 0.0)*amplitude;
  vec3 pos=fragPosition*(radius+h);
  vec3 pdx=(fragPosition+dx)*(radius+hgx);
  vec3 pdy=(fragPosition+dy)*(radius+hgy);
  vec3 bumpN=normalize(cross(pdx-pos,pdy-pos));
  vec3 N=normalize(mix(fragNormal,bumpN,bumpStrength));
  vec3 L=normalize(-lightDirection);
  vec3 V=normalize(cameraPosition-pos);
  float ndl=dot(N,-L);
  float diffuse=pow(clamp(ndl*0.5+0.5,0.0,1.0),1.6)*smoothstep(-0.35,0.05,ndl);
  float light=0.06+0.94*diffuse;
  // 5-band biome ramp by height (bands themselves are coloured per (a,t) in JS).
  float t2=seaLevel-0.15, t3=seaLevel, t4=seaLevel+0.30, t5=seaLevel+0.70;
  vec3 c=mix(color1,color2,smoothstep(t2-blendW,t2+blendW,h));
  c=mix(c,color3,smoothstep(t3-blendW,t3+blendW,h));
  c=mix(c,color4,smoothstep(t4-blendW,t4+blendW,h));
  c=mix(c,color5,smoothstep(t5-blendW,t5+blendW,h));
  // Hot worlds (mirror of the cold/ice mechanism, toward heat): the LAND turns to lava while the sea beds go
  // black. Animated flowing molten colour on the high ground (h above sea level) — two scrolling noise layers
  // drive a hot gradient (dark red → orange → near-white yellow); the basins keep the dark LAVA palette
  // (black earth) and the water shell fades out below. Set into the colour so it is lit (bright cores feed bloom).
  vec3 lavaCol=vec3(0.0); float lavaMix=0.0;
  if(lavaAmt>0.0){
    float land=smoothstep(t3-blendW,t3+blendW,h);   // 1 on land (above the sea), 0 in the basins
    if(land>0.0){
      vec3 lrot=rotY(fragPosition,planetRotY);   // ride the spinning surface (like the terrain/cities), flow via time
      float fa=simplex3(lrot*6.0+vec3(time*0.04,time*0.02,0.0));
      float fb=simplex3(lrot*12.0+vec3(0.0,time*0.05,0.0));
      float f=clamp((fa+fb*0.5+1.5)/3.0,0.0,1.0);
      lavaCol=mix(vec3(0.55,0.02,0.0),mix(vec3(0.95,0.40,0.0),vec3(1.0,0.92,0.2),f),f);
      lavaMix=land*lavaAmt;
      c=mix(c,lavaCol,lavaMix);
    }
  }
  // Polar caps (latitude) + altitude snow.
  float lat=abs(normalize(fragPosition).y);
  float cap=smoothstep(poleLine+simplex3(fragPosition*5.0)*0.05,1.0,lat)*snowAtmo;
  c=mix(c,vec3(0.93,0.96,1.0),clamp(cap,0.0,1.0));
  if(snowLine<1.29){
    float sf=smoothstep(snowLine+simplex3(fragPosition*6.0)*0.10,snowLine+0.20,h)*snowAtmo;
    c=mix(c,vec3(0.95,0.97,1.0),sf*0.9);
  }
  vec3 col=c*light;
  // cheap AO (slopes/valleys)
  col*=mix(1.0,clamp(0.35+0.65*dot(N,normalize(fragPosition)),0.0,1.0),0.6);
  // cloud shadows (full detail only): soft moving shadows cast by the drifting cloud layer. Samples the SAME
  // noise as the cloud shell (freq 2.1, same uOff) rotated by the cloud mesh rotation, so the dark patches sit
  // exactly under the clouds; scaled by atmoAmt so airless worlds (no clouds) get none.
  if(detail>0.5 && atmoAmt>0.0){
    vec3 cdir=rotY(fragPosition,-cloudRotY);
    float ccov=smoothstep(-0.05,0.30,fractal3(cdir*2.1+uOff,1.0,0.5,2.0,4));   // match the cloud coverage band
    col*=1.0-0.32*ccov*atmoAmt;
  }
  // molten lava is self-luminous: add it back on the unlit side (scaled by 1-diffuse so the day side, already
  // lit above, isn't blown out) so the lava seas glow in the dark and feed the bloom.
  col+=lavaCol*lavaMix*0.6*(1.0-diffuse);
  // night-side city lights on land of living planets
  float cl=cityLights*smoothstep(0.1,-0.2,ndl)*smoothstep(seaLevel,seaLevel+0.05,h);
  if(cl>0.0) col+=vec3(1.0,0.85,0.55)*smoothstep(0.84,0.93,simplex3(rotY(fragPosition,planetRotY)*64.0+uOff))*cl;
  // atmosphere rim-light on the lit surface limb
  float rim=pow(1.0-max(dot(N,V),0.0),2.6)*clamp(ndl,0.0,1.0)*atmoAmt;
  col+=atmoTint*rim*1.25;
  // vivid grade
  float luma=dot(col,vec3(0.299,0.587,0.114));
  col=mix(vec3(luma),col,1.34);
  col=clamp((col-0.5)*1.10+0.5,0.0,2.0)*vec3(1.06,1.02,0.97);
  gl_FragColor=vec4(col,uOpacity);
}`;

// ── per-planet appearance from (atmosphere, temperature, bio) — the gradualità ──────
// Returns plain values the orchestrator pushes into the surface uniforms. Everything below is a smooth
// function of a=atmosphere/100 and t=temperature/100 (+ bio for vegetation/cities).
function surfaceParams(atmosphere, temperature, grass = 0, plants = 0, trees = 0, hue = 0) {
  const a = clamp01(atmosphere / 100), t = clamp01(temperature / 100);
  const theme = hue || 0;
  const warm = clamp01((temperature - 50) / 30);
  const cold = clamp01((50 - temperature) / 30);   // same width as warm → symmetric about 50 (full at 20/80)
  const lava = t >= 0.75 ? Math.pow((temperature - 75) / 25, 2) : 0;
  const ice = t <= 0.25 ? Math.pow((25 - temperature) / 25, 2) : 0;
  const sat = 0.5 + ALIENNESS * 0.32;

  // sea (deep → shallow): theme hue, teal shallows
  const seaW = Math.pow(Math.sin(t * Math.PI), 0.8);
  const seaHue = alienHue(210, theme);
  const seaSat = clamp01((sat - cold * 0.15) * (0.45 + 0.55 * seaW));
  let c1 = hd(seaHue, seaSat, 0.14);
  let c2 = hd(seaHue + 12, seaSat * 0.95, 0.34);

  // land (lowland → peak): a fixed rotation off the single theme hue; warm→ochre, cold→tundra
  const landHue = alienHue(110, theme + 130);
  const landSat = clamp01(sat - 0.05);
  let c3 = hd(landHue, landSat, 0.44);
  let c4 = hd(landHue - 8, landSat * 0.9, 0.36);
  let c5 = hd(landHue + 12, landSat * 0.5, 0.52);
  c3 = lerp3(c3, hd(42, 0.55, 0.52), warm * 0.4); c3 = lerp3(c3, hd(landHue, 0.12, 0.6), cold * 0.5);
  c4 = lerp3(c4, hd(38, 0.5, 0.42), warm * 0.35); c4 = lerp3(c4, hd(landHue, 0.12, 0.52), cold * 0.5);
  c5 = lerp3(c5, hd(landHue, 0.06, 0.66), cold * 0.4);

  // vegetation tints land toward green by bio
  const setHueKeepL = (rgb, deg) => { const [, , l] = rgbToHsl(...rgb); return hd(deg, 0.45 + l * 0.2, l); };
  const gF = Math.min(grass, 5) / 5, pF = Math.min(plants, 5) / 5, tF = Math.min(trees, 5) / 5;
  if (gF > 0) c3 = lerp3(c3, setHueKeepL(c3, 85), gF * 0.4);
  if (pF > 0) c4 = lerp3(c4, setHueKeepL(c4, 115), pF * 0.4);
  if (tF > 0) c5 = lerp3(c5, setHueKeepL(c5, 135), tF * 0.4);

  // scorched land: the hot twin of the snow that creeps DOWN from 65 — charred ground creeps UP from 35,
  // darkening land toward charcoal before the lava palette takes over at 75. Same shape (squared, width 65)
  // mirrored about 50, so both temperature extremes get a progressive cover before their extreme palette.
  const scorch = temperature > 35 ? Math.pow((temperature - 35) / 65, 2) : 0;
  if (scorch > 0) {
    const CHAR = hd(18, 0.35, 0.08);
    c3 = lerp3(c3, CHAR, scorch * 0.7);
    c4 = lerp3(c4, CHAR, scorch * 0.7);
    c5 = lerp3(c5, CHAR, scorch * 0.6);
  }

  // lava/ice blend at the temperature extremes
  const LAVA = [[0.02, 0.01, 0.01], [0.12, 0.03, 0.01], [0.30, 0.07, 0.01], [0.75, 0.22, 0.03], [0.98, 0.55, 0.05]];
  // Top of the ramp pushed toward white so an airless frozen world reads as ice on its own (no atmosphere
  // means no white snow overlay) — the cold mirror of how an airless hot world already glows as lava.
  const ICE = [[0.07, 0.10, 0.18], [0.20, 0.28, 0.42], [0.55, 0.66, 0.78], [0.80, 0.88, 0.95], [0.93, 0.96, 1.00]];
  let colors = [c1, c2, c3, c4, c5];
  if (lava > 0) colors = colors.map((c, i) => lerp3(c, LAVA[i], lava));
  else if (ice > 0) colors = colors.map((c, i) => lerp3(c, ICE[i], ice));

  // sea level (h-units, h≈0..1.2): airless dry → full atmosphere mostly submerged
  const seaLevel = a * 1.15 - 0.08;
  const snowBlend = temperature < 65 ? Math.pow((65 - temperature) / 65, 2) : 0;
  const snowLine = 1.30 - 1.70 * snowBlend;
  // Ice/snow amount: needs an atmosphere to deposit, AND must melt as it warms — full caps on a temperate
  // world (temp ≤ 60), fading out by ~80 so a hot/lava planet has no leftover white patches at the poles.
  const coldMask = clamp01((80 - temperature) / 20);
  const snowAtmo = Math.pow(a, 0.4) * coldMask;
  const poleLine = Math.min(1, 0.55 + t * 0.45);
  const cityLights = Math.min(0.8, (grass + plants + trees) / 12);
  // atmosphere tint (blue/teal echo of the sea, orange when hot) — also a fixed transform of the theme hue
  const atmoHue = alienHue(205, theme);
  const atmoColor = lerp3(hd(atmoHue, 0.55 + ALIENNESS * 0.2, 0.58), hd(28, 0.72, 0.55), warm * 0.5);
  const atmoGlow = atmosphere > 0 ? Math.min(1, a) : 0;

  return { colors, seaLevel, blendW: 0.10, snowLine, snowAtmo, poleLine, cityLights, atmoColor, atmoGlow, lava };
}

// Build the THREE uniforms block for the surface (filled by the orchestrator via surfaceParams).
function makeSurfaceUniforms(blankHeight) {
  return {
    radius: { value: 12.0 }, amplitude: { value: 1.2 },
    bumpStrength: { value: 1.0 }, bumpOffset: { value: 0.001 },
    uOpacity: { value: 1.0 }, detail: { value: 1.0 },
    color1: { value: new THREE.Color() }, color2: { value: new THREE.Color() },
    color3: { value: new THREE.Color() }, color4: { value: new THREE.Color() }, color5: { value: new THREE.Color() },
    seaLevel: { value: 0.0 }, blendW: { value: 0.10 }, snowLine: { value: 1.3 }, snowAtmo: { value: 0.0 },
    poleLine: { value: 0.8 }, cityLights: { value: 0.0 }, lavaAmt: { value: 0.0 },
    lightDirection: { value: new THREE.Vector3(1, 1, 1) }, atmoTint: { value: new THREE.Color() }, atmoAmt: { value: 0.0 },
    uOff: { value: new THREE.Vector3() }, time: { value: 0.0 },
    heightMap: { value: blankHeight }, hasHeight: { value: 0.0 }, planetRotY: { value: 0.0 }, cloudRotY: { value: 0.0 },
  };
}

// Push surfaceParams + per-planet seed offset into a uniforms block.
function applySurface(u, sp, planetId) {
  u.color1.value.setRGB(...sp.colors[0]); u.color2.value.setRGB(...sp.colors[1]);
  u.color3.value.setRGB(...sp.colors[2]); u.color4.value.setRGB(...sp.colors[3]); u.color5.value.setRGB(...sp.colors[4]);
  u.seaLevel.value = sp.seaLevel; u.snowLine.value = sp.snowLine; u.snowAtmo.value = sp.snowAtmo;
  u.poleLine.value = sp.poleLine; u.cityLights.value = sp.cityLights; u.lavaAmt.value = sp.lava || 0;
  u.atmoTint.value.setRGB(...sp.atmoColor); u.atmoAmt.value = sp.atmoGlow;
  const sid = Math.abs(planetId | 0) % 1000;
  u.uOff.value.set((sid * 0.137) % 3.0, (sid * 0.251) % 3.0, (sid * 0.493) % 3.0);
}

// Per-planet hue fallback (when a planet has no stored hue): a single deterministic value from the id.
function planetSeed(id) {
  return (Math.abs(id) * 222.492) % 360;
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 2. ATMOSPHERE + CLOUDS
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// Two shells around the planet: a single-scatter (Rayleigh-ish) atmosphere (blue on the day side, warm at
// the terminator, density/halo growing with the atmosphere stat) plus a thin patchy white cloud shell that
// drifts and fades on the night side. (Real outward bloom is added by the post chain in section 6.)

// World-space position + normal of a scaled sphere (shared by both shells).
const SHELL_VERT = /* glsl */`
uniform float radius;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vObjPos;
void main(){
  vObjPos = position;
  vec3 pos = position*radius;
  vWorldPos = (modelMatrix*vec4(pos,1.0)).xyz;
  vNormalW = normalize(mat3(modelMatrix)*normal);
  gl_Position = projectionMatrix*modelViewMatrix*vec4(pos,1.0);
}`;

// Single-scatter atmosphere: front-faces, alpha over the planet. Optical depth peaks at the limb.
const ATMO_FRAG = /* glsl */`
uniform vec3 color;
uniform float opacity, power, density;
uniform vec3 lightDirection;
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main(){
  vec3 N=normalize(vNormalW);
  vec3 V=normalize(cameraPosition-vWorldPos);
  vec3 surf=normalize(vWorldPos);
  float rim=pow(clamp(1.0-max(dot(N,V),0.0),0.0,1.0),power);
  float band=clamp(rim*density,0.0,1.0);
  float dotSL=dot(surf,normalize(lightDirection));
  float day=smoothstep(-0.15,0.30,dotSL);
  float a=band*opacity*day;                                  // fades to transparent on the night limb
  vec3 c=color*(0.35+0.65*day);
  float sunset=clamp(1.0-abs(dotSL)*3.5,0.0,1.0);            // warm scatter at the terminator
  c=mix(c,vec3(1.0,0.45,0.18),sunset*0.7);
  c=mix(c,vec3(1.0),pow(rim,4.0)*0.5*day);                   // bright core at the very lit limb
  gl_FragColor=vec4(c,a);
}`;

// Soft additive outer glow (the in-scene part of the halo; pipeline bloom widens it further).
const GLOW_FRAG = /* glsl */`
uniform vec3 color;
uniform float opacity, power;
uniform vec3 lightDirection;
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main(){
  vec3 N=normalize(vNormalW);
  vec3 V=normalize(cameraPosition-vWorldPos);
  float rim=pow(clamp(1.0-abs(dot(N,V)),0.0,1.0),power);
  float day=smoothstep(-0.10,0.40,dot(normalize(vWorldPos),normalize(lightDirection)));
  gl_FragColor=vec4(color, rim*opacity*(0.2+0.8*day));
}`;

const CLOUD_FRAG = /* glsl */`
${NOISE_GLSL}
uniform float opacity;
uniform vec3 uOff, tint, lightDirection;
varying vec3 vObjPos;
varying vec3 vNormalW;
void main(){
  float n=fractal3(vObjPos*2.1+uOff,1.0,0.5,2.0,4);
  float c=smoothstep(-0.05,0.30,n);                  // narrower band → defined cloud edges with clear sky between
  vec3 N=normalize(vNormalW);
  float day=max(0.0,dot(N,normalize(lightDirection)));
  float a=c*opacity*smoothstep(-0.05,0.35,day);
  vec3 col=mix(vec3(1.0),tint,0.8);                  // near-white, faint atmosphere tint
  gl_FragColor=vec4(col*(0.6+0.4*day),a);            // bright so the cloud masses clearly read as clouds
}`;

function shellMesh(uniforms, frag, side, blending, renderOrder, stencilRef = 1) {
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: SHELL_VERT, fragmentShader: frag, side, blending, depthWrite: false, transparent: true });
  mat.stencilWrite = true; mat.stencilFunc = THREE.EqualStencilFunc; mat.stencilRef = stencilRef;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 48), mat);
  mesh.renderOrder = renderOrder;
  return mesh;
}

// Per-planet atmosphere/cloud values from a = atmosphere/100 (+ atmoColor from the surface params).
function atmoParams(atmosphere, atmoColor, cloudTint) {
  const a = Math.min(1, Math.max(0, atmosphere / 100));
  return {
    atmoColor, cloudTint,
    glow: atmosphere > 0 ? Math.min(1, a) : 0,
    power: 5.0 - a * 1.5,        // wider/softer with more air (Spore halo)
    radius: 13.32 + a * 0.3,     // shell just above the peaks (~13.2)
    cloudAmt: atmosphere > 0 ? a * 0.95 : 0,
  };
}

// Build the three shells; returns { atmo, glow, clouds, aUni, gUni, cUni }.
function buildAtmosphere(scene, lightDir, uOff) {
  const aUni = { radius: { value: 13.6 }, color: { value: new THREE.Color() }, opacity: { value: 0 }, power: { value: 4 }, density: { value: 3.0 }, lightDirection: { value: lightDir } };
  const gUni = { radius: { value: 14.7 }, color: { value: new THREE.Color() }, opacity: { value: 0 }, power: { value: 1.5 }, lightDirection: { value: lightDir } };
  const cUni = { radius: { value: 13.3 }, opacity: { value: 0 }, uOff: { value: uOff.clone() }, tint: { value: new THREE.Color() }, lightDirection: { value: lightDir } };
  const atmo = shellMesh(aUni, ATMO_FRAG, THREE.FrontSide, THREE.NormalBlending, 1);
  const clouds = shellMesh(cUni, CLOUD_FRAG, THREE.FrontSide, THREE.NormalBlending, 0.5);
  const glow = shellMesh(gUni, GLOW_FRAG, THREE.BackSide, THREE.AdditiveBlending, 2);
  scene.add(atmo); scene.add(clouds); scene.add(glow);
  return { atmo, glow, clouds, aUni, gUni, cUni };
}

// Drive the shells from atmoParams (alpha scaled by the cross-fade `a01`).
function applyAtmosphere(shells, ap, a01 = 1) {
  const { aUni, gUni, cUni, atmo, glow, clouds } = shells;
  aUni.color.value.setRGB(...ap.atmoColor); aUni.opacity.value = ap.glow * a01; aUni.power.value = ap.power; aUni.radius.value = ap.radius;
  atmo.visible = ap.glow > 0;
  gUni.color.value.setRGB(...ap.atmoColor); gUni.opacity.value = ap.glow * 0.9 * a01; gUni.radius.value = ap.radius + 1.1;
  glow.visible = ap.glow > 0;
  cUni.tint.value.setRGB(...ap.cloudTint); cUni.opacity.value = ap.cloudAmt * a01;
  clouds.visible = ap.cloudAmt > 0;
}

function disposeAtmosphere(shells) {
  for (const m of [shells.atmo, shells.glow, shells.clouds]) { m?.geometry.dispose(); m?.material.dispose(); }
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 3. WATER
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// A translucent shell at sea level, shown only where the terrain is below the water line: it samples the
// same client-baked height map and discards land (h >= seaLevel); on the sea it shades depth, adds ripple normals,
// a fresnel reflection, a sun glint and shoreline foam. Sea level comes from `atmosphere`.
const WATER_VERT = /* glsl */`
${HEIGHT_GLSL}
uniform float radius, seaLevel;
varying vec3 vDir;
varying vec3 vWorldPos;
void main(){
  vDir = position;
  vec3 pos = position*(radius+max(seaLevel,0.0));
  vWorldPos = (modelMatrix*vec4(pos,1.0)).xyz;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(pos,1.0);
}`;

const WATER_FRAG = /* glsl */`
${NOISE_GLSL}
${HEIGHT_GLSL}
uniform float radius, amplitude, seaLevel, time, opacity, detail;
uniform vec3 lightDirection, shallow, deep;
varying vec3 vDir;
varying vec3 vWorldPos;
void main(){
  float dec = hasHeight>0.5 ? sampleH(vDir) : 0.0;
  float h = dec*amplitude;
  if(h >= seaLevel) discard;                         // land pokes above the water → no water here
  float depth = clamp((seaLevel-h)/0.5, 0.0, 1.0);
  vec3 nrm = normalize(vDir);
  // ripple normal from two scrolling noise fields (full detail only)
  vec3 N = nrm;
  if(detail>0.5){
    float e=0.02;
    vec3 p = nrm*6.0 + vec3(time*0.05,0.0,time*0.04);
    float n0=simplex3(p), nx=simplex3(p+vec3(e,0,0)), nz=simplex3(p+vec3(0,0,e));
    N = normalize(nrm - 0.25*((nx-n0)*normalize(cross(nrm,vec3(0,1,0))) + (nz-n0)*normalize(cross(nrm,normalize(cross(nrm,vec3(0,1,0)))))));
  }
  vec3 L=normalize(-lightDirection);
  vec3 V=normalize(cameraPosition-vWorldPos);
  vec3 R=normalize(reflect(L,N));
  float day=clamp(dot(N,-L),0.0,1.0);
  vec3 col = mix(shallow, deep, depth) * (0.18 + 0.82*day);
  float fres = pow(1.0-max(dot(N,V),0.0), 4.0);     // brighter, more reflective at grazing angles
  col = mix(col, shallow*1.4+0.1, fres*0.5*day);
  float glint = pow(max(0.0,dot(V,R)), 200.0)*day;  // sun sparkle
  col += vec3(1.0,0.98,0.92)*glint*1.5;
  // foam near the shoreline
  float foam = smoothstep(seaLevel-0.03, seaLevel, h);
  if(detail>0.5) foam *= smoothstep(0.3,0.8, simplex3(nrm*60.0+vec3(time*0.2,0,0))*0.5+0.5);
  col = mix(col, vec3(0.95,0.98,1.0), foam*0.8);
  float a = opacity*(0.7+0.3*depth);
  gl_FragColor = vec4(col, a);
}`;

function buildWater(scene, lightDir, blankHeight) {
  const uni = {
    radius: { value: 12.0 }, amplitude: { value: 1.2 }, seaLevel: { value: 0.0 }, time: { value: 0.0 },
    opacity: { value: 1.0 }, detail: { value: 1.0 }, lightDirection: { value: lightDir },
    shallow: { value: new THREE.Color(0.20, 0.55, 0.85) }, deep: { value: new THREE.Color(0.02, 0.10, 0.28) },
    heightMap: { value: blankHeight }, hasHeight: { value: 0.0 }, planetRotY: { value: 0.0 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: uni, vertexShader: WATER_VERT, fragmentShader: WATER_FRAG, transparent: true, depthWrite: false });
  mat.stencilWrite = true; mat.stencilFunc = THREE.EqualStencilFunc; mat.stencilRef = 1;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 64), mat);
  mesh.renderOrder = 0.3;   // after the surface, before clouds/atmo
  scene.add(mesh);
  return { mesh, uni };
}

// Drive water from the surface params; water colour echoes the sea/atmo tint.
function applyWater(w, sp) {
  w.uni.seaLevel.value = sp.seaLevel;
  w.uni.shallow.value.setRGB(...sp.colors[1]);     // shallow sea band colour
  w.uni.deep.value.setRGB(...sp.colors[0]);        // deep sea band colour
  const lavaFade = 1 - (sp.lava || 0);             // molten worlds: the water gives way to the lava seas
  w.uni.opacity.value = lavaFade;
  w.mesh.visible = sp.seaLevel > 0 && lavaFade > 0.01;   // airless/dry or fully molten: no water
}

function disposeWater(w) { w?.mesh.geometry.dispose(); w?.mesh.material.dispose(); }

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 4. PLANET TYPES — rings
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// A deterministic RING system keyed off the planet id (the one per-planet cosmetic trait, terraform-independent).

// ── rings (deterministic per planet id) ──
const RING_VERT = /* glsl */`
varying vec3 vLocal;
varying vec3 vWorldPos;
void main(){
  vLocal = position;
  vWorldPos = (modelMatrix*vec4(position,1.0)).xyz;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
}`;

const RING_FRAG = /* glsl */`
${NOISE_GLSL}
uniform float inner, outer, seed, opacity, planetRadius;
uniform vec3 light, colA, colB, planetCenter;
varying vec3 vLocal;
varying vec3 vWorldPos;
void main(){
  float r = length(vLocal);
  float t = clamp((r-inner)/(outer-inner), 0.0, 1.0);
  // radial banding: stacked noise octaves carve gaps and brighter bands
  float n = fractal3(vec3(t*22.0+seed, seed*0.5, 0.0), 1.0, 0.55, 2.0, 4)*0.5+0.5;
  float gap = smoothstep(0.18, 0.5, n);                  // dark Cassini-like divisions
  float dens = gap*(0.6+0.4*smoothstep(0.0,0.08,t))*(1.0-smoothstep(0.85,1.0,t));
  vec3 col = mix(colA, colB, n);
  // sunlight + planet shadow: dim where the planet occludes the sun
  vec3 toSun = normalize(light);
  vec3 rel = vWorldPos - planetCenter;
  float along = dot(rel, toSun);
  float perp = length(rel - toSun*along);
  float shadow = (along < 0.0 && perp < planetRadius) ? 0.25 : 1.0;
  float a = dens*opacity*shadow;
  if(a < 0.01) discard;
  gl_FragColor = vec4(col*(0.5+0.5*shadow), a);
}`;

// Deterministic ring presence + geometry from the planet id (terraforming-independent).
function ringParams(planetId) {
  const id = Math.abs(planetId | 0);
  const r = (n) => { const x = Math.sin(id * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x); };
  const has = r(1) < 0.28;                              // ~28% of planets have rings
  if (!has) return { has: false };
  // Keep the outer edge inside the camera frustum (~17.4 world half-extent at camDist) so the ring isn't
  // clipped by the slot rect; inner sits just above the globe peaks (~13.2).
  const inner = 13.6 + r(2) * 0.7;                      // 13.6–14.3
  const outer = inner + 1.2 + r(3) * 1.3;              // → outer 14.8–16.8
  const tilt = (r(4) - 0.5) * 1.1;                      // radians, ± off the equator
  const yaw = r(5) * Math.PI;
  const hueA = r(6) * 360, hueB = (hueA + 25 + r(7) * 40) % 360;
  return { has: true, inner, outer, tilt, yaw, hueA, hueB, opacity: 0.55 + r(8) * 0.35, seed: r(9) * 10 };
}

// minimal HSL→RGB for the ring tints
function ringHsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1))); };
  return [f(0), f(8), f(4)];
}

function buildRing(scene, lightDir) {
  const uni = {
    inner: { value: 15 }, outer: { value: 20 }, seed: { value: 0 }, opacity: { value: 0 },
    planetRadius: { value: 13.2 }, light: { value: lightDir },
    colA: { value: new THREE.Color(0.6, 0.55, 0.5) }, colB: { value: new THREE.Color(0.85, 0.8, 0.7) },
    planetCenter: { value: new THREE.Vector3(0, 0, 0) },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: uni, vertexShader: RING_VERT, fragmentShader: RING_FRAG, transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.RingGeometry(15, 20, 128, 1), mat);
  mesh.renderOrder = 3;                                 // drawn after the globe + atmosphere
  mesh.visible = false;
  scene.add(mesh);
  return { mesh, uni, _inner: 15, _outer: 20 };
}

// Place/colour the ring from its deterministic params. The annulus is rebuilt at the actual inner/outer
// radii (cheap, only when they change), laid flat in the equatorial plane and tilted. Hidden when no ring.
function applyRing(ring, rp) {
  if (!ring) return;
  if (!rp || !rp.has) { ring.mesh.visible = false; return; }
  ring.mesh.visible = true;
  if (ring._inner !== rp.inner || ring._outer !== rp.outer) {
    ring.mesh.geometry.dispose();
    ring.mesh.geometry = new THREE.RingGeometry(rp.inner, rp.outer, 128, 1);
    ring._inner = rp.inner; ring._outer = rp.outer;
  }
  ring.uni.inner.value = rp.inner; ring.uni.outer.value = rp.outer; ring.uni.seed.value = rp.seed;
  ring.uni.opacity.value = rp.opacity;
  ring.uni.colA.value.setRGB(...ringHsl(rp.hueA, 0.25, 0.55));
  ring.uni.colB.value.setRGB(...ringHsl(rp.hueB, 0.3, 0.7));
  ring.mesh.rotation.set(-Math.PI / 2 + rp.tilt, 0, rp.yaw);
}

function disposeRing(ring) { ring?.mesh.geometry.dispose(); ring?.mesh.material.dispose(); }

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 5. SURFACE SCATTER — instanced 3D life
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// Grass tufts, bushes and trees standing on the terrain. Full-screen only. Placement is entirely on the GPU
// (no CPU height readback): each instance has a fixed MATERIAL-space direction; the vertex shader rotates it
// by -planetRotY so the plant rides the spinning terrain, samples the height map there, lifts the billboard
// to radius+height, and collapses (zero-area) any instance underwater, on the night/back side, or above its
// type's density threshold. One cheap draw call covers all life.
const SCATTER_CFG = { count: 600 };   // capped for old phones; only the one full-screen planet ever scatters

const SCATTER_VERT = /* glsl */`
${HEIGHT_GLSL}
uniform float radius, amplitude, seaLevel, sizeScale;
uniform float uGrass, uPlants, uTrees;
uniform vec3 lightDirection;
attribute vec3 aDir;
attribute float aSeed;
attribute float aType;
varying vec2 vUv;
varying float vType;
varying float vDay;
varying float vActive;
void main(){
  vUv = uv; vType = aType;
  vec3 M = normalize(aDir);
  vec3 wdir = rotY(M, -planetRotY);                       // ride the spinning terrain
  float h01 = hasHeight>0.5 ? sampleH(wdir) : 0.5;
  float dens = aType<0.5 ? uGrass : (aType<1.5 ? uPlants : uTrees);
  float alive = step(aSeed, dens);                         // density gate per type
  alive *= step(seaLevel+0.02, h01*amplitude);             // only on land above the water line
  vec3 base = wdir*(radius + h01*amplitude);
  vec3 toCam = normalize(cameraPosition - base);
  alive *= step(0.05, dot(wdir, toCam));                   // cull the back hemisphere
  vActive = alive;
  vec3 up = wdir;                                          // surface normal ≈ radial
  vec3 right = normalize(cross(toCam, up));
  float sz = sizeScale*(aType<0.5?0.18:(aType<1.5?0.30:0.50))*(0.7+0.6*fract(aSeed*7.3));
  vec3 worldPos = base + (right*position.x + up*(position.y+0.5))*sz*alive;   // grows up from the ground
  vDay = clamp(dot(wdir, normalize(lightDirection)), 0.0, 1.0);
  gl_Position = projectionMatrix*modelViewMatrix*vec4(worldPos,1.0);
}`;

const SCATTER_FRAG = /* glsl */`
varying vec2 vUv;
varying float vType;
varying float vDay;
varying float vActive;
void main(){
  if(vActive<0.5) discard;
  vec2 p = vUv*2.0-1.0;                                    // -1..1, bottom = -1
  float alpha; vec3 col;
  if(vType<1.5){
    float d = length(vec2(p.x, (p.y+0.4)*1.1));           // rounded clump near the base
    alpha = smoothstep(0.95,0.45,d);
    col = vType<0.5 ? vec3(0.30,0.55,0.18) : vec3(0.18,0.48,0.22);
  } else {
    float canopy = smoothstep(0.62,0.22, length(vec2(p.x,(p.y-0.32))));
    float trunk = step(abs(p.x),0.09)*step(-0.45,p.y)*step(p.y,0.05);
    alpha = max(canopy, trunk*0.9);
    col = canopy>=trunk*0.9 ? vec3(0.15,0.42,0.18) : vec3(0.34,0.22,0.10);
  }
  if(alpha<0.1) discard;
  gl_FragColor = vec4(col*(0.25+0.75*vDay), alpha);
}`;

// Build the instanced field once. Random material-space directions / seeds / types; densities driven later.
function buildScatter(scene, lightDir, blankHeight) {
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.attributes.position);
  geo.setAttribute('uv', base.attributes.uv);
  const N = SCATTER_CFG.count;
  const dirs = new Float32Array(N * 3), seeds = new Float32Array(N), types = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    // uniform point on the sphere
    const u = Math.random(), v = Math.random();
    const theta = 2 * Math.PI * u, z = 2 * v - 1, r = Math.sqrt(1 - z * z);
    dirs[i * 3] = r * Math.cos(theta); dirs[i * 3 + 1] = z; dirs[i * 3 + 2] = r * Math.sin(theta);
    seeds[i] = Math.random();
    types[i] = i % 3;                              // even split grass/bush/tree
  }
  geo.setAttribute('aDir', new THREE.InstancedBufferAttribute(dirs, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
  geo.setAttribute('aType', new THREE.InstancedBufferAttribute(types, 1));
  geo.instanceCount = N;
  base.dispose();

  const uni = {
    radius: { value: 12.0 }, amplitude: { value: 1.2 }, seaLevel: { value: 0.0 }, sizeScale: { value: 1.0 },
    uGrass: { value: 0 }, uPlants: { value: 0 }, uTrees: { value: 0 },
    lightDirection: { value: lightDir },
    heightMap: { value: blankHeight }, hasHeight: { value: 0.0 }, planetRotY: { value: 0.0 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: uni, vertexShader: SCATTER_VERT, fragmentShader: SCATTER_FRAG, transparent: true, depthWrite: false });
  mat.stencilWrite = true; mat.stencilFunc = THREE.EqualStencilFunc; mat.stencilRef = 1;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;                       // instances are spread over the whole globe
  mesh.renderOrder = 0.6;                           // over surface/water, under clouds/atmo
  mesh.visible = false;
  scene.add(mesh);
  return { mesh, uni };
}

// Drive life density from the bio stats (0..5 each) + sea level. Visibility is owned by the orchestrator
// (full-screen only). Hidden entirely on lifeless planets.
function applyScatter(s, sp, grass = 0, plants = 0, trees = 0) {
  if (!s) return;
  const dens = (x) => Math.min(0.6, (Math.min(x, 5) / 5) * 0.6);
  s.uni.uGrass.value = dens(grass); s.uni.uPlants.value = dens(plants); s.uni.uTrees.value = dens(trees);
  s.uni.seaLevel.value = sp.seaLevel;
  s._hasLife = (grass + plants + trees) > 0;
}

function disposeScatter(s) { s?.mesh.geometry.dispose(); s?.mesh.material.dispose(); }

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 6. BLOOM POST-PROCESSING — full-screen planet only
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// Renders the planet scene into an offscreen RT, extracts bright areas, blurs them at low resolution
// (separable), and composites base+bloom into the slot rect, masked to the circular slot. The renderer's
// scissor/viewport/target state is restored after, so the galaxy + other views are unaffected.
const QUAD_VS = /* glsl */`
varying vec2 vUv;
void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }`;

const BRIGHT_FS = /* glsl */`
uniform sampler2D tDiffuse; uniform float threshold; varying vec2 vUv;
void main(){
  vec4 c=texture2D(tDiffuse,vUv);
  float l=dot(c.rgb,vec3(0.299,0.587,0.114));
  float k=smoothstep(threshold,threshold+0.35,l);
  gl_FragColor=vec4(c.rgb*k*c.a,c.a);
}`;

const BLUR_FS = /* glsl */`
uniform sampler2D tDiffuse; uniform vec2 dir; uniform vec2 res; varying vec2 vUv;
void main(){
  vec2 px=dir/res;
  vec4 s=texture2D(tDiffuse,vUv)*0.2270270270;
  s+=texture2D(tDiffuse,vUv+px*1.3846153846)*0.3162162162;
  s+=texture2D(tDiffuse,vUv-px*1.3846153846)*0.3162162162;
  s+=texture2D(tDiffuse,vUv+px*3.2307692308)*0.0702702703;
  s+=texture2D(tDiffuse,vUv-px*3.2307692308)*0.0702702703;
  gl_FragColor=s;
}`;

const COMP_FS = /* glsl */`
uniform sampler2D tBase; uniform sampler2D tBloom; uniform float strength; varying vec2 vUv;
void main(){
  vec4 base=texture2D(tBase,vUv);
  vec3 bloom=texture2D(tBloom,vUv).rgb;
  vec3 rgb=base.rgb+bloom*strength;
  float a=clamp(base.a + dot(bloom,vec3(0.333))*strength, 0.0, 1.0);
  // Contain everything (incl. the bloom halo) inside the circular slot — the .planet-viewer is a CSS circle,
  // and the WebGL canvas behind it isn't clipped by that border-radius, so the halo must be masked here.
  float mask=smoothstep(0.5,0.47,length(vUv-0.5));
  gl_FragColor=vec4(rgb,a*mask);
}`;

let _sceneRT = null, _bloomA = null, _bloomB = null, _rtW = 0, _rtH = 0;
const _quadScene = new THREE.Scene();
const _quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const _quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
_quadScene.add(_quad);
const _bright = new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, threshold: { value: 0.65 } }, vertexShader: QUAD_VS, fragmentShader: BRIGHT_FS, depthTest: false, depthWrite: false });
const _blur = new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, dir: { value: new THREE.Vector2() }, res: { value: new THREE.Vector2() } }, vertexShader: QUAD_VS, fragmentShader: BLUR_FS, depthTest: false, depthWrite: false });
const _comp = new THREE.ShaderMaterial({ uniforms: { tBase: { value: null }, tBloom: { value: null }, strength: { value: 1.1 } }, vertexShader: QUAD_VS, fragmentShader: COMP_FS, transparent: true, depthTest: false, depthWrite: false });

function _ensureBloomRT(w, h) {
  if (w === _rtW && h === _rtH && _sceneRT) return;
  _rtW = w; _rtH = h;
  const opt = { depthBuffer: true, stencilBuffer: true, type: THREE.UnsignedByteType };
  _sceneRT?.dispose(); _bloomA?.dispose(); _bloomB?.dispose();
  _sceneRT = new THREE.WebGLRenderTarget(w, h, opt);
  const bw = Math.max(1, w >> 2), bh = Math.max(1, h >> 2);   // bloom at quarter res
  _bloomA = new THREE.WebGLRenderTarget(bw, bh, { depthBuffer: false, stencilBuffer: false });
  _bloomB = new THREE.WebGLRenderTarget(bw, bh, { depthBuffer: false, stencilBuffer: false });
  _blur.uniforms.res.value.set(bw, bh);
}

// Render `scene`+`discScene` with bloom into `rect` on the canvas. `blend` keeps the galaxy behind.
function renderBloom(renderer, scene, camera, discScene, discCam, rect, blend = false) {
  const dpr = renderer.getPixelRatio();
  const w = Math.max(2, Math.round(rect.width * dpr)), h = Math.max(2, Math.round(rect.height * dpr));
  _ensureBloomRT(w, h);

  const prevTarget = renderer.getRenderTarget();
  renderer.setScissorTest(false);

  // 1) scene → sceneRT. NOTE: do NOT call renderer.setViewport for render-target passes — that path
  //    multiplies by pixelRatio and flips against the CANVAS height (correct only for the default
  //    framebuffer), which on a HiDPI screen blows the viewport past the RT and shifts/crops the planet.
  //    setRenderTarget already applies each target's own full-size (device-px) viewport.
  renderer.setRenderTarget(_sceneRT);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, true);
  renderer.render(discScene, discCam);
  renderer.render(scene, camera);

  // 2) bright-pass → _bloomA (quarter res)
  _quad.material = _bright; _bright.uniforms.tDiffuse.value = _sceneRT.texture;
  renderer.setRenderTarget(_bloomA); renderer.clear(true, false, false);
  renderer.render(_quadScene, _quadCam);

  // 3) separable blur _bloomA → _bloomB (H) → _bloomA (V)
  _quad.material = _blur;
  _blur.uniforms.tDiffuse.value = _bloomA.texture; _blur.uniforms.dir.value.set(1, 0);
  renderer.setRenderTarget(_bloomB); renderer.clear(true, false, false);
  renderer.render(_quadScene, _quadCam);
  _blur.uniforms.tDiffuse.value = _bloomB.texture; _blur.uniforms.dir.value.set(0, 1);
  renderer.setRenderTarget(_bloomA); renderer.clear(true, false, false);
  renderer.render(_quadScene, _quadCam);

  // 4) composite base+bloom → canvas slot rect
  renderer.setRenderTarget(prevTarget);
  renderer.setScissorTest(true);
  if (!setViewportRect(rect)) return;
  if (!blend) { renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false); }
  _quad.material = _comp; _comp.uniforms.tBase.value = _sceneRT.texture; _comp.uniforms.tBloom.value = _bloomA.texture;
  renderer.render(_quadScene, _quadCam);
}

// ════════════════════════════════════════════════════════════════════════════════════════════════════
// 7. ORCHESTRATOR + PUBLIC API
// ════════════════════════════════════════════════════════════════════════════════════════════════════
// Tunables. camDist frames the globe inside the circular slot: bigger = smaller globe with more margin
// (the surface radius is ~13.2 incl. peaks; at this distance the whole sphere + halo sit well inside the ring).
// heightCacheMax bounds how many baked height-map render targets stay resident (LRU). Each in-map globe
// binds its own; the bake is cheap + synchronous, so a miss just re-bakes (no async "smooth" gap) — the
// cache only spares repeated per-frame bakes. Kept modest (was 128): each RT is GPU memory, and too many
// resident targets raised mobile GPU pressure → WebGL context loss. Re-baking on eviction is ~sub-ms.
const CFG = { spinSpeed: 0.05, cloudDrift: 0.02, heightCacheMax: 32, camDist: 42 };

// Low-end (mobile) tier: phones can't afford the full-screen bloom post chain + the detail-only surface
// effects + the 3D life scatter on top of a large resident galaxy — diving froze. On coarse-pointer
// devices the dived planet renders the CHEAP tier instead (no bloom, no scatter, detail=0 — same look the
// in-map dive globes use), filling the slot directly. Detected once; desktop keeps the full look.
const _LOW_END = (typeof window !== 'undefined' && window.matchMedia
  && window.matchMedia('(pointer: coarse)').matches) || false;

let _viewer = null;
let _registered = false;

// ── per-planet height maps — baked ON THE GPU (client-side), lazy + LRU ─────────────
// Terrain is purely cosmetic (no server game-logic reads it), so the height field is generated on the
// client GPU instead of fetched from the API: a one-time render pass per planet bakes the value-noise
// terrain (ported 1:1 from the former server game/terrain.py) into an RGBA8 render target, packing the
// 16-bit height into R/G exactly as the old PNG did — so the sampling shaders (HEIGHT_GLSL sampleH) are
// unchanged. The bake is a single fullscreen pass (~sub-ms) and SYNCHRONOUS, so a globe is never "smooth
// while loading", and there is no server CPU / network for terrain at all (scales to any galaxy size).
const _heightCache = new Map();
const _blankHeight = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
_blankHeight.needsUpdate = true;

// On a WebGL context restore the baked render targets are gone (GPU memory was lost) — drop them so each
// globe re-bakes a fresh one on its next render (the bake is synchronous, so no visible gap).
onContextRestore(() => {
  for (const e of _heightCache.values()) { try { e.rt && e.rt.dispose(); } catch (_) { /* best-effort */ } }
  _heightCache.clear();
});

// Both the detail screen and the in-map globes bake the full 512x256 height map: at 256x128 the on-map
// globes looked under-defined. Same resolution ⇒ they SHARE the per-planet cache entry (keyed by id+res),
// so a planet is baked once and reused by both — no extra bakes.
const DEFAULT_HMAP = { w: 512, h: 256 };
const INMAP_HMAP = { w: 512, h: 256 };

// GPU bake shader — GLSL3 (WebGL2) for exact 32-bit unsigned hashing, a 1:1 port of game/terrain.py
// (_hash3 / _value_noise / _fractal / heightmap_equirect shaping). Output packs height into R/G like the
// old PNG, so sampleH (HEIGHT_GLSL) decodes it unchanged.
const _BAKE_VERT = `in vec3 position;
in vec2 uv;
out vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const _BAKE_FRAG = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform int uSeed;
uniform float period, sharpness, persistence, lacunarity;
uniform vec3 uoff;
const float PI = 3.141592653589793;
uint hash3(int ix, int iy, int iz, uint s){
  uint h = uint(ix)*374761393u + uint(iy)*668265263u + uint(iz)*1440662683u + s;
  h ^= (h >> 13u); h *= 1274126177u; h ^= (h >> 16u);
  return h;
}
float hf(int ix, int iy, int iz, uint s){ return float(hash3(ix,iy,iz,s)) / 4294967295.0; }
float valueNoise(vec3 P, uint s){
  vec3 i = floor(P); vec3 f = P - i; vec3 u = f*f*(3.0-2.0*f);
  int ix=int(i.x), iy=int(i.y), iz=int(i.z);
  float x00=mix(hf(ix,iy,iz,s),     hf(ix+1,iy,iz,s),     u.x);
  float x10=mix(hf(ix,iy+1,iz,s),   hf(ix+1,iy+1,iz,s),   u.x);
  float x01=mix(hf(ix,iy,iz+1,s),   hf(ix+1,iy,iz+1,s),   u.x);
  float x11=mix(hf(ix,iy+1,iz+1,s), hf(ix+1,iy+1,iz+1,s), u.x);
  float y0=mix(x00,x10,u.y); float y1=mix(x01,x11,u.y);
  return mix(y0,y1,u.z)*2.0-1.0;
}
float fractal(vec3 P){
  float total=0.0, amp=1.0, maxAmp=0.0, per=period;
  uint s = uint(uSeed);
  for(int o=0;o<5;o++){
    total += amp * valueNoise(P/per, s + uint(o)*1013u);
    maxAmp += amp; amp *= persistence; per /= lacunarity;
  }
  return maxAmp>0.0 ? total/maxAmp : total;
}
void main(){
  // equirect → 3D direction. lat uses (1-vUv.y) because render-target textures are NOT flipped (flipY=false),
  // whereas the old PNG was loaded with flipY=true — this keeps each planet's terrain identical to before.
  float lon = vUv.x * 2.0 * PI; float lat = (1.0 - vUv.y) * PI;
  vec3 dir = vec3(sin(lat)*cos(lon), cos(lat), sin(lat)*sin(lon));
  float n = fractal(dir + uoff);
  float h01 = clamp((n+1.0)*0.5, 0.0, 1.0);
  h01 = clamp((h01-0.38)*1.7+0.38, 0.0, 1.0);                  // marked relief (same shaping as the server)
  float h = pow(h01, 1.15 + (sharpness-2.0)*0.12);
  float v = floor(clamp(h,0.0,1.0)*65535.0);                  // pack 16-bit height → R (high), G (low)
  float hi = floor(v/256.0);
  fragColor = vec4(hi/255.0, (v - hi*256.0)/255.0, 0.0, 1.0);
}`;
const _bakeScene = new THREE.Scene();
const _bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const _bakeMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, vertexShader: _BAKE_VERT, fragmentShader: _BAKE_FRAG,
  depthTest: false, depthWrite: false,
  uniforms: {
    uSeed: { value: 0 }, period: { value: 0.5 }, sharpness: { value: 2.0 },
    persistence: { value: 0.5 }, lacunarity: { value: 1.8 }, uoff: { value: new THREE.Vector3() },
  },
});
_bakeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), _bakeMat));

// Render the planet's terrain into a fresh RGBA8 target once. Per-planet params mirror game/terrain.py
// _seed_params + the uOff seed (float64 in JS as on the old server; float32 uniform truncation is
// visually irrelevant). State (render target + scissor) is saved/restored — this runs mid-frame.
function bakeHeightRT(planetId, w, h) {
  const renderer = getRenderer();
  const rt = new THREE.WebGLRenderTarget(w, h, {
    depthBuffer: false, stencilBuffer: false, type: THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
  });
  rt.texture.wrapS = THREE.RepeatWrapping;        // seamless in longitude, like the old PNG
  rt.texture.wrapT = THREE.ClampToEdgeWrapping;
  rt.texture.colorSpace = THREE.NoColorSpace;     // raw packed bytes, no sRGB transform
  const sid = Math.abs(planetId | 0);
  const u = _bakeMat.uniforms;
  u.uSeed.value = sid & 0xFFFFFFFF;               // planet ids are well under 2^31 → fits the int uniform
  u.period.value = 0.45 + ((sid * 0.217) % 0.35);
  u.sharpness.value = 2.0 + ((sid * 0.113) % 1.2);
  u.persistence.value = 0.40 + ((sid * 0.073) % 0.18);
  u.lacunarity.value = 1.60 + ((sid * 0.051) % 0.60);
  const s1000 = sid % 1000;
  u.uoff.value.set((s1000 * 0.137) % 3.0, (s1000 * 0.251) % 3.0, (s1000 * 0.493) % 3.0);

  const prevRT = renderer.getRenderTarget();
  const prevScissor = renderer.getScissorTest();
  renderer.setScissorTest(false);                 // bake covers the whole target (no leftover scissor box)
  renderer.setRenderTarget(rt);
  renderer.render(_bakeScene, _bakeCam);
  renderer.setRenderTarget(prevRT);
  renderer.setScissorTest(prevScissor);
  return rt;
}

function heightEntry(planetId, res) {
  if (planetId == null) return null;
  const dim = res || DEFAULT_HMAP;
  const key = `${planetId}@${dim.w}x${dim.h}`;
  let e = _heightCache.get(key);
  if (e) { _heightCache.delete(key); _heightCache.set(key, e); return e; }
  const rt = bakeHeightRT(planetId, dim.w, dim.h);
  e = { rt, tex: rt.texture, loaded: true };       // GPU bake is synchronous → ready this frame
  _heightCache.set(key, e);
  while (_heightCache.size > CFG.heightCacheMax) {
    const k = _heightCache.keys().next().value; const old = _heightCache.get(k); _heightCache.delete(k); old.rt?.dispose?.();
  }
  return e;
}
function bindHeight(u, planetId, res) {
  const e = heightEntry(planetId, res);
  u.heightMap.value = (e && e.loaded) ? e.tex : _blankHeight;
  u.hasHeight.value = (e && e.loaded) ? 1.0 : 0.0;
}
export function prefetchHeightmap(planetId, res) { heightEntry(planetId, res); }

// Copy the per-frame terrain/animation state from the surface uniforms into the water + scatter.
function syncFrame(v, t) {
  if (v.water) {
    const w = v.water.uni;
    w.heightMap.value = v.u.heightMap.value;
    w.hasHeight.value = v.u.hasHeight.value;
    w.planetRotY.value = v.u.planetRotY.value;
    w.detail.value = v.u.detail.value;
    w.time.value = t;
  }
  v.u.time.value = t;                                 // drives the molten-lava flow animation
  v.u.cloudRotY.value = v.shells.clouds.rotation.y;   // align the surface cloud-shadows with the cloud mesh drift
  if (v.scatter) {
    const s = v.scatter.uni;
    s.heightMap.value = v.u.heightMap.value;
    s.hasHeight.value = v.u.hasHeight.value;
    s.planetRotY.value = v.u.planetRotY.value;
  }
}

const _uOffOf = (planetId) => {
  const sid = Math.abs(planetId | 0) % 1000;
  return new THREE.Vector3((sid * 0.137) % 3.0, (sid * 0.251) % 3.0, (sid * 0.493) % 3.0);
};
const _hue = (hue, planetId) => (hue != null ? hue : planetSeed(planetId));
// Old look: near-white clouds with just a hint of the atmosphere hue (hsl(hue, 0.22, 0.78)).
const _cloudTint = (atmoColor) => { const [h] = rgbToHsl(...atmoColor); return hslToRgb(h, 0.22, 0.78); };

// Compute + push the full per-planet appearance into the shared scene.
function applyAppearance(p, alpha = 1) {
  const v = _viewer; if (!v) return;
  const hue = _hue(p.hue ?? null, p.planetId || 0);
  const sp = surfaceParams(p.atmosphere || 0, p.temperature || 0, p.grass || 0, p.plants || 0, p.trees || 0, hue);
  applySurface(v.u, sp, p.planetId || 0);
  const ap = atmoParams(p.atmosphere || 0, sp.atmoColor, _cloudTint(sp.atmoColor));
  applyAtmosphere(v.shells, ap, alpha);
  v.shells.cUni.uOff.value.copy(v.u.uOff.value);
  applyWater(v.water, sp);
  applyRing(v.ring, ringParams(p.planetId || 0));
  applyScatter(v.scatter, sp, p.grass || 0, p.plants || 0, p.trees || 0);
}

// ── full-screen / dive render (one planet) ──────────────────────────────────────────
export function renderPlanetAt(rect, alpha = 1, blend = false) {
  const v = _viewer; if (!v || !rect) return;
  v.controls.update();
  const t = v.clock.getElapsedTime();
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  // Low-end (mobile): cheap tier — no bloom RT chain, no scatter, detail=0 — so the dive doesn't freeze.
  if (_LOW_END) {
    v.u.detail.value = 0.0;
    if (v.scatter) v.scatter.mesh.visible = false;
    v.u.planetRotY.value = t * CFG.spinSpeed;
    v.shells.clouds.rotation.y = t * CFG.cloudDrift;
    bindHeight(v.u, v.planetId);
    syncFrame(v, t);
    v.u.uOpacity.value = a;
    const asp = rect.height > 0 ? rect.width / rect.height : 1;
    if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
    if (!setViewportRect(rect)) return;
    if (!blend) { v.renderer.setClearColor(0x000000, 0); v.renderer.clear(true, false, false); }
    v.renderer.clear(false, true, true);
    v.renderer.render(v.discScene, v.discCam);
    v.renderer.render(v.scene, v.camera);
    return;
  }
  v.u.detail.value = 1.0;
  v.u.planetRotY.value = t * CFG.spinSpeed;
  v.shells.clouds.rotation.y = t * CFG.cloudDrift;
  if (v.scatter) v.scatter.mesh.visible = !!v.scatter._hasLife;   // 3D life: full-screen only
  bindHeight(v.u, v.planetId);
  syncFrame(v, t);
  v.u.uOpacity.value = a;
  const asp = rect.height > 0 ? rect.width / rect.height : 1;
  if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
  // Full-screen planet = real bloom (atmosphere bleeds outward). The RT chain restores renderer state.
  renderBloom(v.renderer, v.scene, v.camera, v.discScene, v.discCam, rect, blend);
}

function planetFrame() {
  const v = _viewer; if (!v) return;
  // Render every frame (full rate) — half-rate made dragging-to-rotate the planet judder on high-refresh
  // displays. Kept aligned with the galaxy (which also renders at the display rate).
  const br = v.slotEl.getBoundingClientRect();
  const left = br.left + v.slotEl.clientLeft, top = br.top + v.slotEl.clientTop;
  const width = v.slotEl.clientWidth, height = v.slotEl.clientHeight;
  renderPlanetAt({ left, top, width, height, right: left + width, bottom: top + height });
}

// ── public API ──────────────────────────────────────────────────────────────────────
window.initPlanetViewer = function (slotEl, params = {}, opts = {}) {
  window.destroyPlanetViewer();
  const renderer = getRenderer();
  const scene = new THREE.Scene();

  // Invisible circular stencil mask (clip globe + shells to the slot circle); no dark backdrop fill.
  const discScene = new THREE.Scene();
  discScene.add(new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({
    depthWrite: false, colorWrite: false, stencilWrite: true, stencilRef: 1,
    stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
  })));
  const discCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, 0, CFG.camDist);
  const controls = new OrbitControls(camera, slotEl);
  controls.enableDamping = true; controls.dampingFactor = 0.06; controls.autoRotate = false;
  controls.enablePan = false; controls.enableZoom = false;
  controls.minPolarAngle = Math.PI * 0.15; controls.maxPolarAngle = Math.PI * 0.85;

  const planetId = params.planetId || 0;
  const uOff = _uOffOf(planetId);
  const lightDir = new THREE.Vector3(1, 1, 1);

  const u = makeSurfaceUniforms(_blankHeight);
  u.lightDirection.value = lightDir;
  u.uOff.value.copy(uOff);
  const pGeo = new THREE.SphereGeometry(1, 64, 64); pGeo.computeTangents();
  const pMat = new THREE.ShaderMaterial({ vertexShader: SURFACE_VERT, fragmentShader: SURFACE_FRAG, uniforms: u, transparent: true });
  pMat.stencilWrite = true; pMat.stencilFunc = THREE.EqualStencilFunc; pMat.stencilRef = 1;
  scene.add(new THREE.Mesh(pGeo, pMat));

  const shells = buildAtmosphere(scene, lightDir, uOff);
  const water = buildWater(scene, lightDir, _blankHeight);
  const ring = buildRing(scene, lightDir);
  const scatter = buildScatter(scene, lightDir, _blankHeight);
  bindHeight(u, planetId);

  _viewer = { renderer, controls, scene, camera, slotEl, discScene, discCam, u, pGeo, pMat, lightDir, shells, water, ring, scatter, planetId, lastParams: { planetId, ...params }, _fc: 0, clock: new THREE.Clock(true) };
  applyAppearance(_viewer.lastParams, 1);

  if (!_registered) { registerView('planet', { frame: planetFrame }); _registered = true; }
  if (opts.activate !== false) setViewActive('planet', true);
};

window.updatePlanetViewer = function (params = {}) {
  const v = _viewer; if (!v) return;
  if (params.planetId != null && params.planetId !== v.planetId) {
    v.planetId = params.planetId;
    v.u.uOff.value.copy(_uOffOf(params.planetId));
    if (v.controls.reset) v.controls.reset();
    v.lastParams = { ...params };                          // new planet → drop the old planet's hue
  } else {
    // Merge over the last-applied params: partial updates (e.g. terraform sends only atmosphere/temperature)
    // must NOT drop hue, or the palette would fall back to the seed and the colour jumps.
    v.lastParams = { ...v.lastParams, ...params };
  }
  applyAppearance({ planetId: v.planetId, ...v.lastParams }, v.u.uOpacity.value);
};

window.destroyPlanetViewer = function () {
  const v = _viewer; if (!v) return; _viewer = null;
  v.controls.dispose?.();
  disposeAtmosphere(v.shells);
  disposeWater(v.water);
  disposeRing(v.ring);
  disposeScatter(v.scatter);
  v.pMat.dispose(); v.pGeo.dispose();
  v.discScene?.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
};
window.pausePlanetViewer = function () { setViewActive('planet', false); };
window.resumePlanetViewer = function () { if (_viewer) setViewActive('planet', true); };

// ── in-map dive globes (galaxy map) — cheap tier; same scene re-skinned per planet ──
export function ensurePlanetField() {
  if (_viewer) return;
  window.initPlanetViewer(document.createElement('div'), { atmosphere: 0 }, { activate: false });
}

export function renderPlanetParamsAt(rect, params, alpha = 1) {
  const v = _viewer; if (!v || !rect) return;
  if (params.planetId != null && params.planetId !== v.planetId) {
    v.planetId = params.planetId; v.u.uOff.value.copy(_uOffOf(params.planetId));
  }
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  const t = v.clock.getElapsedTime();
  v.u.detail.value = 1.0;                     // full surface detail (cloud shadows, water ripples) like full-screen
  if (v.scatter) v.scatter.mesh.visible = false;   // 3D vegetation scatter stays off in-map (geometry-heavy)
  v.u.planetRotY.value = t * CFG.spinSpeed;
  v.shells.clouds.rotation.y = t * CFG.cloudDrift;
  applyAppearance({ ...params }, a);
  bindHeight(v.u, params.planetId, INMAP_HMAP);   // full-res (512x256) height map, shared with the detail screen
  syncFrame(v, t);
  v.u.uOpacity.value = a;
  const asp = rect.height > 0 ? rect.width / rect.height : 1;
  if (Math.abs(v.camera.aspect - asp) > 0.001) { v.camera.aspect = asp; v.camera.updateProjectionMatrix(); }
  if (!setViewportRect(rect)) return;
  v.renderer.setClearColor(0x000000, 0);
  v.renderer.clear(false, true, true);
  v.renderer.render(v.discScene, v.discCam);
  v.renderer.render(v.scene, v.camera);
}

export function disposePlanet() { window.destroyPlanetViewer(); }
