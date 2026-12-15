// Rivendell (Imladris) — an explorable, fully procedural three.js fan tribute.
// Fan-made tribute, not affiliated with the Tolkien Estate, Middle-earth Enterprises or Warner Bros.
// All geometry is procedural (this repo, MIT). Sky + textures are CC0 (Poly Haven, ambientCG) — see CREDITS.md.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const Q = new URLSearchParams(location.search);
const CAPTURE = Q.has('capture');
const CLEAN = CAPTURE || Q.has('clean');
const TOUCH = matchMedia('(pointer:coarse)').matches;
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
let rng = mulberry32(3018); // Third Age 3018
const rr = (a, b) => a + (b - a) * rng();
const clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const loadEl = document.getElementById('loading');
const status = (s) => { if (loadEl) loadEl.textContent = s; console.log('[stage] ' + s + ' ' + performance.now().toFixed(0)); if (Q.has('dbg')) { try { const x = new XMLHttpRequest(); x.open('GET', '/__log?' + encodeURIComponent(s + ' ' + performance.now().toFixed(0)), false); x.send(); } catch (e) {} } };

// ---------------------------------------------------------------- quality tiers
const TIERS = {
  low:   { sm: 2048, msaa: 0, ao: 0,  vol: 10, rays: 0,  refl: 0,    sky: 'sky4k', trees: 0.4,  lod: 110, sh: 110, leaves: 250,  mist: 0.5 },
  med:   { sm: 4096, msaa: 4, ao: 8,  vol: 18, rays: 32, refl: 0.5,  sky: 'sky8k', trees: 0.7,  lod: 170, sh: 150, leaves: 700,  mist: 0.8 },
  high:  { sm: 4096, msaa: 4, ao: 12, vol: 26, rays: 48, refl: 0.75, sky: 'sky8k', trees: 1,    lod: 240, sh: 190, leaves: 1100, mist: 1 },
  ultra: { sm: 8192, msaa: 8, ao: 16, vol: 40, rays: 80, refl: 1,    sky: 'sky8k', trees: 1,    lod: 340, sh: 240, leaves: 1600, mist: 1 },
};
const QNAME = Q.get('q');
const TIER = TIERS[QNAME] ? QNAME : (CAPTURE ? 'ultra' : (TOUCH ? 'low' : 'med'));
const QT = TIERS[TIER];

// ---------------------------------------------------------------- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: CAPTURE });
renderer.setClearColor(0x000000, 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = Number(Q.get('exp') ?? 0.78);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 30000);

// Sun matched to the HDRI: Poly Haven "table_mountain_1_puresky" (CC0) — clear sun disc at 12.85 deg elevation, u = 0.6374.
// The valley runs along z and opens toward the sun, so warm light rakes straight down it.
const SUN_EL = THREE.MathUtils.degToRad(Number(Q.get('el') ?? 12.85));
const SUN_AZ = Math.atan2(0.989, -0.15);
const sunDir = new THREE.Vector3(Math.cos(SUN_EL) * Math.cos(SUN_AZ), Math.sin(SUN_EL), Math.cos(SUN_EL) * Math.sin(SUN_AZ)).normalize();
const SUN_COL = new THREE.Color(1.0, 0.74, 0.45); // HDRI sun measured (1, .90, .59), pushed a touch warmer for golden hour

// ---------------------------------------------------------------- assets
const texLoader = new THREE.TextureLoader();
const MAXANI = renderer.capabilities.getMaxAnisotropy();
function loadTex(url, { srgb = true, repeat = true, aniso = 8 } = {}) {
  return texLoader.loadAsync(url).then(t => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(aniso, MAXANI);
    return t;
  });
}
status('GATHERING STONE FROM THE MISTY MOUNTAINS…');
const TEXN = ['rock', 'stone', 'pave', 'patina', 'moss', 'grass', 'leaves', 'ground', 'bark'];
const texList = await Promise.all([
  loadTex('assets/sky/' + QT.sky + '.jpg', { srgb: false, repeat: false, aniso: 4 }),
  ...TEXN.flatMap(n => [loadTex('assets/tex/' + n + '_c.jpg'), loadTex('assets/tex/' + n + '_n.jpg', { srgb: false })]),
]);
const skyTex = texList[0];
const TX = {}; TEXN.forEach((n, i) => { TX[n] = texList[1 + i * 2]; TX[n + 'N'] = texList[2 + i * 2]; });
skyTex.wrapS = THREE.RepeatWrapping; skyTex.wrapT = THREE.ClampToEdgeWrapping;
skyTex.minFilter = THREE.LinearMipmapLinearFilter; skyTex.generateMipmaps = true;

// Sky stored as Reinhard-encoded JPG (e = x / (1 + x), linear HDR x): small, keeps highlights.
const SKY_GLSL = `
uniform sampler2D uSky; uniform float uSkyRot, uSkyGain; uniform vec3 uSunDirW;
vec3 skyDecode(vec3 e){ e = min(e, vec3(0.985)); return e / (1.0 - e); }
vec2 skyUV(vec3 d){
  float u = atan(d.z, d.x) * 0.15915494 + 0.5 + uSkyRot;
  float el = asin(clamp(d.y, -1.0, 1.0)) * 57.29578;
  return vec2(u, clamp((el + 4.0) / 94.0, 0.003, 0.997));
}
vec3 skyWarm(vec3 c, vec3 d){ float mu = max(dot(d, uSunDirW), 0.0); return c * mix(vec3(1.0), vec3(1.25, 1.0, 0.74), pow(mu, 3.0) * 0.6) * uSkyGain; }
vec3 skyAt(vec3 d){
  d = normalize(d); vec2 uv = skyUV(d);
  vec2 uvb = vec2(fract(uv.x + 0.5) - 0.5, uv.y);
  vec2 dx = dFdx(uv), dy = dFdy(uv), dxb = dFdx(uvb), dyb = dFdy(uvb);
  if (dot(dxb, dxb) + dot(dyb, dyb) < dot(dx, dx) + dot(dy, dy)) { dx = dxb; dy = dyb; }
  return skyWarm(skyDecode(textureGrad(uSky, uv, dx, dy).rgb), d);
}
vec3 skyAtLod(vec3 d, float lod){ d = normalize(d); return skyWarm(skyDecode(textureLod(uSky, skyUV(d), lod).rgb), d); }
`;
const skyU = {
  uSky: { value: skyTex }, uSkyGain: { value: Number(Q.get('sky') ?? 1.0) }, uSunDirW: { value: sunDir },
  uSkyRot: { value: 0.6374 - (Math.atan2(sunDir.z, sunDir.x) / (2 * Math.PI) + 0.5) },
  uSunCol: { value: new THREE.Vector3(SUN_COL.r, SUN_COL.g, SUN_COL.b) },
};
function skyMaterial(disc) {
  return new THREE.ShaderMaterial({
    uniforms: { ...skyU, uSunDisc: { value: disc } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }',
    fragmentShader: SKY_GLSL + `
      uniform float uSunDisc; uniform vec3 uSunCol; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir); vec3 c = skyAt(d);
        float mu = dot(d, uSunDirW);
        c += uSunCol * (smoothstep(0.99997, 0.999988, mu) * 420.0 + pow(max(mu, 0.0), 2500.0) * 12.0) * uSunDisc;
        gl_FragColor = vec4(c, 1.0);
      }`,
    side: THREE.BackSide, depthWrite: false,
  });
}
const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 96, 48), skyMaterial(1));
skyMesh.renderOrder = -1000; skyMesh.frustumCulled = false;
scene.add(skyMesh);

const pmrem = new THREE.PMREMGenerator(renderer);
{
  const envScene = new THREE.Scene();
  const s2 = new THREE.Mesh(new THREE.SphereGeometry(500, 64, 32), skyMaterial(0)); s2.renderOrder = -1;
  envScene.add(s2);
  // lower hemisphere: dark warm forest/rock bounce so the IBL doesn't light things from below with sky blue
  const g = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16, 0, Math.PI * 2, Math.PI / 2 + 0.01, Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.12, 0.08), side: THREE.BackSide }));
  envScene.add(g);
  scene.environment = pmrem.fromScene(envScene, 0.02).texture;
  scene.environmentIntensity = Number(Q.get('env') ?? 0.75);
}

const sun = new THREE.DirectionalLight(SUN_COL, Number(Q.get('sun') ?? 5.0));
sun.castShadow = true;
const SMS = Math.min(Number(Q.get('sm') ?? QT.sm), renderer.capabilities.maxTextureSize); sun.shadow.mapSize.set(SMS, SMS);
const SH = Number(Q.get('shd') ?? QT.sh);
Object.assign(sun.shadow.camera, { left: -SH, right: SH, top: SH, bottom: -SH, near: 10, far: 3000 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.08;
scene.add(sun, sun.target);

const U = {
  uTime: { value: 0 },
  uWindDir: { value: new THREE.Vector2(0.3, 0.95).normalize() },
  uWind: { value: 1.0 },
  uSunView: { value: new THREE.Vector3() },
  uSunCol: { value: new THREE.Vector3(SUN_COL.r, SUN_COL.g, SUN_COL.b) },
  uTerrSh: { value: null },          // horizon map: height below which a point is in terrain (cliff) shadow
  uTB: { value: new THREE.Vector4() },
};

// ---------------------------------------------------------------- shared shader hooks
const GLSL_NOISE = `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y); }
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;
const TERR_SUN_GLSL = `
uniform sampler2D uTerrSh; uniform vec4 uTB;
float terrSun(vec3 p){ vec2 uv = (p.xz - uTB.xy) / uTB.zw; if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  float h = texture2D(uTerrSh, uv).r; return smoothstep(h - 4.0, h + 2.0, p.y); }
`;
const TRI_GLSL = `
vec3 triW(vec3 n, float k){ vec3 w = pow(abs(n), vec3(k)); return w / (w.x + w.y + w.z); }
vec4 triTex(sampler2D t, vec3 p, vec3 w, float s){ return texture2D(t, p.zy * s) * w.x + texture2D(t, p.xz * s) * w.y + texture2D(t, p.xy * s) * w.z; }
vec3 triNrm(sampler2D t, vec3 p, vec3 n, vec3 w, float s, float k){
  vec3 tx = texture2D(t, p.zy * s).xyz * 2.0 - 1.0, ty = texture2D(t, p.xz * s).xyz * 2.0 - 1.0, tz = texture2D(t, p.xy * s).xyz * 2.0 - 1.0;
  tx.xy *= k; ty.xy *= k; tz.xy *= k;
  vec3 sg = sign(n); tx.x *= sg.x; ty.x *= sg.y; tz.x *= -sg.z;
  tx = vec3(tx.xy + n.zy, abs(tx.z) * n.x); ty = vec3(ty.xy + n.xz, abs(ty.z) * n.y); tz = vec3(tz.xy + n.xy, abs(tz.z) * n.z);
  return normalize(tx.zyx * w.x + ty.xzy * w.y + tz.xyz * w.z);
}
`;
const RD = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
function litChunk(extra) {
  const L0 = THREE.ShaderChunk.lights_fragment_begin;
  const i = L0.indexOf('NUM_DIR_LIGHTS > 0'); const j = L0.indexOf(RD, i);
  return L0.slice(0, j) + 'directLight.color *= terrSun(vWPos);\n' + (extra || '') + L0.slice(j);
}
// Leaf transmission: inside the light loop, so it only appears where the sun really reaches (shadow map + cliff shadows).
const LEAF_LIGHT = `
 { float bk = max(-dot(geometryNormal, directLight.direction), 0.0); float fw = pow(max(dot(-geometryViewDir, directLight.direction), 0.0), 5.0);
   reflectedLight.directDiffuse += directLight.color * material.diffuseColor * vec3(1.1, 0.95, 0.55) * uTransl * (0.45 * bk + 1.6 * fw + 0.25 * fw * bk); }
`;
// M(): every lit material goes through this — world position varying, cliff-shadow term, optional triplanar / leaf / extra code.
function M(mat, o = {}) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    sh.uniforms.uTerrSh = U.uTerrSh; sh.uniforms.uTB = U.uTB; sh.uniforms.uTime = U.uTime;
    let vs = sh.vertexShader, fs = sh.fragmentShader;
    vs = vs.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm;\n' + (o.vsHead || ''))
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
      { vec4 wq = vec4(transformed, 1.0); vec3 wn = objectNormal;
      #ifdef USE_INSTANCING
        wq = instanceMatrix * wq; wn = mat3(instanceMatrix) * wn;
      #endif
        vWPos = (modelMatrix * wq).xyz; vWNrm = normalize(mat3(modelMatrix) * wn); }
      ` + (o.vsTail || ''));
    fs = fs.replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm; uniform float uTime;\n' + GLSL_NOISE + TERR_SUN_GLSL + TRI_GLSL + (o.leaf ? 'uniform float uTransl;\n' : '') + (o.fsHead || ''))
      .replace('#include <lights_fragment_begin>', litChunk(o.leaf ? LEAF_LIGHT : ''));
    if (o.leaf) {
      sh.uniforms.uTransl = { value: o.leaf };
      fs = fs.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;'));
    }
    if (o.map) fs = fs.replace('#include <map_fragment>', o.map);
    if (o.normal) fs = fs.replace('#include <normal_fragment_maps>', o.normal);
    if (o.rough) fs = fs.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + o.rough);
    if (o.metal) fs = fs.replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n' + o.metal);
    if (o.post) fs = fs.replace('#include <aomap_fragment>', '#include <aomap_fragment>\n' + o.post);
    if (o.uniforms) Object.assign(sh.uniforms, o.uniforms);
    sh.vertexShader = vs; sh.fragmentShader = fs;
    if (prev) prev(sh, r);
  };
  const key = o.key || ('m' + Math.random().toString(36).slice(2, 8));
  mat.customProgramCacheKey = () => key;
  return mat;
}
// Per-mip alpha rescale + derivative-sharpened alpha: foliage keeps its coverage at every LOD and doesn't shimmer.
const ALPHA_KEEP = `
#ifdef USE_MAP
 { vec2 tsz = vec2(textureSize(map, 0)); vec2 ddx = dFdx(vMapUv * tsz), ddy = dFdy(vMapUv * tsz);
   float ml = max(0.0, 0.5 * log2(max(dot(ddx, ddx), dot(ddy, ddy))));
   diffuseColor.a *= 1.0 + ml * 0.28;
   #ifdef ALPHA_TO_COVERAGE
   diffuseColor.a = clamp((diffuseColor.a - 0.5) / max(fwidth(diffuseColor.a), 0.0001) + 0.5, 0.0, 1.0);
   #endif
 }
#endif
`;
function canvasTex(w, h, draw, { srgb = true, repeat = false, aniso = 8 } = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = Math.min(aniso, MAXANI);
  return t;
}

// ---------------------------------------------------------------- terrain: a deep glacial valley (procedural heightfield)
function hash2(ix, iz) { let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vn(x, z) { const ix = Math.floor(x), iz = Math.floor(z); const fx = x - ix, fz = z - iz; const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1); return (a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz) * 2 - 1; }
function fbmJ(x, z, o = 4) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { s += a * vn(x * f + i * 31.7, z * f - i * 17.3); f *= 2.03; a *= 0.5; } return s; }
const riverX = z => 9 * Math.sin(z * 0.0055 + 0.6) + 5 * Math.sin(z * 0.017 + 1.1);
const WATER_Y = 0.6;
const POOL_Y = Number(Q.get('pooly') ?? 0); // set after layout (formal reflecting pool level)
const carves = []; // { x, z, r, y } bowls (plunge pools)
function Hbase0(x, z) {
  const xr = riverX(z), d = x - xr;
  const n1 = fbmJ(x * 0.0035, z * 0.0035, 4), n2 = fbmJ(x * 0.018 + 3.1, z * 0.018 - 1.7, 4), n3 = fbmJ(x * 0.07, z * 0.07, 3);
  const open = ss(420, 1000, z), cl = 1 - 0.5 * open;
  const shelf = ss(-300, -200, z) * (1 - ss(190, 300, z));
  let y;
  if (d >= 0) {
    const dS = 64 + 112 * shelf + 16 * n1 + open * 120;
    const dw = d + 7 * n2;
    y = 43 * ss(9, 31, dw) + 4 * n3 * ss(12, 28, dw) * (1 - ss(28, 40, dw));
    y += (9 + 2.5 * n2) * ss(31, dS, d) + 1.2 * n3 * ss(36, 60, d);
    const dc = d + 20 * n2 + 26 * n1;
    y += 205 * cl * ss(dS, dS + 50, dc) + 55 * cl * ss(dS + 50, dS + 520, d) + 22 * n1 * ss(dS, dS + 200, d);
  } else {
    const a = -d, dW = 150 + 22 * n1 + open * 120;
    const aw = a + 7 * n2;
    y = 16 * ss(9, 30, aw) + 80 * Math.pow(ss(30, 142, aw), 1.25) + 9 * n2 * ss(30, 142, aw) + 3 * n3 * ss(20, 140, aw);
    const ac = a + 20 * n2 + 26 * n1;
    y += 200 * cl * ss(dW, dW + 46, ac) + 55 * cl * ss(dW + 46, dW + 520, a) + 22 * n1 * ss(dW, dW + 200, a);
  }
  // rock strata ledges on steep parts (cheap "terracing" of cliff faces)
  y += 2.2 * Math.sin(y * 0.33 + n2 * 4.0) * ss(60, 120, y) * (1 - ss(250, 300, y));
  // head wall at the top of the valley (the great fall)
  const hw = 238 * ss(-402, -448, z + 14 * n2) + 32 * ss(-448, -900, z) + 14 * n1;
  y = Math.max(y, hw);
  // river bed with boulders (rapids) — banks rise out of the water about 11 m from the centre
  const ad = Math.abs(d);
  const bed = 1 - ss(6, 11.5, ad);
  y -= 2.6 * bed;
  if (z > -400) y += Math.max(0, n3 - 0.3) * 7 * bed * (0.5 + 0.5 * ss(-0.2, 0.4, fbmJ(z * 0.01, 4.0, 2)));
  return y;
}
function ridgeJ(x, z, o = 3) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < o; i++) { s += a * (1 - Math.abs(vn(x * f + i * 13.1, z * f - i * 7.7))); f *= 2.07; a *= 0.5; } return s; }
function Hbase(x, z) {
  const y = Hbase0(x, z); const e = 2.0;
  const gx = (Hbase0(x + e, z) - Hbase0(x - e, z)) / (2 * e), gz = (Hbase0(x, z + e) - Hbase0(x, z - e)) / (2 * e);
  const slope = Math.hypot(gx, gz); const st = ss(0.9, 2.2, slope);
  if (st <= 0) return y;
  // horizontal rock strata: stepped ledges (flat-ish shelves + vertical risers), warped so they wander
  const band = 6.5 + 2.5 * vn(x * 0.004, z * 0.004);
  const yy = y + 4 * vn(x * 0.01 + 5, z * 0.01);
  const k = yy / band, fl = Math.floor(k), fr = k - fl;
  const terr = (fl + ss(0.55, 1.0, fr)) * band - 4 * vn(x * 0.01 + 5, z * 0.01);
  let d = lerp(y, terr, 0.8 * st);
  // vertical buttresses / fracture ribs and blocky rubble
  d += st * (12 * (ridgeJ(x * 0.022, z * 0.022) - 0.55) + 3 * fbmJ(x * 0.09 + 3, z * 0.09, 3) + 1.4 * vn(x * 0.35, z * 0.35));
  return d;
}
function Hf(x, z) {
  let y = Hbase(x, z);
  for (const c of carves) { const r = Math.hypot(x - c.x, z - c.z); if (r < c.r * 1.8) { const rim = c.y + 0.9; y = lerp(Math.max(y, rim), y, ss(c.r * 1.25, c.r * 1.8, r)); y = lerp(c.y - 2.2, y, ss(c.r * 0.55, c.r, r)); } }
  return y;
}
// main river plunge pool at the base of the great fall
carves.push({ x: riverX(-392), z: -392, r: 30, y: WATER_Y });

// grid
const TB = { X0: -800, X1: 800, Z0: -900, Z1: 1000 };
const TDX = 3.2;
const TNX = Math.round((TB.X1 - TB.X0) / TDX) + 1, TNZ = Math.round((TB.Z1 - TB.Z0) / TDX) + 1;
let HG = null; // Float32Array heights
function hGrid(x, z) {
  const fx = clamp((x - TB.X0) / TDX, 0, TNX - 1.001), fz = clamp((z - TB.Z0) / TDX, 0, TNZ - 1.001);
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz, i = iz * TNX + ix;
  return (HG[i] * (1 - tx) + HG[i + 1] * tx) * (1 - tz) + (HG[i + TNX] * (1 - tx) + HG[i + TNX + 1] * tx) * tz;
}
function hAt(x, z) { return (x > TB.X0 && x < TB.X1 && z > TB.Z0 && z < TB.Z1 && HG) ? hGrid(x, z) : Hf(x, z); }
function nAt(x, z, e = 1.6, out = new THREE.Vector3()) { return out.set(hAt(x - e, z) - hAt(x + e, z), 2 * e, hAt(x, z - e) - hAt(x, z + e)).normalize(); }

// ---------------------------------------------------------------- waterfalls: lips found on the rim, path integrated (free fall + sliding on rock)
const FALLS_DEF = [
  // lip search start (x,z), direction toward the valley, width, flow — the great fall at the valley head, then side falls
  { x: riverX(-470), z: -480, dx: 0, dz: 1, w: 38, strands: 7 },
  { x: 300, z: 62, dx: -1, dz: 0, w: 15.6, strands: 5, pool: 7 },
  { x: 300, z: -140, dx: -1, dz: 0.1, w: 11.7, strands: 4, pool: 6 },
  { x: -260, z: -40, dx: 1, dz: 0, w: 18.2, strands: 5 },
  { x: -260, z: 120, dx: 1, dz: -0.1, w: 13, strands: 4 },
  { x: -260, z: -250, dx: 1, dz: 0.15, w: 23.4, strands: 5 },
  { x: 260, z: 360, dx: -1, dz: 0, w: 13, strands: 4 },
  { x: -260, z: 330, dx: 1, dz: 0, w: 10.4, strands: 4 },
  { x: 260, z: -330, dx: -1, dz: 0.2, w: 10.4, strands: 4 },
  { x: 70, z: -96, dx: -1, dz: 0, w: 5.7, strands: 3, gorge: true }, // little stream leaping into the gorge
];
const falls = [];
function marchFall(F) {
  let x = F.x, z = F.z, y = Hbase(x, z);
  const L = Math.hypot(F.dx, F.dz), dx = F.dx / L, dz = F.dz / L;
  let found = false;
  for (let i = 0; i < 600; i++) { const nx = x + dx * 1.0, nz = z + dz * 1.0, ny = Hbase(nx, nz); if (y - ny > (F.gorge ? 0.8 : 1.6)) { found = true; break; } x = nx; z = nz; y = ny; }
  if (!found) return null;
  const pts = []; const nn = new THREE.Vector3();
  let px = x, py = y + 0.3, pz = z, vx = dx * 2.6, vy = 0.3, vz = dz * 2.6, dist = 0, lx = px, ly = py, lz = pz;
  pts.push({ x: px, y: py, z: pz, s: 0, c: 1 });
  const dt = 0.02; let contact = 0, still = 0;
  for (let i = 0; i < 20000; i++) {
    vy -= 9.8 * dt;
    px += vx * dt; py += vy * dt; pz += vz * dt;
    const g = Hbase(px, pz) + 0.4;
    let c = 0;
    if (py < g) {
      c = 1; nAtBase(px, pz, nn);
      py = g;
      const vnn = vx * nn.x + vy * nn.y + vz * nn.z;
      if (vnn < 0) { vx -= vnn * nn.x; vy -= vnn * nn.y; vz -= vnn * nn.z; }
      vx *= 0.992; vy *= 0.992; vz *= 0.992;
    }
    const sp = Math.hypot(vx, vy, vz); if (sp > 28) { const k = 28 / sp; vx *= k; vy *= k; vz *= k; }
    const seg = Math.hypot(px - lx, py - ly, pz - lz);
    if (seg > 1.8) { dist += seg; pts.push({ x: px, y: py, z: pz, s: dist, c }); lx = px; ly = py; lz = pz; }
    if (py < WATER_Y + 0.2 && !F.pool) break;
    if (c && Math.hypot(vx, vz) < 1.2 && vy > -1.0) { still++; if (still > 30) break; } else still = 0;
    if (c && nn.y > (F.pool ? 0.9 : 0.8) && pts.length > 20) break;
    if (pts.length > 400) break;
  }
  if (pts.length < 4) return null;
  const end = pts[pts.length - 1];
  return { F, pts, lip: pts[0], end, dx, dz, height: pts[0].y - end.y };
}
function nAtBase(x, z, out) { const e = 1.2; return out.set(Hbase(x - e, z) - Hbase(x + e, z), 2 * e, Hbase(x, z - e) - Hbase(x, z + e)).normalize(); }
status('CARVING THE VALLEY OF IMLADRIS…');
for (const F of FALLS_DEF) { const f = marchFall(F); if (f) { falls.push(f); if (F.pool) carves.push({ x: f.end.x + f.dx * 3, z: f.end.z + f.dz * 3, r: F.pool + 5, y: 0, fallPool: true }); } }

// heights (pool levels of fall pools are set to their terrain level, then shared with the formal pool below)
for (const c of carves) if (c.fallPool) c.y = Hbase(c.x, c.z) - 0.2;
HG = new Float32Array(TNX * TNZ);
for (let iz = 0; iz < TNZ; iz++) for (let ix = 0; ix < TNX; ix++) HG[iz * TNX + ix] = Hf(TB.X0 + ix * TDX, TB.Z0 + iz * TDX);

function gridGeometry(X0, Z0, NX, NZ, DX, hfun) {
  const pos = new Float32Array(NX * NZ * 3);
  for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) { const i = iz * NX + ix, x = X0 + ix * DX, z = Z0 + iz * DX; pos[i * 3] = x; pos[i * 3 + 1] = hfun(x, z, i); pos[i * 3 + 2] = z; }
  const idx = new Uint32Array((NX - 1) * (NZ - 1) * 6); let k = 0;
  for (let iz = 0; iz < NZ - 1; iz++) for (let ix = 0; ix < NX - 1; ix++) { const a = iz * NX + ix, b = a + 1, c = a + NX, d = c + 1; idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
  return g;
}
const terrGeo = gridGeometry(TB.X0, TB.Z0, TNX, TNZ, TDX, (x, z, i) => HG[i]);
// outer ring: plateau + distant snow-capped peaks (lower toward the sun so it isn't blocked)
const sunH = new THREE.Vector2(sunDir.x, sunDir.z).normalize();
function Mountains(x, z) {
  const ox = Math.max(0, Math.abs(x) - 700), oz = Math.max(0, TB.Z0 - z + 100, z - TB.Z1 + 100);
  const out = Math.hypot(ox, oz);
  const dir = new THREE.Vector2(x, z - 200).normalize();
  const toward = ss(0.2, 0.85, dir.dot(sunH));
  let r = 0, a = 0.5, f = 1;
  for (let i = 0; i < 5; i++) { r += a * (1 - Math.abs(vn(x * 0.0007 * f + i * 7.1, z * 0.0007 * f - i * 3.3))); f *= 2.1; a *= 0.5; }
  return ss(150, 2200, out) * (r * r * 1500 + 150) * (1 - 0.85 * toward);
}
const OD = 90, ON = 161, OX0 = -OD * (ON - 1) / 2;
const outerGeo = gridGeometry(OX0, OX0 + 50, ON, ON, OD, (x, z) => {
  const inside = x > TB.X0 + OD && x < TB.X1 - OD && z > TB.Z0 + OD && z < TB.Z1 - OD;
  return Hf(clamp(x, TB.X0 - 600, TB.X1 + 600), clamp(z, TB.Z0 - 600, TB.Z1 + 600)) + Mountains(x, z) - (inside ? 300 : 0);
});

// horizon map: for each cell, the height below which the cliffs block the sun (soft volumetric shadows + cliff shadows on everything)
status('RAKING GOLDEN LIGHT DOWN THE VALLEY…');
const SNX = 320, SNZ = 380;
{
  const tanEl = Math.tan(SUN_EL), sx = sunDir.x / Math.hypot(sunDir.x, sunDir.z), sz = sunDir.z / Math.hypot(sunDir.x, sunDir.z);
  const data = new Uint16Array(SNX * SNZ * 4);
  const cw = (TB.X1 - TB.X0) / SNX, cd = (TB.Z1 - TB.Z0) / SNZ;
  for (let iz = 0; iz < SNZ; iz++) for (let ix = 0; ix < SNX; ix++) {
    const x0 = TB.X0 + (ix + 0.5) * cw, z0 = TB.Z0 + (iz + 0.5) * cd;
    let m = -1000, t = 3;
    while (t < 2200) {
      const x = x0 + sx * t, z = z0 + sz * t;
      const h = (x > TB.X0 && x < TB.X1 && z > TB.Z0 && z < TB.Z1) ? hGrid(x, z) : 260;
      const v = h - t * tanEl; if (v > m) m = v;
      t += 2.5 + t * 0.015;
    }
    data[(iz * SNX + ix) * 4] = THREE.DataUtils.toHalfFloat(m);
  }
  const tex = new THREE.DataTexture(data, SNX, SNZ, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.needsUpdate = true;
  U.uTerrSh.value = tex; U.uTB.value.set(TB.X0, TB.Z0, TB.X1 - TB.X0, TB.Z1 - TB.Z0);
}

// terrain material: triplanar CC0 rock on cliffs, moss on ledges, forest floor / grass / autumn leaf litter on flats, snow on far peaks
const terrMat = M(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 }), {
  key: 'terrain',
  uniforms: { tRock: { value: TX.rock }, tRockN: { value: TX.rockN }, tGrass: { value: TX.grass }, tGrassN: { value: TX.grassN }, tLeaves: { value: TX.leaves },
    tGround: { value: TX.ground }, tGroundN: { value: TX.groundN }, tMoss: { value: TX.moss } },
  fsHead: 'uniform sampler2D tRock, tRockN, tGrass, tGrassN, tLeaves, tGround, tGroundN, tMoss;\nfloat gRock; float gWet; float gSnow; vec3 gN;\n',
  map: `
    vec3 nW = normalize(vWNrm); vec3 P = vWPos;
    float nz1 = fbm(P.xz * 0.012), nz2 = fbm(P.xz * 0.05 + 7.0), nz3 = vnoise(P.xz * 0.3);
    float slope = 1.0 - nW.y;
    gRock = smoothstep(0.24, 0.40, slope + (nz1 - 0.5) * 0.22 + (nz2 - 0.5) * 0.08);
    vec3 w = triW(nW, 6.0);
    vec3 rock = triTex(tRock, P, w, 1.0 / 9.0).rgb * 0.75 + triTex(tRock, P, w, 1.0 / 37.0).rgb * 0.6;
    { float lm = dot(rock, vec3(0.33)); rock = max(vec3(0.02), (rock - lm) * 1.3 + (lm - 0.32) * 2.0 + 0.32); }
    float strata = vnoise(vec2(P.y * 0.28 + nz1 * 3.0, (P.x + P.z) * 0.004));
    rock = mix(rock, vec3(dot(rock, vec3(0.3, 0.5, 0.2))), 0.7) * vec3(1.06, 1.0, 0.92);
    rock *= mix(vec3(0.85, 0.83, 0.8), vec3(1.2, 1.12, 1.0), strata) * 1.3;
    rock *= 1.0 - 0.35 * smoothstep(0.82, 0.98, fract(P.y / 6.5 + nz1 * 0.8)) * gRock;
    float crack = 1.0 - abs(vnoise(vec2((P.x + P.z) * 0.06, P.y * 0.012) + nz2) * 2.0 - 1.0);
    rock *= 1.0 - 0.6 * smoothstep(0.86, 0.99, crack);
    float crack2 = 1.0 - abs(vnoise(vec2((P.x - P.z) * 0.16, P.y * 0.03) + nz1 * 2.0) * 2.0 - 1.0);
    rock *= 1.0 - 0.4 * smoothstep(0.9, 0.99, crack2);
    rock *= mix(0.8, 1.15, vnoise(vec2((P.x - P.z) * 0.02, P.y * 0.03)));
    rock *= vec3(1.0, 0.95, 0.88);
    rock *= mix(vec3(0.92, 0.9, 0.86), vec3(1.05, 0.98, 0.9), nz2) * (0.8 + 0.4 * nz1);
    // dark water streaks below ledges + lichen
    rock *= 1.0 - 0.18 * smoothstep(0.6, 0.85, vnoise(vec2(P.x * 0.09 + P.z * 0.09, P.y * 0.012)));
    rock = mix(rock, rock * vec3(1.15, 1.12, 1.0), smoothstep(0.75, 0.9, vnoise(P.xz * 0.6 + P.y * 0.4)) * 0.5);
    vec3 moss = texture2D(tMoss, P.xz / 6.0).rgb * vec3(0.75, 0.82, 0.55);
    float mossK = smoothstep(0.55, 0.8, nW.y + nz2 * 0.25) * (1.0 - smoothstep(0.85, 0.97, nW.y)) + smoothstep(0.78, 0.9, vnoise(P.xz * 0.15 + P.y * 0.05)) * 0.25;
    rock = mix(rock, moss, mossK * 0.75);
    vec3 grass = texture2D(tGrass, P.xz / 5.0).rgb; grass = mix(grass, vec3(dot(grass, vec3(0.33))), 0.35) * vec3(1.15, 1.0, 0.6);
    vec3 ground = texture2D(tGround, P.xz / 4.0).rgb;
    vec3 leaves = texture2D(tLeaves, P.xz / 3.5).rgb;
    float lk = smoothstep(0.45, 0.65, nz1 + nz3 * 0.15);
    vec3 flr = mix(grass, ground * 0.9, smoothstep(0.4, 0.7, nz2));
    flr = mix(flr, leaves, lk * 0.85);
    flr = mix(flr, grass * vec3(1.05, 0.95, 0.6), smoothstep(150.0, 260.0, P.y) * 0.5);
    vec3 c = mix(flr, rock, gRock);
    gWet = 1.0 - smoothstep(0.85, 1.4, P.y);
    c = mix(c, c * vec3(0.45, 0.42, 0.38), gWet);
    gSnow = smoothstep(560.0, 700.0, P.y + nz1 * 140.0) * smoothstep(0.35, 0.6, nW.y + nz2 * 0.2);
    c = mix(c, vec3(0.92, 0.94, 0.98), gSnow);
    diffuseColor.rgb *= c;
  `,
  normal: `
    vec3 nW2 = normalize(vWNrm); vec3 w2 = triW(nW2, 6.0);
    vec3 nr = normalize(triNrm(tRockN, vWPos, nW2, w2, 1.0 / 9.0, 2.2) + triNrm(tRockN, vWPos, nW2, w2, 1.0 / 37.0, 1.6) - nW2);
    vec3 ng = triNrm(tGroundN, vWPos, nW2, w2, 1.0 / 4.0, 0.7);
    vec3 nb = normalize(mix(ng, nr, gRock)); nb = normalize(mix(nb, nW2, gSnow * 0.8));
    normal = normalize((viewMatrix * vec4(nb, 0.0)).xyz);
  `,
  rough: 'roughnessFactor = mix(mix(0.95, 0.82, gRock), 0.35, gWet); roughnessFactor = mix(roughnessFactor, 0.6, gSnow);',
});
const terrain = new THREE.Mesh(terrGeo, terrMat); terrain.receiveShadow = true; terrain.castShadow = Q.has('tcs'); // cliff shadows come from the horizon map (soft, cheap); the shadow map is kept for buildings + trees
scene.add(terrain);
const outer = new THREE.Mesh(outerGeo, terrMat); outer.receiveShadow = true; scene.add(outer);

// ---------------------------------------------------------------- water: river Bruinen + pools with planar reflections
function makeReflector(planeY) {
  const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: QT.refl >= 1 ? Math.min(4, renderer.capabilities.maxSamples) : 0 });
  return { y: planeY, rt, cam: new THREE.PerspectiveCamera(), mat: new THREE.Matrix4(), use: { value: QT.refl > 0 ? 1 : 0 } };
}
const riverRefl = makeReflector(WATER_Y);
const reflectors = [riverRefl];
function waterMaterial(R, opts = {}) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(opts.col || 0x0b1612), roughness: 0.08, metalness: 0, envMapIntensity: 0.6, transparent: false });
  return M(m, {
    key: 'water' + (opts.pool ? 'P' : 'R'),
    uniforms: { uRefl: { value: R.rt.texture }, uReflMat: { value: R.mat }, uUseRefl: R.use, uFlow: { value: opts.flow ?? 1 } },
    fsHead: 'uniform sampler2D uRefl; uniform mat4 uReflMat; uniform float uUseRefl, uFlow; vec3 gWN; float gFoam;\n',
    map: `
      vec2 P = vWPos.xz; float t = uTime;
      vec2 fl = vec2(0.0, t * 1.6 * uFlow);
      float h1 = fbm(P * 0.35 - fl * 0.35), h2 = fbm(P * vec2(1.4, 0.7) - fl * 1.1 + 5.0), h3 = vnoise(P * 3.1 - fl * 2.0);
      vec2 g = vec2(dFdx(h1 + h2 * 0.5), dFdy(h1 + h2 * 0.5));
      float e = 0.3;
      float hx = fbm((P + vec2(e, 0.0)) * 0.35 - fl * 0.35) + 0.5 * fbm((P + vec2(e, 0.0)) * vec2(1.4, 0.7) - fl * 1.1 + 5.0);
      float hz = fbm((P + vec2(0.0, e)) * 0.35 - fl * 0.35) + 0.5 * fbm((P + vec2(0.0, e)) * vec2(1.4, 0.7) - fl * 1.1 + 5.0);
      float h0 = h1 + 0.5 * h2;
      float amp = mix(0.06, 0.32, uFlow);
      gWN = normalize(vec3(-(hx - h0) / e * amp, 1.0, -(hz - h0) / e * amp));
      // foam streaks over the boulders (rapids) and at the banks
      float streak = fbm(vec2(P.x * 0.9, P.y * 0.12 - t * 1.4 * uFlow) + 3.0);
      gFoam = uFlow * smoothstep(0.62, 0.8, streak + h3 * 0.12);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.78, 0.76), gFoam);
    `,
    normal: 'normal = normalize((viewMatrix * vec4(gWN, 0.0)).xyz);',
    rough: 'roughnessFactor = mix(0.06, 0.7, gFoam);',
    fsTailHook: true,
    post: `
      {
        vec4 pr = uReflMat * vec4(vWPos + vec3(gWN.x, 0.0, gWN.z) * 2.2, 1.0);
        vec3 V = normalize(cameraPosition - vWPos);
        float fres = 0.02 + 0.98 * pow(1.0 - max(dot(V, gWN), 0.0), 5.0);
        vec3 refl = texture2D(uRefl, pr.xy / pr.w).rgb;
        reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, refl * fres * (1.0 - gFoam), uUseRefl);
      }
    `,
  });
}
const riverMat = waterMaterial(riverRefl, { flow: 1 });
{
  const zs = []; for (let z = -425; z <= TB.Z1 + 200; z += 4) zs.push(z);
  const pos = [], idx = [];
  zs.forEach((z, i) => { const xr = riverX(z), w = z < -360 ? 42 : 24; pos.push(xr - w, WATER_Y, z, xr + w, WATER_Y, z); if (i) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); } });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const river = new THREE.Mesh(g, riverMat); river.receiveShadow = true; river.userData.water = riverRefl; scene.add(river); riverRefl.mesh = river;
}

// ---------------------------------------------------------------- waterfall curtains
const fallU = { uTime: U.uTime, uSunDirW: { value: sunDir }, uSunCol: U.uSunCol, uSunI: { value: 5.0 * 0.32 }, uAmb: { value: new THREE.Vector3(0.11, 0.13, 0.16) }, uTerrSh: U.uTerrSh, uTB: U.uTB };
const fallMat = new THREE.ShaderMaterial({
  uniforms: fallU, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  vertexShader: `attribute float aS; attribute float aU; attribute float aW; varying float vS, vU, vW; varying vec3 vP;
    void main(){ vS = aS; vU = aU; vW = aW; vec4 wp = modelMatrix * vec4(position, 1.0); vP = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
  fragmentShader: GLSL_NOISE + TERR_SUN_GLSL + `
    uniform float uTime, uSunI; uniform vec3 uSunDirW, uSunCol, uAmb; varying float vS, vU, vW; varying vec3 vP;
    void main(){
      float flow = vS - uTime * 9.0;
      float n = fbm(vec2(vU * vW * 0.9, flow * 0.09));
      float n2 = vnoise(vec2(vU * vW * 2.7 + 3.0, flow * 0.35));
      float edge = smoothstep(0.0, 0.22 + 0.1 * n, vU) * smoothstep(1.0, 0.78 - 0.1 * n, vU);
      float foam = smoothstep(0.55, 0.85, n2 + n * 0.3);
      float thr = vnoise(vec2(vU * vW * 2.6 + 7.0, flow * 0.05));
      float a = edge * (0.08 + 0.8 * smoothstep(0.35, 0.8, n * 0.6 + n2 * 0.3 + thr * 0.35));
      a = clamp(a * 1.15 + foam * 0.2, 0.0, 0.95) * smoothstep(0.0, 2.0, vS);
      float lit = terrSun(vP);
      vec3 V = normalize(cameraPosition - vP);
      float fw = pow(max(dot(-V, uSunDirW), 0.0), 6.0);
      vec3 c = mix(vec3(0.62, 0.7, 0.74), vec3(0.95, 0.96, 0.95), foam) * (uAmb * 3.0 + uSunCol * uSunI * lit * (0.55 + 1.5 * fw)) * (0.75 + 0.35 * n2);
      gl_FragColor = vec4(c, a);
    }`,
});
const mistSpots = [];
for (const f of falls) {
  const n = f.F.strands, pts = f.pts;
  const side = new THREE.Vector3(-f.dz, 0, f.dx);
  for (let s = 0; s < n; s++) {
    const off = (s - (n - 1) / 2) * f.F.w * 0.16 + rr(-0.8, 0.8);
    const w0 = f.F.w * (n > 1 ? 0.42 : 1) * rr(0.75, 1.2);
    const pos = [], aS = [], aU = [], aW = [], idx = [];
    const nn = new THREE.Vector3();
    pts.forEach((p, i) => {
      const k = i / (pts.length - 1), w = w0 * (1 + k * 1.1);
      const gap = p.y - hAt(p.x, p.z);
      let ox = 0, oy = 0, oz = 0;
      if (gap < 3) { nAt(p.x, p.z, 1.6, nn); const push = 0.9 + s * 0.25; ox = nn.x * push; oy = nn.y * push; oz = nn.z * push; }
      const cx = p.x + side.x * off + ox, cy = p.y + oy, cz = p.z + side.z * off + oz;
      pos.push(cx - side.x * w / 2, cy, cz - side.z * w / 2, cx + side.x * w / 2, cy, cz + side.z * w / 2);
      aS.push(p.s, p.s); aU.push(0, 1); aW.push(w, w);
      if (i) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aS', new THREE.Float32BufferAttribute(aS, 1)); g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 1)); g.setAttribute('aW', new THREE.Float32BufferAttribute(aW, 1));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, fallMat); m.renderOrder = 5; m.frustumCulled = false; scene.add(m);
  }
  mistSpots.push({ x: f.end.x, y: Math.max(f.end.y, WATER_Y) + 0.5, z: f.end.z, r: f.F.w * 0.7, n: Math.round(clamp(f.height * 1.0, 20, 220) * QT.mist), big: f.F.w > 20 });
  // mid-height spray where the water hits ledges
  for (let i = 4; i < pts.length - 2; i += 12) if (pts[i].c && !pts[i - 3].c) mistSpots.push({ x: pts[i].x, y: pts[i].y, z: pts[i].z, r: f.F.w * 0.4, n: Math.round(10 * QT.mist), small: true });
}
// spray + mist: one instanced billboard batch, fully animated in the vertex shader (deterministic in time)
let mistMesh = null;
{
  const base = new THREE.PlaneGeometry(1, 1);
  const N = mistSpots.reduce((a, s) => a + s.n, 0);
  const g = new THREE.InstancedBufferGeometry(); g.index = base.index; g.setAttribute('position', base.getAttribute('position')); g.setAttribute('uv', base.getAttribute('uv'));
  const aO = new Float32Array(N * 3), aP = new Float32Array(N * 4); let k = 0;
  for (const s of mistSpots) for (let i = 0; i < s.n; i++) {
    aO[k * 3] = s.x + rr(-1, 1) * s.r; aO[k * 3 + 1] = s.y; aO[k * 3 + 2] = s.z + rr(-1, 1) * s.r;
    aP[k * 4] = rng(); aP[k * 4 + 1] = (s.big ? rr(12, 26) : s.small ? rr(3, 7) : rr(6, 14)); aP[k * 4 + 2] = rr(0.6, 1.4); aP[k * 4 + 3] = (s.big ? 1 : 0.5) * rr(0.6, 1.2); k++;
  }
  g.setAttribute('aO', new THREE.InstancedBufferAttribute(aO, 3)); g.setAttribute('aP', new THREE.InstancedBufferAttribute(aP, 4)); g.instanceCount = N;
  const mm = new THREE.ShaderMaterial({
    uniforms: fallU, transparent: true, depthWrite: false,
    vertexShader: `attribute vec3 aO; attribute vec4 aP; uniform float uTime; varying vec2 vUv; varying float vA; varying vec3 vP;
      void main(){
        float life = fract(aP.x + uTime * 0.06 * aP.z);
        vec3 p = aO + vec3(sin(aP.x * 40.0) * life * aP.y * 0.9, life * aP.y * 1.2 * aP.w, cos(aP.x * 23.0) * life * aP.y * 0.9);
        p.xz += vec2(0.3, 0.9) * life * 6.0;
        float size = aP.y * (0.6 + life * 1.4);
        vA = sin(3.14159 * life) * 0.3;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        float rot = aP.x * 6.28 + uTime * 0.1;
        vec2 c = position.xy; c = vec2(c.x * cos(rot) - c.y * sin(rot), c.x * sin(rot) + c.y * cos(rot));
        mv.xy += c * size; vUv = uv; vP = p;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: GLSL_NOISE + TERR_SUN_GLSL + `
      uniform float uSunI; uniform vec3 uSunDirW, uSunCol, uAmb; varying vec2 vUv; varying float vA; varying vec3 vP;
      void main(){
        vec2 q = vUv - 0.5; float r = length(q) * 2.0;
        float n = fbm(vUv * 3.0 + vA * 9.0);
        float a = smoothstep(1.0, 0.1, r) * (0.55 + 0.6 * n) * vA;
        vec3 V = normalize(cameraPosition - vP); float fw = pow(max(dot(-V, uSunDirW), 0.0), 4.0);
        vec3 c = vec3(0.9, 0.92, 0.94) * (uAmb * 3.2 + uSunCol * uSunI * terrSun(vP) * (0.4 + 2.2 * fw));
        gl_FragColor = vec4(c, a);
      }`,
  });
  mistMesh = new THREE.Mesh(g, mm); mistMesh.frustumCulled = false; mistMesh.renderOrder = 6; scene.add(mistMesh);
}

// ---------------------------------------------------------------- procedural ornament textures (canvas) — all original
function normalFromAlpha(src, strength = 3, blur = 2, invert = false) {
  const w = src.width, h = src.height, sg = src.getContext('2d'), id = sg.getImageData(0, 0, w, h).data;
  let hgt = new Float32Array(w * h); for (let i = 0; i < w * h; i++) hgt[i] = id[i * 4 + 3] / 255 * (id[i * 4] / 255 * 0.5 + 0.5);
  const tmp = new Float32Array(w * h);
  for (let p = 0; p < blur; p++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -2; k <= 2; k++) s += hgt[y * w + ((x + k + w) % w)]; tmp[y * w + x] = s / 5; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let k = -2; k <= 2; k++) s += tmp[((y + k + h) % h) * w + x]; hgt[y * w + x] = s / 5; }
  }
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); const out = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (hgt[y * w + ((x + 1) % w)] - hgt[y * w + ((x - 1 + w) % w)]) * strength, dy = (hgt[((y + 1) % h) * w + x] - hgt[((y - 1 + h) % h) * w + x]) * strength;
    const s = invert ? -1 : 1; const nx = -dx * s, ny = dy * s, nz = 1, l = Math.hypot(nx, ny, nz); const i = (y * w + x) * 4;
    out.data[i] = (nx / l * 0.5 + 0.5) * 255; out.data[i + 1] = (ny / l * 0.5 + 0.5) * 255; out.data[i + 2] = (nz / l * 0.5 + 0.5) * 255; out.data[i + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  return { canvas: c, hgt };
}
function texFromCanvas(c, { srgb = true, repeat = true } = {}) { const t = new THREE.CanvasTexture(c); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = Math.min(8, MAXANI); return t; }
function vinePainter(g, R) {
  function leaf(x, y, a, s) { g.save(); g.translate(x, y); g.rotate(a); g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(s * 0.25, -s * 0.42, s * 0.75, -s * 0.3, s, 0); g.bezierCurveTo(s * 0.75, s * 0.3, s * 0.25, s * 0.42, 0, 0); g.fill(); g.restore(); }
  function curl(x, y, ang, len, width, depth, bounds) {
    let a = ang, cx = x, cy = y; const k = (R() < 0.5 ? -1 : 1) * (0.015 + R() * 0.03); const steps = 48, pts = [];
    g.beginPath(); g.moveTo(cx, cy);
    for (let i = 0; i < steps; i++) { a += k * (1 + i * 0.09); cx += Math.cos(a) * len / steps; cy += Math.sin(a) * len / steps; g.lineTo(cx, cy); pts.push([cx, cy, a]); }
    g.lineWidth = width; g.stroke();
    for (let i = 7; i < steps; i += 6 + Math.floor(R() * 4)) { const [px, py, pa] = pts[i]; leaf(px, py, pa + (R() < 0.5 ? 1 : -1) * (0.7 + R() * 0.6), width * (3.2 + R() * 2.4) * (1 - i / steps * 0.5)); }
    if (depth > 0) for (let j = 0; j < 2; j++) { const [px, py, pa] = pts[8 + Math.floor(R() * 30)]; curl(px, py, pa + (R() < 0.5 ? 1 : -1) * (0.7 + R() * 0.5), len * (0.45 + R() * 0.2), width * 0.7, depth - 1); }
  }
  return { leaf, curl };
}
const ornR = mulberry32(77);
// 1. arch-head tracery (pointed arch, ow : (rise + ext) = 1 : 1.25) — vines climbing a central mullion, rose in the apex
function archTraceryCanvas() {
  const W = 512, H = 640, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  const hw = W / 2, hs = H * 0.28, rise = H - hs - 4;
  const arch = () => { g.beginPath(); g.moveTo(0, H); g.lineTo(0, H - hs); g.bezierCurveTo(0, H - hs - rise * 0.55, hw * 0.75, H - hs - rise * 0.9, hw, 4); g.bezierCurveTo(hw * 1.25, H - hs - rise * 0.9, W, H - hs - rise * 0.55, W, H - hs); g.lineTo(W, H); g.closePath(); };
  g.save(); arch(); g.clip();
  g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
  arch(); g.lineWidth = 30; g.stroke();
  g.lineWidth = 16; g.beginPath(); g.moveTo(hw, H); g.lineTo(hw, H * 0.42); g.stroke();
  g.beginPath(); g.arc(hw, H * 0.3, 62, 0, Math.PI * 2); g.lineWidth = 13; g.stroke();
  for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; g.beginPath(); g.ellipse(hw + Math.cos(a) * 30, H * 0.3 + Math.sin(a) * 30, 24, 10, a, 0, Math.PI * 2); g.fill(); }
  const vp = vinePainter(g, ornR);
  vp.curl(18, H - 10, -1.25, 380, 9, 2); vp.curl(W - 18, H - 10, -1.9, 380, 9, 2);
  vp.curl(hw, H * 0.62, -2.4, 200, 7, 1); vp.curl(hw, H * 0.62, -0.7, 200, 7, 1);
  g.restore();
  return c;
}
// 2. balustrade panel: flowing whiplash vines between top and bottom rails (tiles horizontally, 1 m x 0.7 m)
function railCanvas() {
  const W = 512, H = 360, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = 'round';
  g.fillRect(0, 0, W, 16); g.fillRect(0, H - 16, W, 16);
  const vp = vinePainter(g, ornR);
  g.lineWidth = 11;
  g.beginPath(); for (let x = -10; x <= W + 10; x += 4) { const y = H / 2 + Math.sin(x / W * Math.PI * 2) * H * 0.3; x < 0 ? g.moveTo(x, y) : g.lineTo(x, y); } g.stroke();
  for (let k = 0; k < 2; k++) { const x0 = k * W / 2 + W / 4; const up = k === 0;
    g.beginPath(); g.arc(x0, H / 2 + (up ? -1 : 1) * H * 0.08, H * 0.18, 0, Math.PI * 2); g.lineWidth = 8; g.stroke();
    vp.curl(x0, H / 2 + (up ? -1 : 1) * H * 0.3, up ? 0.6 : -2.5, 160, 6, 1); vp.curl(x0, H / 2 + (up ? -1 : 1) * H * 0.3, up ? 2.5 : -0.6, 160, 6, 1); }
  return c;
}
// 3. carved frieze relief (heightfield, tiles horizontally): leaf scroll
function friezeCanvas() {
  const W = 1024, H = 128, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round';
  g.globalAlpha = 1; g.fillRect(0, 0, W, 10); g.fillRect(0, H - 10, W, 10);
  const vp = vinePainter(g, mulberry32(5));
  g.lineWidth = 7; g.beginPath(); for (let x = 0; x <= W; x += 4) { const y = H / 2 + Math.sin(x / W * Math.PI * 8) * 26; x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke();
  for (let i = 0; i < 8; i++) { const x = (i + 0.25) * W / 8, up = i % 2 === 0; g.beginPath(); g.arc(x, H / 2 + (up ? -18 : 18), 20, 0, Math.PI * 2); g.lineWidth = 6; g.stroke();
    vp.leaf(x + 6, H / 2 + (up ? 18 : -18), up ? -0.4 : 0.4, 34); vp.leaf(x - 6, H / 2 + (up ? 18 : -18), up ? Math.PI + 0.4 : Math.PI - 0.4, 34); }
  return c;
}
// 4. mosaic / inlaid floor medallion (radial, tesserae)
function mosaicCanvas() {
  const S = 1024, c = document.createElement('canvas'); c.width = S; c.height = S; const g = c.getContext('2d'); const R = mulberry32(9);
  g.fillStyle = '#5e5345'; g.fillRect(0, 0, S, S);
  const cols = ['#e9dcc0', '#d8c49a', '#b98a52', '#8f5a34', '#6f7b62', '#9aa58a', '#c9b48a', '#f2e8d2'];
  const ringCol = r => { if (r < 0.08) return [6, 7]; if (r < 0.16) return [2, 3]; if (r < 0.3) return [0, 6]; if (r < 0.34) return [3, 2]; if (r < 0.62) return [1, 0]; if (r < 0.67) return [4, 5]; if (r < 0.9) return [7, 0]; return [3, 2]; };
  for (let ring = 4; ring < S / 2 * 1.42; ring += 9) {
    const n = Math.max(6, Math.floor(2 * Math.PI * ring / 9));
    for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2 + R() * 0.02, r = ring / (S / 2);
      const pet = Math.cos(a * 12) * 0.5 + 0.5; const [ca, cb] = ringCol(r + (r > 0.34 && r < 0.62 ? pet * 0.08 - 0.04 : 0));
      let col = cols[(r > 0.34 && r < 0.62 && pet > 0.72) ? 4 : (R() < 0.8 ? ca : cb)];
      const x = S / 2 + Math.cos(a) * ring, y = S / 2 + Math.sin(a) * ring; if (x < -8 || y < -8 || x > S + 8 || y > S + 8) continue;
      g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = col; g.globalAlpha = 0.85 + R() * 0.15; g.fillRect(-3.6, -3.6, 7.2 + R(), 7.2 + R()); g.restore(); }
  }
  // leaf star in the centre
  g.globalAlpha = 1; g.fillStyle = '#8f5a34';
  for (let i = 0; i < 8; i++) { g.save(); g.translate(S / 2, S / 2); g.rotate(i / 8 * Math.PI * 2); g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(30, -40, 90, -30, 150, 0); g.bezierCurveTo(90, 30, 30, 40, 0, 0); g.globalAlpha = 0.55; g.fill(); g.restore(); }
  return c;
}
// 5. wood grain (pale elven timber)
function woodCanvas() {
  const W = 256, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); const R = mulberry32(11);
  g.fillStyle = '#c9b08a'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 160; i++) { const x = R() * W; g.strokeStyle = 'rgba(' + (90 + R() * 40 | 0) + ',' + (60 + R() * 30 | 0) + ',30,' + (0.08 + R() * 0.18) + ')'; g.lineWidth = 0.5 + R() * 2.5; g.beginPath(); g.moveTo(x, 0);
    for (let y = 0; y <= H; y += 16) g.lineTo(x + Math.sin(y * 0.01 + i) * 4 + Math.sin(y * 0.002 + i * 2) * 10, y); g.stroke(); }
  return c;
}
// 6. banner cloth (original motif: a leaf-and-star knot; no film/brand marks)
function bannerCanvas(base, gold) {
  const W = 256, H = 768, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.fillStyle = base; g.beginPath(); g.moveTo(0, 0); g.lineTo(W, 0); g.lineTo(W, H - 90); g.lineTo(W / 2, H); g.lineTo(0, H - 90); g.closePath(); g.fill();
  g.strokeStyle = gold; g.fillStyle = gold; g.lineWidth = 6; g.beginPath(); g.moveTo(14, 14); g.lineTo(W - 14, 14); g.lineTo(W - 14, H - 98); g.lineTo(W / 2, H - 16); g.lineTo(14, H - 98); g.closePath(); g.stroke();
  const vp = vinePainter(g, mulberry32(base.length * 31));
  g.lineWidth = 5; g.beginPath(); g.moveTo(W / 2, H - 120); g.lineTo(W / 2, 260); g.stroke();
  vp.curl(W / 2, 520, -2.2, 180, 4, 1); vp.curl(W / 2, 520, -0.9, 180, 4, 1); vp.curl(W / 2, 380, -2.5, 130, 4, 0); vp.curl(W / 2, 380, -0.6, 130, 4, 0);
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; g.beginPath(); g.moveTo(W / 2, 170); g.lineTo(W / 2 + Math.cos(a) * 46, 170 + Math.sin(a) * 46); g.lineTo(W / 2 + Math.cos(a + 0.2) * 14, 170 + Math.sin(a + 0.2) * 14); g.fill(); }
  g.beginPath(); g.arc(W / 2, 170, 64, 0, Math.PI * 2); g.lineWidth = 4; g.stroke();
  return c;
}
// 7. foliage cards
function leafClusterCanvas(lo, kind) {
  const S = 512, c = document.createElement('canvas'); c.width = S; c.height = S; const g = c.getContext('2d'); const R = mulberry32(kind === 'ivy' ? 21 : 13);
  const n = kind === 'ivy' ? 70 : 230;
  for (let i = 0; i < n; i++) {
    const a = R() * Math.PI * 2, r = Math.sqrt(R()) * S * 0.44, x = S / 2 + Math.cos(a) * r, y = S / 2 + Math.sin(a) * r;
    const s = (kind === 'ivy' ? 40 : 18 + R() * 16) * (lo ? 1.35 : 1);
    const l = 150 + R() * 105 | 0; g.fillStyle = 'rgb(' + l + ',' + (l * (0.85 + R() * 0.15) | 0) + ',' + (l * 0.8 | 0) + ')';
    g.save(); g.translate(x, y); g.rotate(R() * Math.PI * 2); g.beginPath();
    if (kind === 'ivy') { g.moveTo(0, s * 0.5); for (let k = 0; k <= 5; k++) { const aa = Math.PI * (k / 5) + Math.PI; const rr2 = k % 2 ? s * 0.32 : s * 0.55; g.lineTo(Math.cos(aa) * rr2, Math.sin(aa) * rr2); } g.closePath(); }
    else { g.moveTo(0, 0); g.bezierCurveTo(s * 0.3, -s * 0.38, s * 0.8, -s * 0.22, s, 0); g.bezierCurveTo(s * 0.8, s * 0.22, s * 0.3, s * 0.38, 0, 0); }
    g.fill();
    g.strokeStyle = 'rgba(60,40,20,0.35)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, 0); g.lineTo(kind === 'ivy' ? 0 : s, kind === 'ivy' ? -s * 0.4 : 0); g.stroke();
    g.restore();
  }
  if (kind !== 'ivy') { g.strokeStyle = 'rgba(70,50,35,1)'; g.lineWidth = 3; for (let i = 0; i < 9; i++) { g.beginPath(); g.moveTo(S / 2, S / 2); const a = R() * 6.28; g.quadraticCurveTo(S / 2 + Math.cos(a) * 80, S / 2 + Math.sin(a) * 60, S / 2 + Math.cos(a + 0.3) * 190, S / 2 + Math.sin(a + 0.3) * 190); g.stroke(); } }
  return c;
}
function needleCanvas(lo) {
  const W = 256, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); const R = mulberry32(17);
  for (let b = 0; b < 9; b++) { const x0 = (b + 0.5) * W / 9; const len = H * (0.75 + R() * 0.2);
    for (let i = 0; i < (lo ? 50 : 90); i++) { const t = R(), y = t * len, sp = (1 - t * 0.3) * W / 9 * (lo ? 0.75 : 0.6);
      const l = 60 + R() * 70 | 0; g.strokeStyle = 'rgb(' + (l * 0.55 | 0) + ',' + l + ',' + (l * 0.55 | 0) + ')'; g.lineWidth = lo ? 3.2 : 2;
      const s = R() < 0.5 ? -1 : 1; g.beginPath(); g.moveTo(x0, y); g.lineTo(x0 + s * sp * (0.4 + R() * 0.6), y + 12 + R() * 14); g.stroke(); }
    g.strokeStyle = '#3a2c1c'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x0, 0); g.lineTo(x0, len); g.stroke(); }
  return c;
}
function fernCanvas() {
  const S = 512, c = document.createElement('canvas'); c.width = S; c.height = S; const g = c.getContext('2d'); const R = mulberry32(23);
  for (let f = 0; f < 7; f++) { const a = -Math.PI / 2 + (f - 3) * 0.33 + (R() - 0.5) * 0.2; const len = S * (0.38 + R() * 0.1);
    let x = S / 2, y = S - 6, ang = a; const st = 30;
    for (let i = 0; i < st; i++) { ang += 0.012 * (f - 3); const nx = x + Math.cos(ang) * len / st, ny = y + Math.sin(ang) * len / st;
      g.strokeStyle = '#4f6a2c'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x, y); g.lineTo(nx, ny); g.stroke();
      const pl = (1 - i / st) * 26 + 4; const l = 120 + R() * 90 | 0; g.strokeStyle = 'rgb(' + (l * 0.62 | 0) + ',' + l + ',' + (l * 0.35 | 0) + ')'; g.lineWidth = 4;
      for (const s of [-1, 1]) { g.beginPath(); g.moveTo(nx, ny); g.lineTo(nx + Math.cos(ang + s * 1.2) * pl, ny + Math.sin(ang + s * 1.2) * pl); g.stroke(); }
      x = nx; y = ny; } }
  return c;
}
function singleLeafCanvas() {
  const S = 128, c = document.createElement('canvas'); c.width = S; c.height = S; const g = c.getContext('2d');
  g.fillStyle = '#ddd'; g.translate(S / 2, S / 2); g.beginPath();
  for (let k = 0; k <= 10; k++) { const a = k / 10 * Math.PI * 2 - Math.PI / 2; const r = (k % 2 ? 0.55 : 1) * S * 0.45; g.lineTo(Math.cos(a) * r * 0.9, Math.sin(a) * r); } g.closePath(); g.fill();
  g.strokeStyle = 'rgba(80,50,20,0.6)'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, S * 0.45); g.lineTo(0, -S * 0.4); g.stroke();
  return c;
}
status('CARVING LEAVES INTO STONE…');
const TRAC_A = archTraceryCanvas(), TRAC_R = railCanvas(), FRIEZE = friezeCanvas();
const T_tracA = texFromCanvas(TRAC_A, { repeat: false }), T_tracAN = texFromCanvas(normalFromAlpha(TRAC_A, 6, 2).canvas, { srgb: false, repeat: false });
const T_tracR = texFromCanvas(TRAC_R), T_tracRN = texFromCanvas(normalFromAlpha(TRAC_R, 6, 2).canvas, { srgb: false });
const T_friezeN = texFromCanvas(normalFromAlpha(FRIEZE, 9, 2).canvas, { srgb: false });
const MOS = mosaicCanvas(); const T_mosaic = texFromCanvas(MOS, { repeat: false });
const T_wood = texFromCanvas(woodCanvas());
const T_leafHi = texFromCanvas(leafClusterCanvas(false, 'tree'), { repeat: false }), T_leafLo = texFromCanvas(leafClusterCanvas(true, 'tree'), { repeat: false });
const T_ivy = texFromCanvas(leafClusterCanvas(false, 'ivy'), { repeat: false });
const T_needHi = texFromCanvas(needleCanvas(false)), T_needLo = texFromCanvas(needleCanvas(true));
const T_fern = texFromCanvas(fernCanvas(), { repeat: false }), T_leaf1 = texFromCanvas(singleLeafCanvas(), { repeat: false });
const T_banners = [bannerCanvas('#6b1f1a', '#d9b45a'), bannerCanvas('#1f3d33', '#d8c27a'), bannerCanvas('#2b2f55', '#d9c07a')].map(c => texFromCanvas(c, { repeat: false }));

// ---------------------------------------------------------------- architectural materials (weathered)
// Stone: CC0 travertine (triplanar) + procedural ashlar coursing, per-block tint, moss in joints, lichen, water stains under ledges,
// grime at the foot of walls; horizontal faces become paving with leaf litter in the joints.
const STONE_VS = 'attribute vec2 aK; varying vec2 vK;\n';
function stoneMat(o = {}) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(o.tint ?? 0xf6e4c8), roughness: 0.78, metalness: 0, normalMap: o.uvNormal || null, normalScale: new THREE.Vector2(1.4, 1.4) });
  return M(m, {
    key: 'stone' + (o.k || ''),
    vsHead: STONE_VS, vsTail: 'vK = aK;',
    uniforms: { tSt: { value: TX.stone }, tStN: { value: TX.stoneN }, tPv: { value: TX.pave }, tPvN: { value: TX.paveN }, tMs: { value: TX.moss }, tLv: { value: TX.leaves } },
    fsHead: 'uniform sampler2D tSt, tStN, tPv, tPvN, tMs, tLv; varying vec2 vK; float gJ, gFl, gWetS; vec3 gNS;\n',
    map: `
      vec3 nW = normalize(vWNrm); vec3 P = vWPos; vec3 w = triW(nW, 4.0);
      vec3 base = triTex(tSt, P, w, 1.0 / 2.6).rgb;
      base = mix(base, vec3(dot(base, vec3(0.33))), 0.35) * 1.05;
      // ashlar coursing on vertical faces
      float hor = abs(nW.x) > abs(nW.z) ? P.z : P.x;
      float course = 0.62; float row = floor(P.y / course);
      float u = hor / 1.15 + mod(row, 2.0) * 0.5; float bid = floor(u);
      vec2 f = vec2(fract(u), fract(P.y / course));
      float jw = 0.035;
      float joint = vK.y * (1.0 - smoothstep(0.0, jw * 1.6, min(min(f.x, 1.0 - f.x) * 1.15 / course, min(f.y, 1.0 - f.y))) ) * (1.0 - step(0.8, abs(nW.y)));
      gJ = joint;
      float bt = hash12(vec2(bid, row) + 3.7);
      base *= mix(0.86, 1.08, bt) * mix(vec3(1.0), vec3(1.04, 0.98, 0.9), hash12(vec2(row, bid) * 1.3));
      // floors: paving / inlay
      gFl = smoothstep(0.75, 0.9, nW.y) * vK.y;
      vec2 fq = P.xz / vec2(1.45, 0.95); float frow = floor(fq.y); fq.x += mod(frow, 2.0) * 0.5 + hash12(vec2(frow, 3.0)) * 0.3;
      vec2 fid = floor(fq), ff = fract(fq); float fh = hash12(fid + 11.0);
      float fj = 1.0 - smoothstep(0.0, 0.035, min(min(ff.x, 1.0 - ff.x) * 1.45, min(ff.y, 1.0 - ff.y) * 0.95));
      vec3 pv = texture2D(tSt, P.xz / 2.4 + fid * 0.37).rgb; pv = mix(pv, vec3(dot(pv, vec3(0.33))), 0.3) * mix(0.82, 1.08, fh) * mix(vec3(1.0), vec3(1.05, 0.97, 0.88), hash12(fid + 5.0));
      pv *= 0.9 + 0.1 * texture2D(tPv, P.xz / 6.0).r;
      pv = mix(pv, texture2D(tMs, P.xz / 1.5).rgb * vec3(0.45, 0.55, 0.3), fj * 0.85);
      gJ = max(gJ, fj * gFl * 0.0 + fj * smoothstep(0.75, 0.9, nW.y));
      base = mix(base, pv, gFl);
      float n1 = fbm(P.xz * 0.35 + P.y * 0.2), n2 = fbm(vec2(hor * 1.7, P.y * 0.06) + 9.0), n3 = vnoise(P.xz * 2.3 + P.y);
      float h = P.y - vK.x;
      // water stains streaking down below ledges, darker near the foot
      float stain = smoothstep(0.45, 0.85, n2) * (1.0 - abs(nW.y)) * 0.38;
      float grime = (1.0 - smoothstep(0.0, 1.6, h)) * 0.4 + (1.0 - smoothstep(0.0, 0.35, h)) * 0.25;
      vec3 c = base * (1.0 - stain) * (1.0 - grime * 0.6);
      vec3 moss = texture2D(tMs, P.xz / 2.0 + P.y * 0.1).rgb * vec3(0.6, 0.72, 0.42);
      float mossK = joint * (0.55 + 0.45 * n1) + smoothstep(0.62, 0.85, n1) * (1.0 - smoothstep(0.0, 2.5, h)) * 0.8 + smoothstep(0.7, 0.9, n1 + nW.y * 0.2) * 0.25;
      c = mix(c, moss, clamp(mossK, 0.0, 0.9) * ` + (o.moss ?? 1).toFixed(2) + `);
      c = mix(c, c * vec3(0.58, 0.55, 0.5), joint * 0.6);
      // lichen spots (pale yellow-grey and orange)
      float lich = smoothstep(0.78, 0.86, vnoise(P.xz * 1.7 + P.y * 1.3 + 4.0)) * (0.4 + 0.6 * smoothstep(0.3, 0.9, nW.y + 0.6));
      c = mix(c, mix(vec3(0.75, 0.72, 0.55), vec3(0.78, 0.5, 0.22), step(0.5, n3)), lich * 0.55);
      // leaf litter in the paving joints and corners of floors
      vec3 lv = texture2D(tLv, P.xz / 2.2).rgb;
      float lk = gFl * (smoothstep(0.62, 0.8, n1) * 0.7 + fj * 0.4);
      c = mix(c, lv, lk * 0.75);
      gWetS = 0.0;
      diffuseColor.rgb *= c;
    `,
    normal: o.uvNormal ? `
      #include <normal_fragment_maps>
    ` : `
      vec3 nW2 = normalize(vWNrm); vec3 w2 = triW(nW2, 4.0);
      vec3 nb = triNrm(tStN, vWPos, nW2, w2, 1.0 / 2.6, 0.9);
      vec3 npv = normalize(vec3((texture2D(tStN, vWPos.xz / 2.4).x - 0.5) * 0.8, 1.0, -(texture2D(tStN, vWPos.xz / 2.4).y - 0.5) * 0.8));
      nb = normalize(mix(nb, npv, gFl));
      // recessed joints: tilt the normal across the joint
      nb = normalize(nb - nW2 * gJ * 0.5);
      normal = normalize((viewMatrix * vec4(nb, 0.0)).xyz);
    `,
    rough: 'roughnessFactor = mix(0.82, 0.95, gJ);',
  });
}
// Copper roofs: CC0 oxidised-copper texture, scale-tile courses, verdigris run-off streaks and darker bronze where sheltered.
function patinaMat() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.25 });
  return M(m, {
    key: 'patina', vsHead: STONE_VS, vsTail: 'vK = aK;',
    uniforms: { tPa: { value: TX.patina }, tPaN: { value: TX.patinaN } },
    fsHead: 'uniform sampler2D tPa, tPaN; varying vec2 vK; float gRow, gCu;\n',
    map: `
      vec3 nW = normalize(vWNrm); vec3 P = vWPos; vec3 w = triW(nW, 4.0);
      vec3 pa = triTex(tPa, P, w, 1.0 / 3.0).rgb;
      pa = mix(pa, vec3(0.32, 0.55, 0.47), 0.35);
      float ang = atan(P.z, P.x);
      float rowF = fract(P.y * 2.6 + 0.5 * step(0.5, fract((P.x + P.z) * 1.4)));
      gRow = smoothstep(0.7, 1.0, rowF);
      float n = fbm(vec2((P.x + P.z) * 0.9, P.y * 0.25));
      gCu = smoothstep(0.55, 0.8, n) * 0.7 + (1.0 - smoothstep(0.0, 1.0, nW.y + 0.3)) * 0.3;
      vec3 cu = vec3(0.42, 0.24, 0.13) * (0.8 + 0.4 * vnoise(P.xz * 3.0));
      vec3 c = mix(pa, cu, gCu * 0.55);
      c *= 1.0 - gRow * 0.35;
      c = mix(c, c * vec3(0.8, 1.05, 1.0), smoothstep(0.6, 0.9, fbm(vec2(P.x * 3.0 + P.z * 3.0, P.y * 0.5))) * 0.4);
      diffuseColor.rgb *= c;
    `,
    normal: `
      vec3 nW2 = normalize(vWNrm); vec3 w2 = triW(nW2, 4.0);
      vec3 nb = triNrm(tPaN, vWPos, nW2, w2, 1.0 / 3.0, 0.8);
      nb = normalize(nb + vec3(0.0, gRow * 0.6, 0.0));
      normal = normalize((viewMatrix * vec4(nb, 0.0)).xyz);
    `,
    rough: 'roughnessFactor = mix(0.6, 0.4, gCu);', metal: 'metalnessFactor = mix(0.15, 0.7, gCu);',
  });
}
const MAT = {
  stone: stoneMat({}),
  stoneDark: stoneMat({ k: 'd', tint: 0xcfc4b2, moss: 1.4 }),
  frieze: stoneMat({ k: 'f', uvNormal: T_friezeN }),
  patina: patinaMat(),
  wood: M(new THREE.MeshStandardMaterial({ map: T_wood, color: 0xe8d6b8, roughness: 0.62 }), { key: 'wood' }),
  dark: M(new THREE.MeshStandardMaterial({ color: 0x141009, roughness: 1, emissive: new THREE.Color(0.045, 0.022, 0.008) }), { key: 'dark' }),
  bronze: M(new THREE.MeshStandardMaterial({ color: 0x6a4a2a, roughness: 0.42, metalness: 0.85 }), { key: 'bronze' }),
  glow: new THREE.MeshBasicMaterial({ color: new THREE.Color(9.0, 5.6, 2.4) }),
  glass: M(new THREE.MeshStandardMaterial({ color: 0xffd9a0, roughness: 0.25, emissive: new THREE.Color(2.2, 1.2, 0.45), transparent: false }), { key: 'glass' }),
  tracA: M(new THREE.MeshStandardMaterial({ map: T_tracA, normalMap: T_tracAN, color: 0xeee2cc, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8 }), { key: 'tracA', post: '' }),
  tracR: M(new THREE.MeshStandardMaterial({ map: T_tracR, normalMap: T_tracRN, color: 0xe6dac4, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8 }), { key: 'tracR' }),
  mosaic: M(new THREE.MeshStandardMaterial({ map: T_mosaic, roughness: 0.45, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), { key: 'mosaic' }),
  leather0: M(new THREE.MeshStandardMaterial({ color: 0x5a2316, roughness: 0.6 }), { key: 'l0' }),
  leather1: M(new THREE.MeshStandardMaterial({ color: 0x23392c, roughness: 0.6 }), { key: 'l1' }),
  leather2: M(new THREE.MeshStandardMaterial({ color: 0x6b4a22, roughness: 0.6 }), { key: 'l2' }),
  paper: M(new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.9 }), { key: 'paper' }),
  terracotta: M(new THREE.MeshStandardMaterial({ color: 0x9a5a3a, roughness: 0.85 }), { key: 'tc' }),
  cloth: M(new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.95, side: THREE.DoubleSide }), { key: 'cloth' }),
};

// ---------------------------------------------------------------- architecture kit (procedural, merged per material)
const UPV = new THREE.Vector3(0, 1, 0);
const GB = {};
const _q0 = new THREE.Quaternion(), _e0 = new THREE.Euler();
function mt(x, y, z, ry = 0, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0) { return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _q0.setFromEuler(_e0.set(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz)); }
function put(kind, geo, m, baseY = null, joints = 1) {
  let g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.attributes.normal) g.computeVertexNormals();
  g.applyMatrix4(m);
  const n = g.attributes.position.count, ak = new Float32Array(n * 2), by = baseY ?? m.elements[13];
  for (let i = 0; i < n; i++) { ak[i * 2] = by; ak[i * 2 + 1] = joints; }
  g.setAttribute('aK', new THREE.BufferAttribute(ak, 2));
  (GB[kind] ||= []).push(g);
}
const P0 = new THREE.Matrix4();
const mm = (A, B) => A.clone().multiply(B);
// collision / walk data
const platforms = []; // { cx, cz, hw, hd, ry, y, y1?, kind } (y1: ramp end along local z)
const blockers = [];  // { cx, cz, hw, hd, ry } or { cx, cz, r }
const ivySpots = [];  // { p, n, w, h, hang }
const lampSpots = [], leafPiles = [], bannerSpots = [];
function inRect(p, x, z) { const c = Math.cos(-p.ry), s = Math.sin(-p.ry); const dx = x - p.cx, dz = z - p.cz; const lx = dx * c + dz * s, lz = -dx * s + dz * c; return (Math.abs(lx) <= p.hw && Math.abs(lz) <= p.hd) ? lz : null; }

// shapes
function archCurve(cx, y0, w, hs, rise) {
  const hw = w / 2; const cp = new THREE.CurvePath();
  cp.add(new THREE.CubicBezierCurve3(new THREE.Vector3(cx - hw, y0 + hs, 0), new THREE.Vector3(cx - hw, y0 + hs + rise * 0.55, 0), new THREE.Vector3(cx - hw * 0.25, y0 + hs + rise * 0.9, 0), new THREE.Vector3(cx, y0 + hs + rise, 0)));
  cp.add(new THREE.CubicBezierCurve3(new THREE.Vector3(cx, y0 + hs + rise, 0), new THREE.Vector3(cx + hw * 0.25, y0 + hs + rise * 0.9, 0), new THREE.Vector3(cx + hw, y0 + hs + rise * 0.55, 0), new THREE.Vector3(cx + hw, y0 + hs, 0)));
  return cp;
}
function archHole(path, cx, y0, w, hs, rise) {
  const hw = w / 2; path.moveTo(cx - hw, y0); path.lineTo(cx + hw, y0); path.lineTo(cx + hw, y0 + hs);
  path.bezierCurveTo(cx + hw, y0 + hs + rise * 0.55, cx + hw * 0.25, y0 + hs + rise * 0.9, cx, y0 + hs + rise);
  path.bezierCurveTo(cx - hw * 0.25, y0 + hs + rise * 0.9, cx - hw, y0 + hs + rise * 0.55, cx - hw, y0 + hs); path.closePath();
}
function archWallGeo(W, Hh, n, o) {
  const s = new THREE.Shape(); s.moveTo(-W / 2, o.sill ? 0 : -0.04); s.lineTo(W / 2, o.sill ? 0 : -0.04); s.lineTo(W / 2, Hh); s.lineTo(-W / 2, Hh); s.closePath();
  const bw = W / n; for (let i = 0; i < n; i++) { const h = new THREE.Path(); archHole(h, -W / 2 + bw * (i + 0.5), o.sill || 0, o.ow, o.hs, o.rise); s.holes.push(h); }
  const g = new THREE.ExtrudeGeometry(s, { depth: o.t, bevelEnabled: false, curveSegments: 10 }); g.translate(0, 0, -o.t / 2); return g;
}
const LP = (pts, seg) => new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), seg);
function columnGeo(h, r) {
  return LP([[0, 0], [r * 1.75, 0], [r * 1.75, 0.14], [r * 1.45, 0.2], [r * 1.5, 0.27], [r * 1.18, 0.36], [r, 0.48], [r * 0.9, h * 0.5], [r * 0.84, h - 0.62], [r * 0.95, h - 0.55], [r * 0.88, h - 0.5],
    [r * 1.05, h - 0.4], [r * 1.45, h - 0.2], [r * 1.85, h - 0.12], [r * 1.85, h], [0, h]], 14);
}
// carved leaf (bent) for capitals / keystones
const leafShape = (() => { const s = new THREE.Shape(); s.moveTo(-0.5, 0); s.bezierCurveTo(-0.55, 0.45, -0.2, 0.85, 0, 1); s.bezierCurveTo(0.2, 0.85, 0.55, 0.45, 0.5, 0); s.lineTo(-0.5, 0); return s; })();
const leafGeo = (() => { const g = new THREE.ExtrudeGeometry(leafShape, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.04, bevelSegments: 1, curveSegments: 5 });
  const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setZ(i, p.getZ(i) + y * y * 0.45); } g.computeVertexNormals(); return g; })();
function capitalLeaves(kind, P, x, y, z, r, n = 8, s = 0.42, by) { for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; put(kind, leafGeo, mm(P, mt(x + Math.sin(a) * r, y, z + Math.cos(a) * r, a, s * 0.75, s, s, -0.1)), by, 0); } }
function domeGeo(r, h, seg = 28) { const pts = []; for (let i = 0; i <= 18; i++) { const t = i / 18; pts.push([r * Math.pow(Math.max(0, 1 - Math.pow(t, 1.7)), 0.55), h * t]); } pts.push([0, h]); return LP(pts, seg); }
function concaveRoofGeo(R, H, seg, lip = 0.15) { const pts = [[R * 1.03, -lip]]; for (let i = 0; i <= 14; i++) { const t = i / 14; pts.push([R * Math.pow(1 - t, 1.9) + R * 0.02 * (1 - t), H * t]); } const g = LP(pts, seg); const g2 = g.toNonIndexed(); g2.computeVertexNormals(); return g2; }
function finialGeo(h) { return LP([[0, 0], [0.14, 0], [0.18, 0.12], [0.08, 0.3], [0.16, 0.5], [0.06, 0.75], [0.03, h * 0.7], [0.1, h * 0.76], [0.02, h * 0.82], [0.004, h]], 10); }
function moldingTube(curve, r, seg = 40) { return new THREE.TubeGeometry(curve, seg, r, 6, false); }
const BOX = (w, h, d) => new THREE.BoxGeometry(w, h, d);
function bandGeo(len, h, d) { // carved frieze strip, uv repeats along length
  const g = new THREE.BoxGeometry(len, h, d); const uv = g.attributes.uv, nm = g.attributes.normal;
  for (let i = 0; i < uv.count; i++) { if (Math.abs(nm.getY(i)) < 0.5) uv.setX(i, uv.getX(i) * len / 1.6); }
  return g;
}

// ---------------------------------------------------------------- compound pieces
function arcade(P, by, len, n, h, o = {}) { // wall along local x, facing +z, centred at origin
  const bw = len / n, ow = bw - (o.pier ?? 0.75), rise = ow * 0.92, hs = h - (o.top ?? 1.1) - rise, t = o.t ?? 0.55;
  put('stone', archWallGeo(len, h, n, { ow, hs, rise, t }), P, by);
  for (let i = 0; i < n; i++) {
    const cx = -len / 2 + bw * (i + 0.5);
    put('stone', moldingTube(archCurve(cx, 0, ow + 0.22, hs, rise + 0.1), 0.085), mm(P, mt(0, 0, t / 2 + 0.03)), by, 0);
    put('stone', leafGeo, mm(P, mt(cx, hs + rise + 0.05, t / 2 + 0.06, 0, 0.32, 0.5, 0.4)), by, 0);
    if (o.tracery !== false) put('tracA', new THREE.PlaneGeometry(ow, (rise + hs * 0.0) * 1.25 * 0.8), mm(P, mt(cx, hs + rise * 0.6, 0.0)), by, 0);
  }
  for (let i = 0; i <= n; i++) {
    const cx = -len / 2 + bw * i; const ch = hs + 0.05;
    if (o.columns !== false) { put('stone', columnGeo(ch, 0.17), mm(P, mt(cx, 0, t / 2 + 0.18)), by, 0); capitalLeaves('stone', P, cx, ch - 0.55, t / 2 + 0.18, 0.2, 8, 0.38, by); }
  }
  if (o.frieze !== false) put('frieze', bandGeo(len, 0.5, 0.18), mm(P, mt(0, h - 0.55, t / 2 + 0.06)), by, 0);
  ivySpots.push({ P: P.clone(), x: 0, y: h, w: len, h, hang: true });
}
function windowWall(P, by, len, n, h, o = {}) {
  const bw = len / n, ow = o.ow ?? Math.min(1.5, bw * 0.45), rise = ow * 0.95, sill = o.sill ?? 0.9, hs = o.hs ?? (h - sill - rise - 0.9), t = o.t ?? 0.5;
  put('stone', archWallGeo(len, h, n, { ow, hs, rise, t, sill }), P, by);
  for (let i = 0; i < n; i++) {
    const cx = -len / 2 + bw * (i + 0.5);
    put('dark', BOX(ow + 0.1, hs + rise + 0.1, 0.06), mm(P, mt(cx, sill + (hs + rise) / 2, -t / 2 + 0.04)), by);
    if ((i + (o.seed || 0)) % 3 !== 1) put('glass', new THREE.PlaneGeometry(ow * 0.9, (hs + rise) * 0.6), mm(P, mt(cx, sill + (hs + rise) * 0.35, -t / 2 + 0.1)), by);
    put('stone', moldingTube(archCurve(cx, sill, ow + 0.2, hs, rise + 0.1), 0.07, 30), mm(P, mt(0, 0, t / 2 + 0.02)), by, 0);
    put('stone', BOX(ow + 0.5, 0.14, 0.32), mm(P, mt(cx, sill - 0.07, t / 2 + 0.08)), by, 0);
    put('tracA', new THREE.PlaneGeometry(ow, rise * 1.0), mm(P, mt(cx, sill + hs + rise * 0.5, 0.0)), by, 0);
    // carved pale-timber shutters folded open beside some windows
    if ((i + (o.seed || 0)) % 2 === 0) for (const sd of [-1, 1]) put('wood', BOX(ow * 0.5, hs * 0.95, 0.06), mm(P, mt(cx + sd * (ow * 0.5 + 0.32), sill + hs * 0.5, t / 2 + 0.06)), by, 0);
  }
}
function balustrade(pts, y, by, o = {}) { // pts: [[x,z],...] world, rail at y
  const H = o.h ?? 1.0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1]; const L = Math.hypot(x1 - x0, z1 - z0); if (L < 0.2) continue;
    const ry = Math.atan2(-(z1 - z0), x1 - x0); const P = mt((x0 + x1) / 2, y, (z0 + z1) / 2, ry);
    const n = Math.max(1, Math.round(L / 2.3)); const bl = L / n;
    put('stone', BOX(L + 0.1, 0.16, 0.34), mm(P, mt(0, H - 0.08, 0)), by, 0);
    put('stone', moldingTube(new THREE.LineCurve3(new THREE.Vector3(-L / 2, H + 0.0, 0), new THREE.Vector3(L / 2, H + 0.0, 0)), 0.11, 2), P, by, 0);
    put('stone', BOX(L + 0.1, 0.16, 0.3), mm(P, mt(0, 0.08, 0)), by, 0);
    for (let k = 0; k < n; k++) { const cx = -L / 2 + bl * (k + 0.5); const pg = new THREE.PlaneGeometry(bl - 0.22, H - 0.32); const uv = pg.attributes.uv; for (let q = 0; q < uv.count; q++) uv.setX(q, uv.getX(q) * (bl - 0.22) / 1.0); put('tracR', pg, mm(P, mt(cx, H / 2, 0)), by, 0); }
    for (let k = 0; k <= n; k++) { const cx = -L / 2 + bl * k; put('stone', LP([[0, 0], [0.16, 0], [0.16, 0.12], [0.09, 0.22], [0.075, H - 0.25], [0.12, H - 0.16], [0.14, H], [0, H]], 8), mm(P, mt(cx, 0, 0)), by, 0);
      if (k % 2 === 0 && i % 1 === 0 && o.finials !== false) put('stone', LP([[0, 0], [0.11, 0], [0.13, 0.08], [0.06, 0.2], [0.09, 0.32], [0.0, 0.5]], 8), mm(P, mt(cx, H + 0.1, 0)), by, 0); }
    if (o.ivy !== false) ivySpots.push({ P: P.clone(), x: 0, y: H, w: L, h: H, hang: false, rail: true });
  }
}
function platform(p) { // rectangle (rotated) with retaining walls down to the slope
  const c = Math.cos(p.ry || 0), s = Math.sin(p.ry || 0);
  let minY = 1e9, maxY = -1e9;
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) { const lx = (i / 6 - 0.5) * 2 * p.hw, lz = (j / 6 - 0.5) * 2 * p.hd; const x = p.cx + lx * c + lz * s, z = p.cz - lx * s + lz * c; const h = hAt(x, z); minY = Math.min(minY, h); maxY = Math.max(maxY, h); }
  if (p.y == null) p.y = maxY + (p.lift ?? 0.4);
  const depth = p.y - minY + 3;
  const P = mt(p.cx, p.y, p.cz, p.ry || 0);
  put(p.dark ? 'stoneDark' : 'stone', BOX(p.hw * 2, depth, p.hd * 2), mm(P, mt(0, -depth / 2, 0)), minY);
  put('stone', BOX(p.hw * 2 + 0.5, 0.35, p.hd * 2 + 0.5), mm(P, mt(0, -0.18, 0)), p.y, 0); // coping
  if (depth > 6 && p.buttress !== false) { // tapering buttresses on tall retaining walls
    for (const [sx, sz, L, ax] of [[1, 0, p.hd, 'z'], [-1, 0, p.hd, 'z'], [0, 1, p.hw, 'x'], [0, -1, p.hw, 'x']]) {
      const n = Math.floor(L * 2 / 9); for (let k = 1; k < n; k++) { const t = -L + k * (L * 2 / n);
        const lx = ax === 'z' ? sx * (p.hw + 0.5) : t, lz = ax === 'z' ? t : sz * (p.hd + 0.5); const wx = p.cx + lx * c + lz * s, wz = p.cz - lx * s + lz * c;
        const gy = hAt(wx, wz); const bh = p.y - gy + 1; if (bh < 4) continue;
        put('stone', BOX(ax === 'z' ? 1.4 : 1.0, bh, ax === 'z' ? 1.0 : 1.4), mm(P, mt(lx, -bh / 2 - 0.3, lz)), gy); } }
  }
  platforms.push({ cx: p.cx, cz: p.cz, hw: p.hw, hd: p.hd, ry: p.ry || 0, y: p.y });
  if (p.rail !== false) {
    const corners = [[-p.hw, -p.hd], [p.hw, -p.hd], [p.hw, p.hd], [-p.hw, p.hd], [-p.hw, -p.hd]];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i], [bx, bz] = corners[i + 1];
      const mx = (ax + bx) / 2, mz = (az + bz) / 2; const on = Math.hypot(mx, mz) || 1;
      const ox = p.cx + (mx + mx / on * 2.5) * c + (mz + mz / on * 2.5) * s, oz = p.cz - (mx + mx / on * 2.5) * s + (mz + mz / on * 2.5) * c;
      if (p.railSides && !p.railSides.includes(i)) continue;
      if (!p.railSides && hAt(ox, oz) > p.y - 1.2) continue;
      const W = (lx, lz) => [p.cx + lx * c + lz * s, p.cz - lx * s + lz * c];
      const segs = []; const L = Math.hypot(bx - ax, bz - az); const nn = Math.ceil(L / 6);
      for (let k = 0; k <= nn; k++) segs.push(W(ax + (bx - ax) * k / nn, az + (bz - az) * k / nn));
      balustrade(segs, p.y, p.y);
    }
  }
  return p;
}
function stairs(x0, z0, y0, x1, z1, y1, w = 3) {
  const L = Math.hypot(x1 - x0, z1 - z0), ry = Math.atan2(x1 - x0, z1 - z0); const n = Math.max(2, Math.ceil(Math.abs(y1 - y0) / 0.17));
  const P = mt(x0, 0, z0, ry);
  for (let i = 0; i < n; i++) { const t0 = i / n, t1 = (i + 1) / n; const ya = lerp(y0, y1, t1); const lo = Math.min(y0, y1) - 1.0;
    const hgt = ya - lo; put('stone', BOX(w, hgt, L / n + 0.04), mm(P, mt(0, lo + hgt / 2, L * (t0 + t1) / 2)), lo, 0);
    put('stone', BOX(w + 0.02, 0.05, 0.06), mm(P, mt(0, ya - 0.03, L * t0 + (y1 > y0 ? 0.03 : L / n - 0.03))), lo, 0); }
  for (const sd of [-1, 1]) { // stepped side walls (strings) with a rolled top
    const hi = Math.max(y0, y1); put('stone', BOX(0.4, Math.abs(y1 - y0) + 1.6, L), mm(P, mt(sd * (w / 2 + 0.2), Math.min(y0, y1) + (Math.abs(y1 - y0) + 1.6) / 2 - 0.6, L / 2)), Math.min(y0, y1));
  }
  platforms.push({ cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, hw: w / 2, hd: L / 2, ry, y: y0, y1, ramp: true });
}
function pavilion(cx, cz, y, R, o = {}) {
  const by = y, n = o.n ?? 8, P = mt(cx, y, cz, o.ry ?? 0);
  put('stone', new THREE.CylinderGeometry(R + 0.6, R + 0.9, 0.7, n * 2), mm(P, mt(0, -0.35, 0)), by - 0.7, 0);
  const fl = new THREE.CircleGeometry(R + 0.3, 48).rotateX(-Math.PI / 2); put('mosaic', fl, mm(P, mt(0, 0.012, 0)), by, 0);
  const hc = o.h ?? 4.6; const chord = 2 * R * Math.sin(Math.PI / n);
  for (let i = 0; i < n; i++) {
    const a = (i + 0.5) / n * Math.PI * 2; const ax = Math.sin(a) * R * Math.cos(Math.PI / n), az = Math.cos(a) * R * Math.cos(Math.PI / n);
    const Pi = mm(P, mt(ax, 0, az, a));
    const ow = chord - 0.55, rise = ow * 0.95, hs = hc - rise - 0.9;
    put('stone', archWallGeo(chord + 0.02, hc, 1, { ow, hs, rise, t: 0.4 }), Pi, by);
    put('stone', moldingTube(archCurve(0, 0, ow + 0.2, hs, rise + 0.08), 0.07, 28), mm(Pi, mt(0, 0, 0.24)), by, 0);
    put('tracA', new THREE.PlaneGeometry(ow, rise * 1.0), mm(Pi, mt(0, hs + rise * 0.5, 0)), by, 0);
    if (!(o.open || []).includes(i) && o.rail !== false) { const pg = new THREE.PlaneGeometry(ow - 0.1, 0.75); const uv = pg.attributes.uv; for (let q = 0; q < uv.count; q++) uv.setX(q, uv.getX(q) * (ow - 0.1)); put('tracR', pg, mm(Pi, mt(0, 0.45, 0.05)), by, 0); put('stone', BOX(ow, 0.12, 0.3), mm(Pi, mt(0, 0.88, 0.05)), by, 0); }
    const b = i / n * Math.PI * 2; const px = Math.sin(b) * R, pz = Math.cos(b) * R;
    put('stone', columnGeo(hs + 0.1, 0.16), mm(P, mt(px * 1.03, 0, pz * 1.03)), by, 0); capitalLeaves('stone', P, px * 1.03, hs - 0.5, pz * 1.03, 0.2, 8, 0.36, by);
  }
  put('frieze', new THREE.CylinderGeometry(R + 0.35, R + 0.35, 0.55, n * 4, 1, true), mm(P, mt(0, hc + 0.25, 0)), by, 0);
  put('stone', new THREE.CylinderGeometry(R + 0.6, R + 0.45, 0.25, n * 4), mm(P, mt(0, hc + 0.62, 0)), by, 0);
  if (o.roof === 'tent') put('patina', concaveRoofGeo(R + 1.3, R * 1.4, n), mm(P, mt(0, hc + 0.72, 0, Math.PI / n)), by);
  else { put('stone', new THREE.CylinderGeometry(R * 0.86, R + 0.1, 0.8, 32), mm(P, mt(0, hc + 1.1, 0)), by, 0); put('patina', domeGeo(R * 0.92, R * 1.35), mm(P, mt(0, hc + 1.45, 0)), by); }
  put('bronze', finialGeo(2.2), mm(P, mt(0, hc + (o.roof === 'tent' ? 0.7 + R * 1.4 : 1.45 + R * 1.35) - 0.05, 0)), by);
  put('glow', new THREE.SphereGeometry(0.16, 10, 8), mm(P, mt(0, hc - 0.6, 0)), by);
  put('bronze', new THREE.CylinderGeometry(0.012, 0.012, 1.2, 4), mm(P, mt(0, hc + 0.0, 0)), by);
  platforms.push({ cx, cz, hw: R + 0.5, hd: R + 0.5, ry: 0, y, round: true });
  ivySpots.push({ P: P.clone(), x: 0, y: hc, w: R * 2, h: hc, ring: R });
}
function hall(cx, cz, y, W, D, o = {}) { // two-storey loggia hall with copper roof
  const ry = o.ry ?? 0, by = y, P = mt(cx, y, cz, ry);
  const h1 = o.h1 ?? 6.4, h2 = o.h2 ?? 5.2;
  put('stone', BOX(W + 1.2, 0.6, D + 1.2), mm(P, mt(0, 0.3 - 0.6, 0)), by - 0.6);
  // ground floor loggia on all sides
  const nx = Math.max(2, Math.round(W / 3.3)), nz = Math.max(2, Math.round(D / 3.3));
  arcade(mm(P, mt(0, 0, D / 2)), by, W, nx, h1);
  arcade(mm(P, mt(0, 0, -D / 2, Math.PI)), by, W, nx, h1);
  arcade(mm(P, mt(W / 2, 0, 0, Math.PI / 2)), by, D, nz, h1);
  arcade(mm(P, mt(-W / 2, 0, 0, -Math.PI / 2)), by, D, nz, h1);
  put('dark', BOX(W - 4.4, h1, D - 4.4), mm(P, mt(0, h1 / 2, 0)), by);
  put('mosaic', new THREE.PlaneGeometry(W - 1.2, D - 1.2).rotateX(-Math.PI / 2), mm(P, mt(0, 0.012, 0)), by);
  put('stone', BOX(W + 0.9, 0.5, D + 0.9), mm(P, mt(0, h1 + 0.25, 0)), by, 0);
  // inner lanterns hanging in the loggia
  for (let i = 0; i < nz; i++) for (const sx of [-1, 1]) { const lz = -D / 2 + (i + 0.5) * D / nz; put('glow', new THREE.SphereGeometry(0.14, 8, 6), mm(P, mt(sx * (W / 2 - 1.2), h1 - 1.6, lz)), by); }
  // upper storey set back behind a balustraded gallery
  const W2 = W - 2.2, D2 = D - 2.2, y2 = h1 + 0.5;
  const P2 = mm(P, mt(0, y2, 0));
  windowWall(mm(P2, mt(0, 0, D2 / 2)), by, W2, Math.max(2, Math.round(W2 / 3)), h2, { seed: 1 });
  windowWall(mm(P2, mt(0, 0, -D2 / 2, Math.PI)), by, W2, Math.max(2, Math.round(W2 / 3)), h2, { seed: 2 });
  windowWall(mm(P2, mt(W2 / 2, 0, 0, Math.PI / 2)), by, D2, Math.max(2, Math.round(D2 / 3)), h2, { seed: 3 });
  windowWall(mm(P2, mt(-W2 / 2, 0, 0, -Math.PI / 2)), by, D2, Math.max(2, Math.round(D2 / 3)), h2, { seed: 4 });
  put('dark', BOX(W2 - 1, h2, D2 - 1), mm(P2, mt(0, h2 / 2, 0)), by);
  const c = Math.cos(ry), s = Math.sin(ry); const Wp = (lx, lz) => [cx + lx * c + lz * s, cz - lx * s + lz * c];
  const gw = W / 2 + 0.3, gd = D / 2 + 0.3;
  balustrade([Wp(-gw, -gd), Wp(gw, -gd), Wp(gw, gd), Wp(-gw, gd), Wp(-gw, -gd)], y + y2, by, { h: 0.95 });
  put('frieze', bandGeo(W2 + 0.6, 0.55, D2 + 0.6), mm(P2, mt(0, h2 + 0.27, 0)), by, 0);
  put('stone', BOX(W2 + 1.4, 0.3, D2 + 1.4), mm(P2, mt(0, h2 + 0.68, 0)), by, 0);
  // curved copper roof (concave hip) + ridge finials
  const R = 1.0, roofH = Math.min(W2, D2) * 0.62;
  const rg = concaveRoofGeo(R, 1, 4, 0.08); rg.rotateY(Math.PI / 4);
  const ew = (W2 + 3.2) / 2, ed = (D2 + 3.2) / 2;
  put('patina', rg, mm(P2, mt(0, h2 + 0.8, 0, 0, ew / 0.707, roofH, ed / 0.707)), by);
  put('bronze', finialGeo(3.2), mm(P2, mt(0, h2 + 0.75 + roofH * 0.98, 0)), by);
  // brackets under the eaves
  for (let i = 0; i < 4 * 3; i++) { const side = i % 4, k = Math.floor(i / 4) - 1; const lx = side < 2 ? k * W2 / 3 : (side === 2 ? 1 : -1) * W2 / 2, lz = side < 2 ? (side === 0 ? 1 : -1) * D2 / 2 : k * D2 / 3;
    put('wood', BOX(0.22, 0.22, 1.6), mm(P2, mt(lx, h2 + 0.62, lz, side < 2 ? 0 : Math.PI / 2, 1, 1, 1, side === 0 ? -0.5 : side === 1 ? 0.5 : 0, side === 2 ? 0.5 : side === 3 ? -0.5 : 0)), by, 0); }
  blockers.push({ cx, cz, hw: W / 2 - 1.6, hd: D / 2 - 1.6, ry });
  platforms.push({ cx, cz, hw: W / 2 + 0.6, hd: D / 2 + 0.6, ry, y });
  // hanging banners between loggia columns on the long sides
  if (o.banners) for (let i = 1; i < nz; i += 2) bannerSpots.push({ m: mm(P, mt(W / 2 + 0.55, h1 - 0.9, -D / 2 + i * D / nz, Math.PI / 2)), w: 1.1, h: 3.6 });
  return { P, h: h1 + h2 + roofH };
}
function tower(cx, cz, y, r, H, o = {}) {
  const by = y, P = mt(cx, y, cz);
  put('stone', new THREE.CylinderGeometry(r + 0.5, r + 0.9, 1.2, 32), mm(P, mt(0, 0.6, 0)), by);
  put('stone', new THREE.CylinderGeometry(r, r * 1.04, H, 32, 1), mm(P, mt(0, H / 2, 0)), by);
  for (let lev = 0; lev < 3; lev++) { const yy = 3 + lev * (H - 6) / 2.6; const nw = 4;
    for (let i = 0; i < nw; i++) { const a = (i + lev * 0.5) / nw * Math.PI * 2; const sh = new THREE.Shape(); archHole(sh, 0, 0, 0.9, 1.5, 0.9);
      put('dark', new THREE.ShapeGeometry(sh, 6), mm(P, mt(Math.sin(a) * (r + 0.02), yy, Math.cos(a) * (r + 0.02), a)), by);
      put('stone', moldingTube(archCurve(0, 0, 1.12, 1.5, 0.98), 0.06, 20), mm(P, mt(Math.sin(a) * (r + 0.05), yy, Math.cos(a) * (r + 0.05), a)), by, 0);
      put('stone', BOX(1.3, 0.12, 0.3), mm(P, mt(Math.sin(a) * (r + 0.1), yy - 0.06, Math.cos(a) * (r + 0.1), a)), by, 0); }
    put('stone', new THREE.CylinderGeometry(r + 0.22, r + 0.22, 0.3, 32), mm(P, mt(0, yy + 3.1, 0)), by, 0); }
  put('frieze', new THREE.CylinderGeometry(r + 0.3, r + 0.3, 0.6, 48, 1, true), mm(P, mt(0, H - 0.3, 0)), by, 0);
  // open belvedere on top
  const nB = 8, hb = 3.6;
  put('stone', new THREE.CylinderGeometry(r + 0.9, r + 0.4, 0.5, 32), mm(P, mt(0, H + 0.25, 0)), by, 0);
  const yb = H + 0.5;
  for (let i = 0; i < nB; i++) { const a = i / nB * Math.PI * 2; put('stone', columnGeo(hb, 0.13), mm(P, mt(Math.sin(a) * (r + 0.3), yb, Math.cos(a) * (r + 0.3))), by, 0);
    const a2 = (i + 0.5) / nB * Math.PI * 2; const chord = 2 * (r + 0.3) * Math.sin(Math.PI / nB);
    put('stone', moldingTube(archCurve(0, 0, chord - 0.3, hb - 0.9 - (chord - 0.3) * 0.9, (chord - 0.3) * 0.9), 0.09, 20), mm(P, mt(Math.sin(a2) * (r + 0.3) * Math.cos(Math.PI / nB), yb, Math.cos(a2) * (r + 0.3) * Math.cos(Math.PI / nB), a2)), by, 0); }
  balustrade(Array.from({ length: 17 }, (_, i) => { const a = i / 16 * Math.PI * 2; return [cx + Math.sin(a) * (r + 0.75), cz + Math.cos(a) * (r + 0.75)]; }), y + yb, by, { h: 0.9, finials: false, ivy: false });
  put('stone', new THREE.CylinderGeometry(r + 0.7, r + 0.5, 0.4, 32), mm(P, mt(0, yb + hb + 0.2, 0)), by, 0);
  put('patina', concaveRoofGeo(r + 1.4, r * 3.2, 16, 0.2), mm(P, mt(0, yb + hb + 0.35, 0)), by);
  put('bronze', finialGeo(3.0), mm(P, mt(0, yb + hb + 0.3 + r * 3.2, 0)), by);
  put('glow', new THREE.SphereGeometry(0.22, 10, 8), mm(P, mt(0, yb + 2.2, 0)), by);
  blockers.push({ cx, cz, r: r + 0.6 });
  ivySpots.push({ P: P.clone(), x: 0, y: H * 0.55, w: r * 2, h: H * 0.55, ring: r });
}
function archBridge(x0, z0, x1, z1, y, o = {}) { // deck at y, single slender segmental arch with carved ribs, no railings
  const L = Math.hypot(x1 - x0, z1 - z0), ry = Math.atan2(-(z1 - z0), x1 - x0), by = y;
  const P = mt((x0 + x1) / 2, y, (z0 + z1) / 2, ry);
  const W = o.w ?? 3.4, rise = o.rise ?? L * 0.16, th = o.th ?? 0.9, ext = o.ext ?? 14;
  const s = new THREE.Shape(); const hl = L / 2;
  s.moveTo(-hl - 2, 0); s.lineTo(hl + 2, 0); s.lineTo(hl + 2, -ext); s.lineTo(hl, -ext);
  const seg = 48; for (let i = 0; i <= seg; i++) { const t = i / seg, x = hl - t * L; const yy = -th - rise + rise * (1 - Math.pow(x / hl, 2)) - (rise - 0.0) * 0 ; s.lineTo(x, Math.min(-th, yy - (ext - rise - th) * Math.pow(Math.abs(x / hl), 6))); }
  s.lineTo(-hl - 2, -ext); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: W, bevelEnabled: false, curveSegments: 4 }); g.translate(0, 0, -W / 2);
  put('stone', g, P, y - ext);
  // carved rib along the arch soffit faces + low curb
  for (const sd of [-1, 1]) {
    const pts = []; for (let i = 0; i <= 40; i++) { const x = -hl + i / 40 * L; pts.push(new THREE.Vector3(x, Math.min(-th, -th - rise + rise * (1 - Math.pow(x / hl, 2)) - (ext - rise - th) * Math.pow(Math.abs(x / hl), 6)) + 0.15, sd * (W / 2 + 0.06))); }
    put('stone', new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.14, 6), P, y - ext, 0);
    put('frieze', bandGeo(L + 4, 0.45, 0.12), mm(P, mt(0, -0.3, sd * (W / 2 + 0.04))), y, 0);
    put('stone', BOX(L + 4, 0.22, 0.28), mm(P, mt(0, 0.11, sd * (W / 2 - 0.14))), y, 0);
  }
  for (let i = 0; i <= Math.floor(L / 9); i++) { const lx = -hl + 2 + i * (L - 4) / Math.floor(L / 9); for (const sd of [-1, 1]) { put('bronze', LP([[0, 0], [0.08, 0], [0.05, 0.4], [0.04, 1.3], [0.07, 1.36], [0, 1.4]], 8), mm(P, mt(lx, 0.22, sd * (W / 2 - 0.14))), y); put('glow', new THREE.SphereGeometry(0.1, 8, 6), mm(P, mt(lx, 1.5, sd * (W / 2 - 0.14))), y); } }
  platforms.push({ cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, hw: (L + 4) / 2, hd: W / 2, ry, y });
  return P;
}

// ---------------------------------------------------------------- props (set dressing)
function lampPost(x, z, y, h = 2.7) {
  const P = mt(x, y, z), by = y;
  put('stone', LP([[0, 0], [0.26, 0], [0.26, 0.18], [0.18, 0.3], [0.2, 0.42], [0, 0.42]], 10), P, by, 0);
  put('bronze', LP([[0, 0.4], [0.07, 0.4], [0.05, 1.2], [0.035, h - 0.5], [0.06, h - 0.45], [0, h - 0.45]], 8), P, by);
  // curled bronze arm + leaf-shaped hood over a glass lantern
  const arm = new THREE.CatmullRomCurve3([new THREE.Vector3(0, h - 0.5, 0), new THREE.Vector3(0.05, h - 0.1, 0), new THREE.Vector3(0.35, h + 0.05, 0), new THREE.Vector3(0.55, h - 0.12, 0), new THREE.Vector3(0.5, h - 0.28, 0)]);
  put('bronze', new THREE.TubeGeometry(arm, 16, 0.025, 5), P, by);
  put('glass', new THREE.CylinderGeometry(0.1, 0.13, 0.32, 8), mm(P, mt(0.52, h - 0.5, 0)), by);
  put('glow', new THREE.SphereGeometry(0.075, 8, 6), mm(P, mt(0.52, h - 0.52, 0)), by);
  put('bronze', new THREE.ConeGeometry(0.19, 0.22, 8), mm(P, mt(0.52, h - 0.24, 0)), by);
  for (let i = 0; i < 4; i++) { const a = i / 4 * Math.PI * 2 + 0.4; put('bronze', BOX(0.015, 0.34, 0.015), mm(P, mt(0.52 + Math.sin(a) * 0.12, h - 0.5, Math.cos(a) * 0.12)), by); }
  lampSpots.push([x + 0.52, y + h - 0.5, z]);
}
function bench(x, z, y, ry) {
  const P = mt(x, y, z, ry), by = y;
  put('stone', BOX(2.1, 0.12, 0.55), mm(P, mt(0, 0.47, 0)), by, 0);
  put('stone', BOX(2.0, 0.08, 0.1), mm(P, mt(0, 0.4, 0.22)), by, 0);
  const sh = new THREE.Shape(); sh.moveTo(-0.22, 0); sh.lineTo(0.22, 0); sh.bezierCurveTo(0.1, 0.12, 0.25, 0.3, 0.27, 0.42); sh.lineTo(-0.27, 0.42); sh.bezierCurveTo(-0.25, 0.3, -0.1, 0.12, -0.22, 0);
  for (const sx of [-0.8, 0.8]) { const g = new THREE.ExtrudeGeometry(sh, { depth: 0.14, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 1, curveSegments: 6 }); g.rotateY(Math.PI / 2); put('stone', g, mm(P, mt(sx - 0.07, 0, 0)), by, 0); }
  // back rest with a carved rail
  put('stone', BOX(2.1, 0.5, 0.1), mm(P, mt(0, 0.8, -0.24, 0, 1, 1, 1, -0.15)), by, 0);
}
function table(x, z, y, seed = 1) {
  const P = mt(x, y, z, seed), by = y, R = mulberry32(seed * 101);
  put('wood', LP([[0, 0], [0.35, 0], [0.32, 0.06], [0.1, 0.16], [0.07, 0.65], [0.12, 0.72], [0, 0.72]], 10), P, by, 0);
  put('wood', new THREE.CylinderGeometry(0.62, 0.6, 0.05, 20), mm(P, mt(0, 0.75, 0)), by, 0);
  let yy = 0.775;
  const nb = 2 + Math.floor(R() * 3);
  for (let i = 0; i < nb; i++) { const w = 0.22 + R() * 0.1, d = 0.3 + R() * 0.1, t = 0.04 + R() * 0.05; const k = 'leather' + Math.floor(R() * 3);
    const m = mm(P, mt(-0.2 + R() * 0.08, yy + t / 2, 0.1 + R() * 0.06, R() * 0.6)); put(k, BOX(w, t, d), m, by, 0); put('paper', BOX(w - 0.02, t * 0.8, d - 0.03), mm(m, mt(0.012, 0, 0)), by, 0); yy += t; }
  // an open book and a candle
  const ob = mm(P, mt(0.22, 0.79, -0.1, 0.4));
  put('leather' + Math.floor(R() * 3), BOX(0.46, 0.012, 0.32), ob, by, 0);
  for (const sd of [-1, 1]) put('paper', BOX(0.21, 0.02, 0.29), mm(ob, mt(sd * 0.11, 0.016, 0, 0, 1, 1, 1, 0, -sd * 0.08)), by, 0);
  put('paper', new THREE.CylinderGeometry(0.025, 0.025, 0.14, 8), mm(P, mt(-0.3, 0.845, -0.25)), by, 0);
  put('glow', new THREE.SphereGeometry(0.018, 6, 4), mm(P, mt(-0.3, 0.93, -0.25)), by);
  put('bronze', new THREE.CylinderGeometry(0.06, 0.07, 0.02, 10), mm(P, mt(-0.3, 0.78, -0.25)), by);
}
const plantCards = [];
function pot(x, z, y, s = 1, kind = 'urn') {
  const P = mt(x, y, z, 0, s, s, s), by = y;
  if (kind === 'urn') put('stone', LP([[0, 0], [0.3, 0], [0.32, 0.08], [0.18, 0.18], [0.2, 0.3], [0.42, 0.55], [0.45, 0.8], [0.5, 0.86], [0.46, 0.9], [0, 0.9]], 14), P, by, 0);
  else put('terracotta', LP([[0, 0], [0.22, 0], [0.32, 0.5], [0.36, 0.55], [0.34, 0.58], [0, 0.58]], 12), P, by, 0);
  plantCards.push({ x, y: y + (kind === 'urn' ? 0.88 : 0.56) * s, z, s: s * (kind === 'urn' ? 1.0 : 0.7) });
}
function statue(x, z, y, ry, s = 1) {
  const P = mt(x, y, z, ry, s, s, s), by = y;
  put('stone', LP([[0, 0], [0.55, 0], [0.55, 0.15], [0.45, 0.25], [0.45, 0.9], [0.55, 1.0], [0.55, 1.1], [0, 1.1]], 8), P, by, 0);
  put('stone', LP([[0, 1.1], [0.38, 1.1], [0.34, 1.6], [0.27, 2.3], [0.24, 2.7], [0.3, 2.95], [0.27, 3.08], [0.11, 3.12], [0.09, 3.2], [0.13, 3.32], [0.12, 3.46], [0.0, 3.52]], 16), P, by, 0);
  // folded hands / book held at the chest, hood
  put('stone', BOX(0.3, 0.22, 0.12), mm(P, mt(0, 2.55, 0.24, 0, 1, 1, 1, 0.3)), by, 0);
  put('stone', new THREE.SphereGeometry(0.17, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.6), mm(P, mt(0, 3.33, -0.02, 0, 1, 1.2, 1)), by, 0);
}
function channel(pts, w, yOff = -0.25) { // stone-lined water channel following the ground; water uses the flowing material
  const pos = [], idx = []; const segs = [];
  for (let i = 0; i < pts.length; i++) segs.push(pts[i]);
  const C = new THREE.CatmullRomCurve3(segs.map(p => new THREE.Vector3(p[0], 0, p[1])));
  const N = Math.ceil(C.getLength() / 1.5); const ys = [];
  let prevY = 1e9;
  for (let i = 0; i <= N; i++) { const p = C.getPoint(i / N); let y = groundAt(p.x, p.z) + yOff; y = Math.min(y, prevY); prevY = y; ys.push(y); }
  for (let i = 0; i <= N; i++) { const p = C.getPoint(i / N), t = C.getTangent(i / N); const sx = -t.z, sz = t.x; const y = ys[i];
    pos.push(p.x + sx * w / 2, y, p.z + sz * w / 2, p.x - sx * w / 2, y, p.z - sz * w / 2);
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    if (i % 2 === 0) for (const sd of [-1, 1]) { const ry = Math.atan2(t.x, t.z); put('stone', BOX(0.45, 0.7, 1.7), mt(p.x + sx * sd * (w / 2 + 0.22), y + 0.1, p.z + sz * sd * (w / 2 + 0.22), ry), y - 0.3, 0); }
    if (i % 2 === 0) put('stoneDark', BOX(w + 0.2, 0.2, 1.7), mt(p.x, y - 0.35, p.z, Math.atan2(t.x, t.z)), y - 0.4, 0);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return { g, C, ys };
}

// ---------------------------------------------------------------- walking surface
function groundAt(x, z, foot = 1e9) {
  let y = hAt(x, z);
  for (const p of platforms) {
    let lz;
    if (p.round) { if (Math.hypot(x - p.cx, z - p.cz) > p.hw) continue; lz = 0; }
    else { lz = inRect(p, x, z); if (lz === null) continue; }
    const yy = p.ramp ? lerp(p.y, p.y1, (lz + p.hd) / (2 * p.hd)) : p.y;
    if (yy > y && yy < foot + 1.0) y = yy; else if (yy > y && foot > 1e8) y = yy;
  }
  return y;
}
function blockedAt(x, z) {
  for (const b of blockers) { if (b.r) { if (Math.hypot(x - b.cx, z - b.cz) < b.r) return true; } else if (inRect(b, x, z) !== null) return true; }
  return false;
}

// ---------------------------------------------------------------- the settlement (east shelf above the Bruinen gorge)
status('RAISING THE LAST HOMELY HOUSE…');
const S = {};
S.T1 = platform({ cx: 80, cz: -2, hw: 30, hd: 34, ry: 0 });                            // great terrace above the gorge
S.HP = platform({ cx: 134, cz: -8, hw: 15, hd: 30, ry: 0, y: S.T1.y + 2.4, railSides: [] });  // house platform
S.house = hall(134, -6, S.HP.y, 18, 42, { banners: true });
tower(134, -42, S.HP.y, 4.2, 26);
S.BP = { x: 41, z: -16, y: S.T1.y };                                                    // the balcony pavilion over the gorge
platform({ cx: 47, cz: -16, hw: 6, hd: 9, ry: 0, y: S.T1.y, rail: false, buttress: false });
pavilion(S.BP.x, S.BP.z, S.BP.y, 5.2, { open: [2, 3] });
for (let i = 0; i < 6; i++) { const z = -16 + (i - 2.5) * 2.8; const P = mt(36.6, S.T1.y - 0.4, z); // carved curved brackets under the cantilever
  const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.lineTo(4, 0); sh.bezierCurveTo(3.0, -0.5, 1.2, -2.0, 0.4, -5.5); sh.lineTo(0, -5.5); sh.closePath();
  const g = new THREE.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: false, curveSegments: 10 }); g.translate(0, 0, -0.25); put('stone', g, P, S.T1.y - 6, 0); }
S.P2 = platform({ cx: 58, cz: 46, hw: 9, hd: 9, y: S.T1.y - 1.4 });
pavilion(58, 46, S.P2.y, 5.0, { roof: 'tent', open: [0, 4] });
S.T2 = platform({ cx: 82, cz: 68, hw: 20, hd: 14, y: S.T1.y - 1.4 });                   // garden terrace
S.alc = platform({ cx: 104, cz: 84, hw: 6, hd: 5, y: S.T2.y + 0.6, rail: false });      // statue alcove
pavilion(104, 84, S.alc.y, 4.2, { n: 6, open: [0, 1, 2, 3], rail: false });
statue(104, 84, S.alc.y + 0.02, Math.PI * 0.85, 0.85);
S.T3 = platform({ cx: 166, cz: 32, hw: 15, hd: 22, y: S.HP.y + 1.6 });                  // upper pool terrace
S.H2 = platform({ cx: 160, cz: -88, hw: 11, hd: 16, ry: 0.22, y: S.HP.y + 2.0 });
hall(160, -88, S.H2.y, 13, 22, { ry: 0.22, h1: 5.6, h2: 4.6 });
S.H3 = platform({ cx: 112, cz: 128, hw: 10, hd: 13, ry: -0.3, y: S.T2.y + 1.2 });
hall(112, 128, S.H3.y, 12, 18, { ry: -0.3, h1: 5.4, h2: 4.4 });
S.G1 = platform({ cx: 64, cz: -66, hw: 7, hd: 7, y: S.T1.y + 0.6 });
pavilion(64, -66, S.G1.y, 4.3, { open: [1, 5] });
S.HG = platform({ cx: 186, cz: -24, hw: 7, hd: 7 });                                      // high ledge pavilion
pavilion(186, -24, S.HG.y, 4.0, { roof: 'tent', open: [6] });
// west bank: gatehouse landing where the bridge lands
S.W = platform({ cx: -44, cz: 20, hw: 8, hd: 8, y: S.T1.y, railSides: [0, 2] });
tower(-48, 20, S.W.y, 3.6, 12);
S.bridge = archBridge(-36, 20, 50, 20, S.T1.y, { w: 3.6, rise: 13, ext: 30 });
// stairs between levels
stairs(110, -8, S.T1.y, 118.6, -8, S.HP.y, 6);
stairs(80, 32.2, S.T1.y, 80, 38, S.T2.y, 5);
stairs(64, 32.2, S.T1.y, 62, 37, S.P2.y, 3);
stairs(146, 18, S.HP.y, 151, 18, S.T3.y, 4);
stairs(140, -38, S.HP.y, 152, -66, S.H2.y, 3);
stairs(98, 82, S.T2.y, 98.5, 82, S.alc.y, 3);
stairs(64, -32.2, S.T1.y, 64, -59, S.G1.y, 3);
// reflecting pool on the upper terrace (shared reflection plane with the plunge pool below the east fall)
const poolY = S.T3.y + 0.45;
put('stone', BOX(12, 0.6, 26), mt(166, S.T3.y + 0.3, 32), S.T3.y);
put('stoneDark', BOX(10.6, 0.65, 24.6), mt(166, S.T3.y + 0.33, 32), S.T3.y);
for (const [x, z] of [[160.5, 19.5], [171.5, 19.5], [160.5, 44.5], [171.5, 44.5]]) { pot(x, z, S.T3.y + 0.6, 0.9); }
blockers.push({ cx: 166, cz: 32, hw: 6, hd: 13, ry: 0 });
const poolRefl = makeReflector(poolY); reflectors.push(poolRefl);
const poolMat = waterMaterial(poolRefl, { flow: 0.05, pool: true, col: 0x0a1210 });
{ const pg = new THREE.PlaneGeometry(10.6, 24.6).rotateX(-Math.PI / 2); const pm = new THREE.Mesh(pg, poolMat); pm.position.set(166, poolY, 32); pm.receiveShadow = true; scene.add(pm); poolRefl.mesh = pm; poolRefl.center = new THREE.Vector3(166, poolY, 32); }
// mosaic medallions inlaid in the great terrace + a sundial plinth
put('mosaic', new THREE.CircleGeometry(7, 64).rotateX(-Math.PI / 2), mt(84, S.T1.y + 0.01, -4), S.T1.y);
put('stone', new THREE.TorusGeometry(7.1, 0.12, 6, 64).rotateX(Math.PI / 2), mt(84, S.T1.y, -4), S.T1.y, 0);
put('stone', LP([[0, 0], [0.7, 0], [0.7, 0.2], [0.45, 0.35], [0.32, 1.0], [0.5, 1.1], [0.5, 1.2], [0, 1.2]], 16), mt(84, S.T1.y, -4), S.T1.y, 0);
put('bronze', new THREE.CylinderGeometry(0.42, 0.42, 0.04, 24), mt(84, S.T1.y + 1.22, -4), S.T1.y);
put('bronze', BOX(0.03, 0.35, 0.4), mt(84, S.T1.y + 1.4, -4, 0.3), S.T1.y);
// set dressing on the tour path
for (const [x, z] of [[54, -36], [54, -18 + 14], [54, 12], [54, 30], [106, -36], [106, 30], [72, -36], [90, -36], [72, 30], [90, 30], [-38, 13], [-38, 27], [47, 14], [47, 26], [70, 56], [94, 56], [70, 80], [94, 80]]) lampPost(x, z, groundAt(x, z));
for (const [x, z, ry] of [[60, -26, Math.PI / 2], [60, 22, Math.PI / 2], [100, -30, -Math.PI / 2], [100, 24, -Math.PI / 2], [76, 78, Math.PI], [88, 78, Math.PI], [58, 46, 0.0]]) bench(x, z, groundAt(x, z), ry);
for (const [x, z, s] of [[66, -20, 3], [68, 14, 5], [96, 10, 8], [40.5, -14.5, 11], [76, 62, 13], [128, -20, 15]]) table(x, z, groundAt(x, z), s);
for (const [x, z, s, k] of [[55, -33, 1, 'urn'], [55, 29, 1, 'urn'], [105, -33, 1.1, 'urn'], [105, 29, 1.1, 'urn'], [62, -4, 0.8, 'pot'], [63, -2, 0.6, 'pot'], [98, 8, 0.7, 'pot'],
  [64, 58, 0.9, 'urn'], [100, 58, 0.9, 'urn'], [64, 79, 0.7, 'pot'], [66, 80, 0.55, 'pot'], [-40, 25, 0.9, 'urn'], [-40, 15, 0.9, 'urn'], [117, 14, 0.8, 'pot'], [117, -30, 0.8, 'pot'], [112, -5, 0.9, 'urn']]) pot(x, z, groundAt(x, z), s, k);
for (const [x, z, ry] of [[56, -2, Math.PI / 2], [109, 20, -Math.PI / 2], [109, -36, -Math.PI / 2], [82, 79, Math.PI]]) statue(x, z, groundAt(x, z), ry, 0.75);
// stream from the east fall's plunge pool across the shelf to the gorge (leaps off as the little gorge fall)
const fallPool = carves.find(c => c.fallPool);
let stream = null;
if (fallPool) {
  const pts = [[fallPool.x - 4, fallPool.z + 4], [180, 72], [150, 94], [124, 100], [96, 98], [70, 100], [52, 101], [42, 102]];
  stream = channel(pts, 1.8);
  const sm = new THREE.Mesh(stream.g, waterMaterial(makeReflector(0), { flow: 1.2, col: 0x101a16 })); sm.receiveShadow = true; scene.add(sm);
  const bp = stream.C.getPoint(0.55); archBridge(bp.x, bp.z - 5, bp.x + 0.6, bp.z + 5, groundAt(bp.x, bp.z - 6), { w: 2.6, rise: 0.9, th: 0.45, ext: 2.5 });
}
// banners
const bannerMats = T_banners.map(t => M(new THREE.MeshStandardMaterial({ map: t, side: THREE.DoubleSide, roughness: 0.95, alphaTest: 0.5, color: 0xffffff }), {
  key: 'banner' + t.id, uniforms: { uTime2: U.uTime },
  vsHead: 'uniform float uTime2;\n',
  vsTail: '',
}));
for (const bm of bannerMats) { const prev = bm.onBeforeCompile; bm.onBeforeCompile = (sh, r) => { prev(sh, r); sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n float hang = 1.0 - uv.y; transformed.z += sin(uTime2 * 1.3 + position.y * 1.7 + modelMatrix[3].x) * 0.12 * hang + sin(uTime2 * 2.9 + position.y * 4.0) * 0.03 * hang;'); }; }
bannerSpots.push({ m: mt(-44, S.W.y + 9.5, 23.7, 0), w: 1.3, h: 4.2 }, { m: mt(-44, S.W.y + 9.5, 16.3, Math.PI), w: 1.3, h: 4.2 });
bannerSpots.forEach((b, i) => { const g = new THREE.PlaneGeometry(b.w, b.h, 4, 12); g.translate(0, -b.h / 2, 0); const m = new THREE.Mesh(g, bannerMats[i % 3]); m.matrixAutoUpdate = false; m.matrix.copy(b.m); m.castShadow = true; m.receiveShadow = true; scene.add(m);
  put('bronze', new THREE.CylinderGeometry(0.03, 0.03, b.w + 0.3, 6).rotateZ(Math.PI / 2), b.m, b.m.elements[13]); });

// ---------------------------------------------------------------- build merged meshes
const archMeshes = {};
for (const [k, list] of Object.entries(GB)) {
  if (!MAT[k]) { console.warn('no material', k); continue; }
  const g = mergeGeometries(list, false); if (!g) continue;
  const m = new THREE.Mesh(g, MAT[k]); m.castShadow = k !== 'glow' && k !== 'mosaic'; m.receiveShadow = k !== 'glow';
  if (k === 'tracA' || k === 'tracR') m.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: MAT[k].map, alphaTest: 0.5, side: THREE.DoubleSide });
  scene.add(m); archMeshes[k] = m;
}

// ---------------------------------------------------------------- flora: autumn broadleaf trees, pines, ferns, boulders, ivy, leaf litter
status('PLANTING BIRCH AND BEECH IN AUTUMN GOLD…');
const WIND_VS = 'float swayF(float t, float ph){ return sin(t*0.83+ph)*0.5 + sin(t*1.71+ph*1.7)*0.28 + sin(t*0.37+ph*0.4)*0.55; }\n';
function windify(mat, amt) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.uniforms.uTime = U.uTime; sh.uniforms.uWindDir = U.uWindDir;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec2 uWindDir;\n' + WIND_VS)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n { float ph = 0.0;\n#ifdef USE_INSTANCING\n ph = dot(instanceMatrix[3].xz, vec2(0.071, 0.113));\n#endif\n float hh = clamp(position.y, 0.0, 1.2);\n' +
        ' transformed.xz += uWindDir * swayF(uTime, ph) * ' + amt.toFixed(3) + ' * hh * hh;\n transformed += normal * sin(uTime * 2.3 + ph * 5.0 + position.x * 9.0 + position.z * 7.0) * ' + (amt * 0.4).toFixed(3) + ' * hh; }');
  };
  return mat;
}
function leafMat(tex, transl, key, opts = {}) {
  const m = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75, metalness: 0, alphaToCoverage: QT.msaa > 0, envMapIntensity: 0.7, color: opts.color ?? 0xffffff });
  M(m, { key, leaf: transl, map: '#include <map_fragment>\n' + ALPHA_KEEP, post: 'reflectedLight.indirectSpecular *= 0.3; reflectedLight.directSpecular *= 0.35;' });
  if (opts.wind) windify(m, opts.wind);
  return m;
}
function depthFor(mat, wind) { const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: mat.map, alphaTest: 0.5, side: THREE.DoubleSide }); if (wind) windify(d, wind); return d; }
const barkMat = M(new THREE.MeshStandardMaterial({ map: TX.bark, normalMap: TX.barkN, roughness: 0.9, color: 0xb8ad9e }), { key: 'bark' });
const leafHi = leafMat(T_leafHi, 0.55, 'leafHi', { wind: 0.012 }), leafLo = leafMat(T_leafLo, 0.55, 'leafLo', { wind: 0.012 });
const needleHi = leafMat(T_needHi, 0.18, 'needHi', { color: 0xffffff }), needleLo = leafMat(T_needLo, 0.18, 'needLo');
const fernMat = leafMat(T_fern, 0.35, 'fern', { wind: 0.04 }), ivyMat = leafMat(T_ivy, 0.4, 'ivy');
const leaf1Mat = leafMat(T_leaf1, 0.4, 'leaf1');
// geometries (unit height)
function sphericalNormals(g, cx, cy, cz, k = 0.85) { const p = g.attributes.position, n = g.attributes.normal; const v = new THREE.Vector3(), f = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.set(p.getX(i) - cx, p.getY(i) - cy, p.getZ(i) - cz).normalize(); f.set(n.getX(i), n.getY(i), n.getZ(i)); f.lerp(v, k).normalize(); n.setXYZ(i, f.x, f.y, f.z); } }
function broadleafGeo(hi, R) {
  const cards = [], n = hi ? 46 : 14, sz = hi ? 0.3 : 0.44;
  for (let i = 0; i < n; i++) {
    const u = R() * 2 - 1, th = R() * Math.PI * 2, rad = Math.pow(R(), 0.4);
    const x = Math.sqrt(1 - u * u) * Math.cos(th) * 0.3 * rad, y = 0.66 + u * 0.24 * rad, z = Math.sqrt(1 - u * u) * Math.sin(th) * 0.3 * rad;
    const g = new THREE.PlaneGeometry(sz, sz); g.rotateX(R() * 3); g.rotateY(R() * 6.3); g.rotateZ(R() * 3); g.translate(x, y, z); cards.push(g);
  }
  const g = mergeGeometries(cards.map(c => c.toNonIndexed())); sphericalNormals(g, 0, 0.62, 0, 0.9); return g;
}
function trunkGeo(hi, kind) {
  const parts = [new THREE.CylinderGeometry(0.008, kind === 'pine' ? 0.022 : 0.018, kind === 'pine' ? 0.98 : 0.7, hi ? 7 : 4, 1).translate(0, kind === 'pine' ? 0.49 : 0.35, 0)];
  if (hi && kind !== 'pine') for (let i = 0; i < 4; i++) { const b = new THREE.CylinderGeometry(0.004, 0.008, 0.28, 4).translate(0, 0.14, 0); b.rotateZ(0.8); b.rotateY(i * 1.6 + 0.3); b.translate(0, 0.4 + i * 0.06, 0); parts.push(b); }
  return mergeGeometries(parts.map(p => p.toNonIndexed()));
}
function pineGeo(hi) {
  const parts = [], L = hi ? 9 : 4, seg = hi ? 9 : 6;
  for (let i = 0; i < L; i++) { const t = i / (L - 1), y0 = 0.16 + t * 0.72, r = (1 - t) * 0.26 + 0.045, h = 0.2 + (1 - t) * 0.06;
    const g = new THREE.CylinderGeometry(0.012, r, h, seg, 1, true); g.translate(0, y0 + h / 2, 0); g.rotateY(i * 0.7);
    const uv = g.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setX(k, uv.getX(k) * Math.max(1, Math.round(r * 18)));
    const p = g.attributes.position, nn = g.attributes.normal; for (let k = 0; k < p.count; k++) { const v = new THREE.Vector3(p.getX(k), (p.getY(k) - y0) * 0.6 + 0.12, p.getZ(k)).normalize(); nn.setXYZ(k, v.x, v.y, v.z); }
    parts.push(g.toNonIndexed()); }
  return mergeGeometries(parts);
}
const GEO = { bHi: broadleafGeo(true, mulberry32(5)), bLo: broadleafGeo(false, mulberry32(6)), tHi: trunkGeo(true, 'b'), tLo: trunkGeo(false, 'b'), pTr: trunkGeo(true, 'pine'), pHi: pineGeo(true), pLo: pineGeo(false) };
// placement
const AUTUMN = [[0.95, 0.62, 0.16], [0.98, 0.78, 0.25], [0.9, 0.42, 0.12], [0.75, 0.26, 0.1], [0.85, 0.72, 0.3], [0.62, 0.62, 0.22], [1.0, 0.85, 0.42]].map(c => new THREE.Color(...c));
const nearBuilt = (x, z, m) => { for (const p of platforms) { const r = Math.max(p.hw, p.hd) + m + 4; if (Math.abs(x - p.cx) > r || Math.abs(z - p.cz) > r) continue; if (p.round) { if (Math.hypot(x - p.cx, z - p.cz) < p.hw + m) return true; } else { const q = { ...p, hw: p.hw + m, hd: p.hd + m }; if (inRect(q, x, z) !== null) return true; } } return false; };
const CH = 120, chunks = new Map();
function chunk(x, z) { const k = Math.floor((x - TB.X0) / CH) + ',' + Math.floor((z - TB.Z0) / CH); let c = chunks.get(k); if (!c) { c = { b: [], p: [], cx: 0, cz: 0, n: 0 }; chunks.set(k, c); } return c; }
const _n = new THREE.Vector3();
const nTry = Math.round(150000 * QT.trees);
let nB = 0, nP = 0;
for (let i = 0; i < nTry; i++) {
  const x = rr(TB.X0 + 20, TB.X1 - 20), z = rr(TB.Z0 + 20, TB.Z1 - 20); const y = hAt(x, z);
  if (y < WATER_Y + 1.2) continue;
  nAt(x, z, 2.5, _n); if (_n.y < 0.7) { if (_n.y < 0.4 || rng() > 0.35) continue; }
  const d = Math.abs(x - riverX(z)); if (d < 13) continue;
  const dens = fbmJ(x * 0.006 + 40, z * 0.006, 3) * 0.5 + 0.5;
  if (rng() > ss(0.25, 0.7, dens) * (y > 320 ? 0.35 : 1)) continue;
  if (nearBuilt(x, z, 3)) continue;
  if (falls.some(f => Math.hypot(x - f.end.x, z - f.end.z) < 14)) continue;
  const settle = Math.hypot((x - 110) / 1.2, z - 10) < 180;
  const pBroad = y < 120 ? (settle ? 0.85 : 0.6) : y < 200 ? 0.3 : 0.08;
  const c = chunk(x, z);
  if (rng() < pBroad) { const s = rr(9, 17) * (settle ? 1.05 : 1); c.b.push([x, y - 0.3, z, s, rng() * 6.3, Math.floor(rng() * AUTUMN.length), rr(0.85, 1.15)]); nB++; }
  else { const s = rr(13, 27); c.p.push([x, y - 0.4, z, s, rng() * 6.3, 0, rr(0.85, 1.1)]); nP++; }
}
// some hero trees planted around the terraces
for (const [x, z, s] of [[60, -48, 15], [101, -48, 14], [96, 108, 16], [150, 70, 13], [178, 6, 13], [150, -60, 14], [121, -60, 12], [-55, 34, 15], [-58, 2, 14], [118, 76, 12], [142, 104, 14], [180, 54, 12]]) {
  const c = chunk(x, z); c.b.push([x, groundAt(x, z) - 0.2, z, s, rng() * 6.3, Math.floor(rng() * AUTUMN.length), 1]); nB++; }
const treeMeshes = [];
const _m4 = new THREE.Matrix4(), _q4 = new THREE.Quaternion(), _s3 = new THREE.Vector3(), _p3 = new THREE.Vector3(), _col = new THREE.Color();
function instanced(geo, mat, list, colorFn, depth) {
  const im = new THREE.InstancedMesh(geo, mat, list.length);
  list.forEach((t, i) => { _q4.setFromAxisAngle(UPV, t[4]); _s3.set(t[3] * t[6], t[3], t[3] * t[6]); _p3.set(t[0], t[1], t[2]); _m4.compose(_p3, _q4, _s3); im.setMatrixAt(i, _m4); if (colorFn) im.setColorAt(i, colorFn(t, _col)); });
  im.castShadow = true; im.receiveShadow = true; if (depth) im.customDepthMaterial = depth; im.computeBoundingSphere(); return im;
}
const dLeafHi = depthFor(leafHi, 0.012), dLeafLo = depthFor(leafLo, 0.012), dNeedHi = depthFor(needleHi), dNeedLo = depthFor(needleLo);
const leafCol = (t, c) => c.copy(AUTUMN[t[5]]).multiplyScalar(0.85 + hash2(t[0] * 10, t[2] * 10) * 0.3);
const pineCol = (t, c) => c.setRGB(0.42, 0.55, 0.36).multiplyScalar(0.8 + hash2(t[0] * 7, t[2] * 7) * 0.35);
const trunkCol = (t, c) => (t[5] % 3 === 0 ? c.setRGB(1.25, 1.22, 1.15) : c.setRGB(0.75, 0.68, 0.6));
for (const c of chunks.values()) {
  const all = c.b.concat(c.p); if (!all.length) continue;
  c.cx = all.reduce((a, t) => a + t[0], 0) / all.length; c.cz = all.reduce((a, t) => a + t[2], 0) / all.length; c.cy = all.reduce((a, t) => a + t[1], 0) / all.length;
  c.hi = []; c.lo = [];
  if (c.b.length) { c.hi.push(instanced(GEO.bHi, leafHi, c.b, leafCol, dLeafHi), instanced(GEO.tHi, barkMat, c.b, trunkCol)); c.lo.push(instanced(GEO.bLo, leafLo, c.b, leafCol, dLeafLo), instanced(GEO.tLo, barkMat, c.b, trunkCol)); }
  if (c.p.length) { c.hi.push(instanced(GEO.pHi, needleHi, c.p, pineCol, dNeedHi), instanced(GEO.pTr, barkMat, c.p, null)); c.lo.push(instanced(GEO.pLo, needleLo, c.p, pineCol, dNeedLo)); }
  for (const m of c.hi.concat(c.lo)) scene.add(m);
  treeMeshes.push(c);
}
// ferns, grass tufts and mossy boulders on the forest floor (dense near the paths the tour uses)
{
  const ferns = [], rocks = [];
  const nF = Math.round(26000 * QT.trees), nR = Math.round(5000 * QT.trees);
  for (let i = 0; i < nF * 3 && ferns.length < nF; i++) {
    const near = i % 3 !== 0; const x = near ? 110 + rr(-140, 140) : rr(-400, 400), z = near ? 10 + rr(-170, 170) : rr(-500, 700);
    const y = hAt(x, z); if (y < WATER_Y + 0.8) continue; nAt(x, z, 1.5, _n); if (_n.y < 0.72) continue; if (nearBuilt(x, z, 0.6)) continue;
    if (fbmJ(x * 0.03, z * 0.03, 2) < -0.15) continue;
    ferns.push([x, y - 0.1, z, rr(0.7, 1.6), rng() * 6.3, 0, 1]);
  }
  for (let i = 0; i < nR * 3 && rocks.length < nR; i++) {
    const near = i % 2 === 0; const x = near ? 100 + rr(-180, 180) : rr(-500, 500), z = near ? rr(-220, 240) : rr(-600, 800);
    const y = hAt(x, z); if (nearBuilt(x, z, 1.5)) continue; nAt(x, z, 1.5, _n); if (_n.y < 0.55) continue;
    const d = Math.abs(x - riverX(z)); const s = d < 16 ? rr(1.0, 4.5) : rr(0.4, 2.6);
    rocks.push([x, y - s * 0.25, z, s, rng() * 6.3, 0, rr(0.8, 1.5)]);
  }
  // fern = 7 bent cards in a rosette
  const fc = []; for (let i = 0; i < 7; i++) { const g = new THREE.PlaneGeometry(0.9, 0.9, 1, 3); g.translate(0, 0.45, 0); const p = g.attributes.position; for (let k = 0; k < p.count; k++) { const yy = p.getY(k); p.setZ(k, yy * yy * 0.5); p.setY(k, yy * 0.75); } g.rotateY(i / 7 * Math.PI * 2 + 0.3); fc.push(g.toNonIndexed()); }
  const fernGeo = mergeGeometries(fc); sphericalNormals(fernGeo, 0, -0.3, 0, 0.6);
  const fm = instanced(fernGeo, fernMat, ferns, (t, c) => c.setRGB(0.75, 0.72, 0.45).lerp(new THREE.Color(1.0, 0.65, 0.3), hash2(t[0] * 3, t[2] * 3) > 0.7 ? 0.6 : 0.0)); fm.castShadow = false; scene.add(fm);
  // boulder: displaced icosahedron, triplanar rock + moss tops from the terrain shader
  const bg = new THREE.IcosahedronGeometry(1, 3); { const p = bg.attributes.position; for (let k = 0; k < p.count; k++) { const v = new THREE.Vector3().fromBufferAttribute(p, k); const n = 1 + fbmJ(v.x * 1.6 + 3, v.z * 1.6 + v.y * 1.3, 4) * 0.45; v.multiplyScalar(n); v.y *= 0.62; p.setXYZ(k, v.x, v.y, v.z); } bg.computeVertexNormals(); }
  const rm = instanced(bg, terrMat, rocks, null); scene.add(rm);
}
// ivy: instanced leaf cards climbing up from the foot of walls and spilling over balustrades and cornices
{
  const iv = []; const R = mulberry32(31); const v = new THREE.Vector3();
  for (const s of ivySpots) {
    if (R() > (s.rail ? 0.45 : 0.75)) continue;
    const n = Math.round((s.ring ? 60 : s.w * (s.rail ? 5 : 7)) * (0.5 + R()));
    const x0 = (R() - 0.5) * s.w * 0.7, span = s.w * (0.2 + R() * 0.35);
    for (let i = 0; i < n; i++) {
      let lx, ly, lz;
      if (s.ring) { const a = (x0 / s.w) * 6 + (R() - 0.5) * 1.4; const hh = Math.pow(R(), 1.6) * s.h; lx = Math.sin(a) * (s.ring + 0.12); lz = Math.cos(a) * (s.ring + 0.12); ly = hh; }
      else if (s.hang) { lx = x0 + (R() - 0.5) * span; ly = s.y - Math.pow(R(), 1.8) * s.h * 0.7; lz = 0.4; }
      else { lx = x0 + (R() - 0.5) * span; ly = R() < 0.5 ? s.y + 0.05 - Math.pow(R(), 2) * s.h : Math.pow(R(), 2) * s.h * 0.6; lz = 0.25 * (R() < 0.5 ? 1 : -1); }
      v.set(lx, ly, lz).applyMatrix4(s.P);
      iv.push([v.x, v.y, v.z, 0.32 + R() * 0.25, R() * 6.3, R() < 0.3 ? 1 : 0, 1]);
    }
  }
  const g = new THREE.PlaneGeometry(1, 1).translate(0, 0, 0);
  const im = new THREE.InstancedMesh(g, ivyMat, iv.length);
  iv.forEach((t, i) => { _q4.setFromEuler(new THREE.Euler(rng() * 3, t[4], rng() * 3)); _s3.setScalar(t[3]); _p3.set(t[0], t[1], t[2]); _m4.compose(_p3, _q4, _s3); im.setMatrixAt(i, _m4); im.setColorAt(i, t[5] ? _col.setRGB(0.85, 0.3, 0.14) : _col.setRGB(0.32, 0.45, 0.2).multiplyScalar(0.8 + rng() * 0.4)); });
  im.castShadow = true; im.receiveShadow = true; im.customDepthMaterial = depthFor(ivyMat); scene.add(im);
  // potted plants share the ivy/leaf cards
  const pc = []; for (const p of plantCards) for (let i = 0; i < 26; i++) { const a = rng() * 6.3, r = rng() * 0.35 * p.s; pc.push([p.x + Math.cos(a) * r, p.y + rng() * 0.7 * p.s, p.z + Math.sin(a) * r, (0.3 + rng() * 0.25) * p.s, rng() * 6.3, 0, 1]); }
  const pm = new THREE.InstancedMesh(g, ivyMat, pc.length); pc.forEach((t, i) => { _q4.setFromEuler(new THREE.Euler(rng() * 1.5 - 0.75, t[4], rng() * 1.5 - 0.75)); _s3.setScalar(t[3]); _p3.set(t[0], t[1], t[2]); _m4.compose(_p3, _q4, _s3); pm.setMatrixAt(i, _m4); pm.setColorAt(i, _col.setRGB(0.4, 0.55, 0.25).lerp(new THREE.Color(0.95, 0.55, 0.2), rng() < 0.25 ? 0.8 : 0)); });
  pm.castShadow = true; scene.add(pm);
}
// fallen autumn leaves: scattered on every terrace, piled up against balustrades and in corners
{
  const L = []; const R = mulberry32(41);
  for (const p of platforms) {
    if (p.ramp) continue; const area = p.round ? Math.PI * p.hw * p.hw : 4 * p.hw * p.hd; const n = Math.min(4000, Math.round(area * 3.2 * QT.trees));
    const c = Math.cos(p.ry), s = Math.sin(p.ry);
    for (let i = 0; i < n; i++) {
      let lx, lz; const edge = R() < 0.6;
      if (p.round) { const a = R() * 6.28, r = (edge ? 1 - Math.pow(R(), 3) * 0.25 : Math.sqrt(R())) * (p.hw - 0.4); lx = Math.cos(a) * r; lz = Math.sin(a) * r; }
      else if (edge) { const side = Math.floor(R() * 4); const t = R() * 2 - 1, inset = Math.pow(R(), 3) * 1.8 + 0.25; lx = side < 2 ? t * (p.hw - 0.3) : (side === 2 ? 1 : -1) * (p.hw - inset); lz = side < 2 ? (side === 0 ? 1 : -1) * (p.hd - inset) : t * (p.hd - 0.3); }
      else { lx = (R() * 2 - 1) * p.hw; lz = (R() * 2 - 1) * p.hd; }
      const x = p.cx + lx * c + lz * s, z = p.cz - lx * s + lz * c;
      if (blockedAt(x, z)) continue;
      const y = groundAt(x, z); if (Math.abs(y - p.y) > 0.3) continue;
      L.push([x, y + 0.02 + R() * 0.04 * (edge ? 4 : 1), z, 0.13 + R() * 0.12, R() * 6.3, Math.floor(R() * AUTUMN.length), 1]);
    }
  }
  const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const im = new THREE.InstancedMesh(g, leaf1Mat, L.length);
  L.forEach((t, i) => { _q4.setFromEuler(new THREE.Euler(rng() * 0.5 - 0.25, t[4], rng() * 0.5 - 0.25)); _s3.setScalar(t[3]); _p3.set(t[0], t[1], t[2]); _m4.compose(_p3, _q4, _s3); im.setMatrixAt(i, _m4); im.setColorAt(i, _col.copy(AUTUMN[t[5]]).multiplyScalar(0.55 + rng() * 0.4)); });
  im.receiveShadow = true; scene.add(im);
}
// leaves drifting through the air around the terraces (vertex-animated, deterministic in time)
let driftMesh;
{
  const N = QT.leaves; const g = new THREE.InstancedBufferGeometry(); const base = new THREE.PlaneGeometry(0.16, 0.16);
  g.index = base.index; g.setAttribute('position', base.getAttribute('position')); g.setAttribute('uv', base.getAttribute('uv')); g.setAttribute('normal', base.getAttribute('normal'));
  const a0 = new Float32Array(N * 4), a1 = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { a0[i * 4] = 100 + rr(-110, 110); a0[i * 4 + 1] = S.T1.y + rr(2, 26); a0[i * 4 + 2] = rr(-120, 140); a0[i * 4 + 3] = rng(); const c = AUTUMN[i % AUTUMN.length]; a1[i * 3] = c.r; a1[i * 3 + 1] = c.g; a1[i * 3 + 2] = c.b; }
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(a0, 4)); g.setAttribute('aC', new THREE.InstancedBufferAttribute(a1, 3)); g.instanceCount = N;
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uSunDirW: { value: sunDir }, uSunCol: U.uSunCol, uMap: { value: T_leaf1 }, uTerrSh: U.uTerrSh, uTB: U.uTB }, side: THREE.DoubleSide,
    vertexShader: 'attribute vec4 aA; attribute vec3 aC; uniform float uTime; varying vec2 vUv; varying vec3 vC, vP, vN;\n' +
      'void main(){ float ph = aA.w * 6.283; float life = fract(aA.w + uTime * 0.035);\n' +
      ' vec3 p = aA.xyz + vec3(sin(uTime * 0.6 + ph) * 2.0 + life * 26.0, -life * 26.0 + 13.0, cos(uTime * 0.45 + ph * 1.3) * 2.0 + life * 10.0);\n' +
      ' float a = uTime * (1.5 + aA.w * 2.0) + ph; float b = uTime * 1.1 + ph * 2.0;\n' +
      ' mat3 R = mat3(cos(a), sin(a), 0.0, -sin(a), cos(a), 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, cos(b), sin(b), 0.0, -sin(b), cos(b));\n' +
      ' vec3 wp = p + R * position; vN = R * vec3(0.0, 0.0, 1.0); vUv = uv; vC = aC; vP = wp; gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0); }',
    fragmentShader: TERR_SUN_GLSL + 'uniform sampler2D uMap; uniform vec3 uSunDirW, uSunCol; varying vec2 vUv; varying vec3 vC, vP, vN;\n' +
      'void main(){ vec4 t = texture2D(uMap, vUv); if (t.a < 0.5) discard; float l = abs(dot(normalize(vN), uSunDirW));\n' +
      ' vec3 V = normalize(cameraPosition - vP); float fw = pow(max(dot(-V, uSunDirW), 0.0), 4.0);\n' +
      ' vec3 c = vC * t.rgb * (vec3(0.12, 0.13, 0.15) + uSunCol * 1.6 * terrSun(vP) * (0.25 + 0.75 * l + 1.5 * fw));\n gl_FragColor = vec4(c, 1.0); }',
  });
  driftMesh = new THREE.Mesh(g, m); driftMesh.frustumCulled = false; scene.add(driftMesh);
}

// ---------------------------------------------------------------- post: SSAO + volumetric valley mist (cliff-shadowed shafts) + haze into the HDRI horizon + god rays
const MSAA = Math.min(Number(Q.get('msaa') ?? QT.msaa), renderer.capabilities.maxSamples);
const depthTex = new THREE.DepthTexture(4, 4); depthTex.type = THREE.UnsignedIntType;
const sceneRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: MSAA, depthTexture: depthTex });
const composer = new EffectComposer(renderer);
const AO_N = Number(Q.get('aon') ?? QT.ao), RAY_N = Number(Q.get('rayn') ?? QT.rays), VOL_N = Number(Q.get('voln') ?? QT.vol);
const FOG_FRAG = GLSL_NOISE + SKY_GLSL + TERR_SUN_GLSL + '\n#define AO_N ' + AO_N + '\n#define RAY_N ' + RAY_N + '\n#define VOL_N ' + VOL_N + '\n' + `
  uniform sampler2D tScene, tDepth; uniform mat4 uProjInv, uCamWorld, uProj; uniform vec3 uCamPos, uSunDir, uSunCol;
  uniform vec2 uRes, uSunUv; uniform float uTime, uAO, uRays, uSunVis, uMistD, uMistH, uMistB, uHazeD, uScat, uVol; varying vec2 vUv;
  vec3 viewPos(vec2 uv, float z){ vec4 ndc = vec4(uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0); vec4 vp = uProjInv * ndc; return vp.xyz / vp.w; }
  void main(){
    vec3 col = texture2D(tScene, vUv).rgb;
    if (any(isnan(col)) || any(isinf(col))) col = vec3(0.0);
    col = min(col, vec3(40.0));
    float z = texture2D(tDepth, vUv).r;
    vec3 P = viewPos(vUv, z);
    vec3 wp = (uCamWorld * vec4(P, 1.0)).xyz;
    vec3 rd = wp - uCamPos; float d = length(rd); rd /= max(d, 1e-4);
    bool isSky = z >= 0.999999;
    if (isSky) { d = 22000.0; wp = uCamPos + rd * d; }
    float jit = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0);
  #if AO_N > 0
    if (!isSky && d < 160.0) {
      vec2 px = 1.0 / uRes;
      vec3 Pl = viewPos(vUv - vec2(px.x, 0.0), texture2D(tDepth, vUv - vec2(px.x, 0.0)).r);
      vec3 Pr = viewPos(vUv + vec2(px.x, 0.0), texture2D(tDepth, vUv + vec2(px.x, 0.0)).r);
      vec3 Pd = viewPos(vUv - vec2(0.0, px.y), texture2D(tDepth, vUv - vec2(0.0, px.y)).r);
      vec3 Pu = viewPos(vUv + vec2(0.0, px.y), texture2D(tDepth, vUv + vec2(0.0, px.y)).r);
      vec3 ddx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
      vec3 ddy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
      vec3 N = normalize(cross(ddx, ddy)); if (dot(N, -P) < 0.0) N = -N;
      float radW = 0.9;
      float rUv = min(radW * uProj[1][1] / max(-P.z, 0.5) * 0.5, 0.1);
      float occ = 0.0;
      for (int i = 0; i < AO_N; i++) {
        float fi = (float(i) + jit) / float(AO_N);
        float ang = float(i) * 2.39996 + jit * 6.2831;
        vec2 suv = vUv + vec2(cos(ang), sin(ang)) * vec2(uRes.y / uRes.x, 1.0) * rUv * sqrt(fi);
        vec3 S = viewPos(suv, texture2D(tDepth, suv).r);
        vec3 v = S - P; float vv = dot(v, v);
        occ += max(0.0, dot(v, N) - 0.0006 * -P.z) / (vv + 0.04) * (1.0 - smoothstep(radW * radW, 4.0 * radW * radW, vv));
      }
      float ao = clamp(1.0 - occ * uAO / float(AO_N), 0.2, 1.0);
      col *= mix(1.0, ao, 1.0 - smoothstep(80.0, 160.0, d));
    }
  #endif
    float rays = 1.0;
  #if RAY_N > 0
    if (uSunVis > 0.001) {
      vec2 st = (uSunUv - vUv) / float(RAY_N); vec2 p = vUv + st * jit;
      float acc = 0.0, w = 1.0, ws = 0.0;
      for (int i = 0; i < RAY_N; i++) {
        float sk = texture2D(tDepth, clamp(p, 0.0, 1.0)).r >= 0.999999 ? 1.0 : 0.0;
        if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) sk = 0.7;
        acc += sk * w; ws += w; w *= 0.975; p += st;
      }
      rays = mix(1.0, acc / ws, uSunVis);
    }
  #endif
    float mu = max(dot(rd, uSunDir), 0.0);
    vec3 hz = skyAtLod(vec3(rd.x, 0.04, rd.z), 6.0);
    // valley mist: height-falloff density, marched through the cliff-shadow (horizon) map => real shafts of light in the gorge
    float dm = min(d, 2600.0);
    float sumD = 0.0, sumL = 0.0;
  #if VOL_N > 0
    { float stp = dm / float(VOL_N); float tt = stp * jit;
      for (int i = 0; i < VOL_N; i++) { vec3 p = uCamPos + rd * tt;
        float dens = exp(-max(p.y - uMistB, 0.0) * uMistH) * (0.55 + 0.9 * vnoise(p.xz * 0.008 + uTime * 0.01));
        sumD += dens * stp; sumL += dens * stp * terrSun(p); tt += stp; }
    }
  #else
    sumD = dm * exp(-max(min(uCamPos.y, wp.y) - uMistB, 0.0) * uMistH); sumL = sumD * 0.7;
  #endif
    float litF = sumL / max(sumD, 1e-4);
    float Tm = exp(-uMistD * sumD * (isSky ? 0.35 : 1.0));
    float phase = 0.25 + 1.2 * pow(mu, 6.0) + 2.5 * pow(mu, 40.0);
    vec3 mistC = hz * vec3(1.05, 0.97, 0.86) * 1.1 + uSunCol * phase * uScat * litF * mix(1.0, rays, 0.7);
    col = col * Tm + mistC * (1.0 - Tm);
    // aerial perspective toward the HDRI horizon colour
    float th = uHazeD * min(d, 9000.0) * exp(-max(min(uCamPos.y, wp.y), 0.0) * 0.0006) * (isSky ? 0.15 : 1.0);
    float Th = exp(-th);
    col = col * Th + (hz + uSunCol * (pow(mu, 8.0) * 0.25 + pow(mu, 50.0) * 0.4) * uScat) * (1.0 - Th);
    // screen-space god rays when the sun is in frame
    float path = isSky ? 1.0 : 1.0 - exp(-min(d, 4000.0) * 0.0006);
    col += uSunCol * uRays * pow(mu, 5.0) * rays * rays * path;
    gl_FragColor = vec4(col, 1.0);
  }
`;
const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }';
const fogPass = new ShaderPass({
  uniforms: {
    tScene: { value: null }, tDepth: { value: null },
    uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
    uSunDir: { value: sunDir }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) },
    uSunCol: { value: new THREE.Vector3(1.2, 0.74, 0.36) },
    uMistD: { value: Number(Q.get('mist') ?? 0.0016) }, uMistH: { value: 0.02 }, uMistB: { value: 8.0 }, uHazeD: { value: Number(Q.get('haze') ?? 0.00012) },
    uAO: { value: Number(Q.get('ao') ?? 0.55) }, uRays: { value: Number(Q.get('rays') ?? 0.1) }, uScat: { value: Number(Q.get('scat') ?? 0.55) },
    uSunUv: { value: new THREE.Vector2(0.5, 0.5) }, uSunVis: { value: 0 }, uTerrSh: U.uTerrSh, uTB: U.uTB,
    ...skyU,
  }, vertexShader: VS, fragmentShader: FOG_FRAG,
}, 'tNone');
fogPass.uniforms.tScene.value = sceneRT.texture; fogPass.uniforms.tDepth.value = depthTex; fogPass.uniforms.uSky.value = skyTex;
composer.addPass(fogPass);
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), Number(Q.get('bloom') ?? 0.03), 0.2, Number(Q.get('bth') ?? 6.0));
composer.addPass(bloom);
composer.addPass(new OutputPass());
const FINISH_FRAG = `
  uniform sampler2D tDiffuse; uniform float uTime, uGrain, uVig, uCA, uSharp, uSat, uCon, uWarm; uniform vec2 uRes; varying vec2 vUv;
  float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  vec3 tap(vec2 uv){ return texture2D(tDiffuse, uv).rgb; }
  void main(){
    vec2 cc = vUv - 0.5; vec2 q = cc * vec2(uRes.x / uRes.y, 1.0); float r2 = dot(q, q);
    vec2 ca = cc * uCA * r2;
    vec3 c = vec3(tap(vUv - ca).r, tap(vUv).g, tap(vUv + ca).b);
    vec2 px = 1.0 / uRes;
    vec3 bl = (tap(vUv + vec2(px.x, 0.0)) + tap(vUv - vec2(px.x, 0.0)) + tap(vUv + vec2(0.0, px.y)) + tap(vUv - vec2(0.0, px.y))) * 0.25;
    c = max(c + (c - bl) * uSharp, 0.0);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float gx = max(c.g - max(c.r, c.b), 0.0); c.g -= gx * 0.15; c.r += gx * 0.06;
    c = mix(vec3(l), c, uSat);
    // golden-hour split tone: warm highlights, slightly teal shadows
    c += vec3(-0.01, 0.0, 0.012) * (1.0 - smoothstep(0.0, 0.4, l)) + vec3(0.03, 0.012, -0.02) * uWarm * smoothstep(0.35, 1.0, l);
    c = clamp(c, 0.0, 1.0);
    c = mix(c, c * c * (3.0 - 2.0 * c), uCon);
    c = c * 0.97 + 0.022;
    float v = smoothstep(1.3, 0.2, length(q)); c *= mix(1.0, v, uVig);
    float g = hash(vUv * uRes + fract(uTime * 13.7) * 91.0) - 0.5; c += g * uGrain * (0.6 + 0.4 * (1.0 - l));
    gl_FragColor = vec4(c, 1.0);
  }
`;
const finishPass = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uGrain: { value: Number(Q.get('grain') ?? 0.025) }, uVig: { value: 0.3 },
    uCA: { value: Number(Q.get('ca') ?? 0.003) }, uSharp: { value: Number(Q.get('sharp') ?? 0.3) }, uSat: { value: Number(Q.get('sat') ?? 1.0) }, uCon: { value: Number(Q.get('con') ?? 0.08) }, uWarm: { value: Number(Q.get('warm') ?? 1.0) } },
  vertexShader: VS, fragmentShader: FINISH_FRAG,
});
composer.addPass(finishPass);

// ---------------------------------------------------------------- sizing
let renderScale = Number(Q.get('scale') ?? 1);
let LOD_DIST = Number(Q.get('lod') ?? QT.lod);
const SS = CAPTURE ? Number(Q.get('ss') ?? 1) : 1;
let viewW = 1, viewH = 1;
function setSizes() {
  viewW = CAPTURE ? Number(Q.get('w') ?? innerWidth) : innerWidth;
  viewH = CAPTURE ? Number(Q.get('h') ?? innerHeight) : innerHeight;
  const pr = CAPTURE ? SS : Math.min(devicePixelRatio, 1.5) * renderScale;
  renderer.setPixelRatio(pr);
  renderer.setSize(viewW, viewH, !CAPTURE);
  if (CAPTURE) { renderer.domElement.style.width = viewW + 'px'; renderer.domElement.style.height = viewH + 'px'; }
  const w = Math.max(1, Math.floor(viewW * pr)), h = Math.max(1, Math.floor(viewH * pr));
  sceneRT.setSize(w, h);
  const rs = QT.refl || 0.5;
  for (const R of reflectors) R.rt.setSize(Math.max(1, Math.floor(w * rs)), Math.max(1, Math.floor(h * rs)));
  composer.setPixelRatio(pr); composer.setSize(viewW, viewH);
  finishPass.uniforms.uRes.value.set(w, h); fogPass.uniforms.uRes.value.set(w, h);
  camera.aspect = viewW / viewH;
  camera.fov = viewH > viewW ? 70 : 55;
  camera.updateProjectionMatrix();
}
setSizes();
addEventListener('resize', setSizes);

// ---------------------------------------------------------------- cinematic auto tour (arrive over the rim -> past the falls -> across the bridge -> terraces -> balcony)
const Y1 = S.T1.y, EYE = 1.7;
const TOUR = [ // [t, pos, look]
  [0,  [70, 330, 760],          [40, 120, 80]],
  [5,  [40, 210, 470],          [10, 80, 60]],
  [9,  [-40, 140, 260],         [-190, 170, 90]],
  [13, [-55, 88, 105],          [-195, 140, -40]],
  [16.5, [-92, Y1 + 6, 36],     [-30, Y1 + 2, 20]],
  [19, [-52, Y1 + EYE + 0.4, 20], [10, Y1 + 2.5, 20]],
  [23, [-4, Y1 + EYE, 20.3],    [60, Y1 + 3, 18]],
  [26.5, [46, Y1 + EYE, 19],    [100, Y1 + 5, 4]],
  [29.5, [70, Y1 + EYE, 4],     [134, Y1 + 7, -10]],
  [32.5, [74, Y1 + EYE, -26],   [44, Y1 + 2.5, -18]],
  [35.5, [52, Y1 + EYE, -18],   [40, Y1 + 1.5, -16]],
  [39, [38, Y1 + EYE + 0.2, -10], [-40, 30, 170]],
  [44, [36.5, Y1 + EYE + 0.2, -8.5], [-60, 34, 200]],
];
const TOUR_LEN = TOUR[TOUR.length - 1][0];
const posCurve = new THREE.CatmullRomCurve3(TOUR.map(k => new THREE.Vector3(...k[1])), false, 'centripetal');
const lookCurve = new THREE.CatmullRomCurve3(TOUR.map(k => new THREE.Vector3(...k[2])), false, 'centripetal');
const _p = new THREE.Vector3(), _l = new THREE.Vector3();
function tourU(t) {
  t = clamp(t, 0, TOUR_LEN); let i = 0; while (i < TOUR.length - 2 && t > TOUR[i + 1][0]) i++;
  const f = (t - TOUR[i][0]) / (TOUR[i + 1][0] - TOUR[i][0]); const e = f; return (i + clamp(e, 0, 1)) / (TOUR.length - 1);
}
let lookOff = { yaw: 0, pitch: 0 };
function tourCamera(t) {
  const u = tourU(t % (TOUR_LEN + 0.0001));
  posCurve.getPoint(u, _p); lookCurve.getPoint(u, _l);
  const amp = 0.03 + Math.min(_p.y, 300) * 0.0008;
  _p.x += Math.sin(t * 0.53 + 1.3) * amp; _p.y += Math.sin(t * 0.71 + 0.4) * amp * 0.5; _p.z += Math.sin(t * 0.43 + 2.1) * amp;
  const g = groundAt(_p.x, _p.z); if (_p.y < g + 1.4) _p.y = g + 1.4;
  camera.position.copy(_p); camera.up.set(0, 1, 0); camera.lookAt(_l);
  if (lookOff.yaw || lookOff.pitch) { camera.rotateOnWorldAxis(UPV, lookOff.yaw); camera.rotateX(lookOff.pitch); }
}
const SHOTS = {
  overview: { pos: [-20, 190, 330], look: [110, 40, -30], t: 3 },
  waterfall: { pos: [24, 58, -262], look: [-12, 118, -430], t: 6 },
  bridge: { pos: [-24, Y1 + 1.7, 21.5], look: [40, Y1 + 3.5, 14], t: 9 },
  terrace: { pos: [66, Y1 + 1.7, 20], look: [128, Y1 + 6, -12], t: 12 },
  balcony: { pos: [37, Y1 + 1.9, -9], look: [-40, 30, 170], t: 6 },
  detail: { pos: [57.5, Y1 + 1.5, -6], look: [54, Y1 + 0.9, -2], t: 18 },
};

// ---------------------------------------------------------------- walk / fly controls
let mode = TOUCH || CAPTURE ? 'tour' : 'tour';
let yaw = 0, pitch = 0, vy = 0, tourT = 0;
const keys = new Set();
const hintEl = document.getElementById('hint');
const HINT = {
  tour: 'Auto tour · T stops it · click Walk to explore · H hides the UI',
  walk: 'Click to look · WASD walk · Shift run · F fly · T tour · Esc releases the mouse',
  fly: 'Fly · WASD · E/Space up · Q/C down · Shift fast · F walks again · T tour',
  touch: 'Drag to look · two fingers to move forward · buttons switch modes',
};
function setMode(m) {
  if (m !== 'tour' && mode === 'tour') { const d = new THREE.Vector3(); camera.getWorldDirection(d); yaw = Math.atan2(d.x, d.z); pitch = Math.asin(clamp(d.y, -1, 1)); lookOff.yaw = lookOff.pitch = 0; }
  if (m === 'walk' && mode !== 'walk') { // drop onto the nearest walkable spot
    const g = groundAt(camera.position.x, camera.position.z); if (camera.position.y > g + 8 || blockedAt(camera.position.x, camera.position.z)) { camera.position.set(70, Y1 + EYE, 4); yaw = Math.atan2(134 - 70, -10 - 4); pitch = 0.02; }
    vy = 0;
  }
  mode = m;
  hintEl.textContent = TOUCH ? (m === 'tour' ? HINT.tour.replace('T stops it · ', '') : HINT.touch) : HINT[m];
  for (const [id, mm2] of [['bTour', 'tour'], ['bWalk', 'walk'], ['bFly', 'fly']]) document.getElementById(id)?.classList.toggle('on', m === mm2);
  if (m === 'tour' && document.pointerLockElement) document.exitPointerLock();
}
const touches = new Map(); let touchFwd = 0;
if (!CAPTURE) {
  document.getElementById('bTour').onclick = () => setMode('tour');
  document.getElementById('bWalk').onclick = () => setMode('walk');
  document.getElementById('bFly').onclick = () => setMode('fly');
  document.getElementById('bHide').onclick = () => document.getElementById('ui').classList.toggle('hidden');
  addEventListener('keydown', e => {
    keys.add(e.code);
    if (e.code === 'KeyT') setMode(mode === 'tour' ? 'walk' : 'tour');
    if (e.code === 'KeyF') setMode(mode === 'fly' ? 'walk' : 'fly');
    if (e.code === 'KeyH') document.getElementById('ui').classList.toggle('hidden');
    if (e.code === 'Space') e.preventDefault();
  });
  addEventListener('keyup', e => keys.delete(e.code));
  renderer.domElement.addEventListener('click', () => { if (!TOUCH) { if (mode === 'tour') setMode('walk'); renderer.domElement.requestPointerLock?.(); } });
  addEventListener('mousemove', e => {
    if (document.pointerLockElement !== renderer.domElement || mode === 'tour') return;
    yaw -= e.movementX * 0.0022; pitch = clamp(pitch - e.movementY * 0.0022, -1.45, 1.45);
  });
  renderer.domElement.addEventListener('pointerdown', e => { if (e.pointerType === 'touch') touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  renderer.domElement.addEventListener('pointermove', e => {
    if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
    const t = touches.get(e.pointerId); const dx = e.clientX - t.x, dy = e.clientY - t.y; t.x = e.clientX; t.y = e.clientY;
    if (touches.size === 1) {
      if (mode === 'tour') { lookOff.yaw = clamp(lookOff.yaw + dx * 0.004, -1.2, 1.2); lookOff.pitch = clamp(lookOff.pitch + dy * 0.003, -0.6, 0.6); }
      else { yaw += dx * 0.005; pitch = clamp(pitch + dy * 0.005, -1.45, 1.45); }
    }
  });
  const end = e => { touches.delete(e.pointerId); };
  renderer.domElement.addEventListener('pointerup', end); renderer.domElement.addEventListener('pointercancel', end);
}
const _fw = new THREE.Vector3(), _rt = new THREE.Vector3(), _mv = new THREE.Vector3(), _la = new THREE.Vector3();
function freeUpdate(dt) {
  const fly = mode === 'fly';
  _fw.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
  const fwH = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  _rt.crossVectors(fwH, UPV).normalize();
  const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const sp = (fly ? (run ? 90 : 22) : (run ? 7.5 : 3.2)) * dt;
  _mv.set(0, 0, 0);
  const F = fly ? _fw : fwH;
  if (keys.has('KeyW') || keys.has('ArrowUp')) _mv.add(F);
  if (keys.has('KeyS') || keys.has('ArrowDown')) _mv.sub(F);
  if (keys.has('KeyD') || keys.has('ArrowRight')) _mv.add(_rt);
  if (keys.has('KeyA') || keys.has('ArrowLeft')) _mv.sub(_rt);
  if (touches.size >= 2) _mv.add(F);
  if (fly) { if (keys.has('KeyE') || keys.has('Space')) _mv.y += 1; if (keys.has('KeyQ') || keys.has('KeyC')) _mv.y -= 1; }
  if (_mv.lengthSq() > 0) _mv.normalize().multiplyScalar(sp);
  const cp = camera.position;
  if (fly) {
    cp.add(_mv); const g = groundAt(cp.x, cp.z); cp.y = clamp(cp.y, Math.max(g, WATER_Y) + 1.0, 2500);
  } else {
    // walk: slide along obstacles, step up at most ~0.6 m, fall otherwise
    const foot = cp.y - EYE;
    for (const [mx, mz] of [[_mv.x, _mv.z], [_mv.x, 0], [0, _mv.z]]) {
      if (!mx && !mz) continue; const nx = cp.x + mx, nz = cp.z + mz; if (blockedAt(nx, nz)) continue;
      const g = groundAt(nx, nz, foot); if (g > foot + 0.65 || g < WATER_Y - 0.2) continue;
      cp.x = nx; cp.z = nz; break;
    }
    const g = Math.max(groundAt(cp.x, cp.z, foot), WATER_Y - 0.3);
    vy -= 22 * dt; cp.y += vy * dt;
    if (cp.y < g + EYE) { cp.y = lerp(cp.y, g + EYE, 0.5); if (cp.y < g + EYE - 0.3) cp.y = g + EYE - 0.3; vy = 0; }
  }
  camera.up.set(0, 1, 0);
  camera.lookAt(_la.copy(cp).add(_fw));
}

// ---------------------------------------------------------------- frame
const _fwd = new THREE.Vector3(), _tc = new THREE.Vector3();
function updateLOD() {
  const cp = camera.position;
  for (const c of treeMeshes) {
    const d = Math.hypot(c.cx - cp.x, c.cy - cp.y, c.cz - cp.z) - CH * 0.6;
    const hi = d < LOD_DIST;
    for (const m of c.hi) m.visible = hi; for (const m of c.lo) m.visible = !hi;
  }
}
function updateShadowCam() {
  camera.getWorldDirection(_fwd);
  const reach = clamp(camera.position.y - groundAt(camera.position.x, camera.position.z), 0, 200) * 0.6 + SH * 0.55;
  _fwd.y = 0; if (_fwd.lengthSq() < 1e-6) _fwd.set(1, 0, 0); _fwd.normalize();
  _tc.copy(camera.position).addScaledVector(_fwd, reach); _tc.y = hAt(_tc.x, _tc.z);
  const texel = (2 * SH) / sun.shadow.mapSize.x;
  _tc.x = Math.round(_tc.x / texel) * texel; _tc.z = Math.round(_tc.z / texel) * texel;
  sun.target.position.copy(_tc); sun.position.copy(_tc).addScaledVector(sunDir, 1500); sun.target.updateMatrixWorld();
}
const _rp = new THREE.Plane(), _cp4 = new THREE.Vector4(), _q4b = new THREE.Vector4(), _rl = new THREE.Vector3(), _rm = new THREE.Matrix4();
const _wn = new THREE.Vector3(0, 1, 0), _wpt = new THREE.Vector3();
const _bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
function renderReflection(R) {
  const cp = camera.position, Y = R.y, rc = R.cam;
  rc.position.set(cp.x, 2 * Y - cp.y, cp.z);
  _rm.extractRotation(camera.matrixWorld);
  _rl.set(0, 0, -1).applyMatrix4(_rm).add(cp); _rl.y = 2 * Y - _rl.y;
  rc.up.set(0, 1, 0).applyMatrix4(_rm); rc.up.y = -rc.up.y;
  rc.lookAt(_rl); rc.near = camera.near; rc.far = camera.far; rc.updateMatrixWorld();
  rc.projectionMatrix.copy(camera.projectionMatrix);
  R.mat.copy(_bias).multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);
  _wpt.set(0, Y, 0); _rp.setFromNormalAndCoplanarPoint(_wn, _wpt); _rp.applyMatrix4(rc.matrixWorldInverse);
  _cp4.set(_rp.normal.x, _rp.normal.y, _rp.normal.z, _rp.constant);
  const e = rc.projectionMatrix.elements;
  _q4b.set((Math.sign(_cp4.x) + e[8]) / e[0], (Math.sign(_cp4.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
  _cp4.multiplyScalar(2 / _cp4.dot(_q4b));
  e[2] = _cp4.x; e[6] = _cp4.y; e[10] = _cp4.z + 1 - 0.003; e[14] = _cp4.w;
  rc.projectionMatrixInverse.copy(rc.projectionMatrix).invert();
  skyMesh.position.copy(rc.position);
  for (const r of reflectors) if (r.mesh) r.mesh.visible = false;
  const dv = driftMesh.visible, mv = mistMesh.visible; driftMesh.visible = false;
  renderer.setRenderTarget(R.rt); renderer.render(scene, rc);
  for (const r of reflectors) if (r.mesh) r.mesh.visible = true; driftMesh.visible = dv; mistMesh.visible = mv;
}
const _sp = new THREE.Vector3(), _sd = new THREE.Vector3();
function updateSunScreen() {
  _sd.copy(sunDir).transformDirection(camera.matrixWorldInverse);
  if (_sd.z >= -0.02) { fogPass.uniforms.uSunVis.value = 0; return; }
  _sp.copy(sunDir).multiplyScalar(10000).add(camera.position).project(camera);
  fogPass.uniforms.uSunUv.value.set(_sp.x * 0.5 + 0.5, _sp.y * 0.5 + 0.5);
  const off = Math.max(Math.abs(_sp.x), Math.abs(_sp.y));
  fogPass.uniforms.uSunVis.value = clamp(1.6 - off * 0.6, 0, 1) * THREE.MathUtils.smoothstep(-_sd.z, 0.02, 0.25);
}
function renderFrame(t) {
  U.uTime.value = t; fogPass.uniforms.uTime.value = t; finishPass.uniforms.uTime.value = t;
  camera.updateMatrixWorld();
  updateLOD(); updateShadowCam();
  U.uSunView.value.copy(sunDir).transformDirection(camera.matrixWorldInverse);
  fogPass.uniforms.uProjInv.value.copy(camera.projectionMatrixInverse);
  fogPass.uniforms.uProj.value.copy(camera.projectionMatrix);
  fogPass.uniforms.uCamWorld.value.copy(camera.matrixWorld);
  fogPass.uniforms.uCamPos.value.copy(camera.position);
  updateSunScreen();
  renderer.shadowMap.needsUpdate = true;
  if (QT.refl > 0) {
    riverRefl.use.value = camera.position.y < 700 ? 1 : 0; if (riverRefl.use.value) renderReflection(riverRefl);
    poolRefl.use.value = camera.position.distanceTo(poolRefl.center) < 260 ? 1 : 0; if (poolRefl.use.value) renderReflection(poolRefl);
  }
  skyMesh.position.copy(camera.position);
  renderer.setRenderTarget(sceneRT); renderer.render(scene, camera); renderer.setRenderTarget(null);
  composer.render();
}

// ---------------------------------------------------------------- capture API + loop
function applyShot(name) { const s = SHOTS[name]; camera.position.set(...s.pos); camera.up.set(0, 1, 0); camera.lookAt(new THREE.Vector3(...s.look)); return s.t; }
window.__scene = {
  TOUR_LEN, SHOTS: Object.keys(SHOTS),
  renderAt(t) { tourCamera(t); renderFrame(t); return true; },
  renderShot(name) { const t = applyShot(name); renderFrame(t); return true; },
  renderPose(pos, look, t = 0) { camera.position.set(...pos); camera.up.set(0, 1, 0); camera.lookAt(new THREE.Vector3(...look)); renderFrame(t); return true; },
  info() { return { tier: TIER, broadleaf: nB, pines: nP, falls: falls.length, platforms: platforms.length, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, y1: Y1 }; },
  groundAt, hAt, falls: () => falls.map(f => [f.lip.x | 0, f.lip.y | 0, f.lip.z | 0, f.end.x | 0, f.end.y | 0, f.end.z | 0]),
};
loadEl.classList.add('done');
if (CLEAN) document.getElementById('ui').style.display = 'none';
setMode('tour');
window.__ready = true;
if (!CAPTURE) {
  let last = performance.now(), simT = 0, acc = 0, frames = 0;
  const fpsEl = document.getElementById('fps');
  renderer.setAnimationLoop(() => {
    const now = performance.now(); const dt = Math.min(0.1, (now - last) / 1000); last = now;
    simT += dt;
    if (mode === 'tour') { tourT += dt; if (tourT > TOUR_LEN + 6) tourT = 0; tourCamera(Math.min(tourT, TOUR_LEN)); lookOff.yaw *= 0.995; lookOff.pitch *= 0.995; } else freeUpdate(dt);
    renderFrame(simT);
    acc += dt; frames++;
    if (acc > 1.5) {
      const fps = frames / acc; fpsEl.textContent = fps.toFixed(0) + ' fps · ' + TIER + ' · ' + Math.round(renderScale * 100) + '%';
      if (fps < 28 && renderScale > 0.5) { renderScale = Math.max(0.5, renderScale * 0.85); LOD_DIST = Math.max(100, LOD_DIST * 0.9); setSizes(); }
      else if (fps > 55 && renderScale < 1) { renderScale = Math.min(1, renderScale * 1.1); setSizes(); }
      acc = 0; frames = 0;
    }
  });
}
