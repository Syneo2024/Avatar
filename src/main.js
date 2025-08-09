// Avatar IA — mirada estable, parpadeo, boca, idle (sin drift), gestos procedurales, mic/voz, OpenAI + debug
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/* ================= AJUSTES ================= */
// Inversión (cambia a -1 si algo va al revés)
const HEAD_YAW_SIGN   =  1;   // izq/der cabeza
const HEAD_PITCH_SIGN = -1;   // arriba/abajo cabeza
const EYES_YAW_SIGN   =  1;   // izq/der ojos
const EYES_PITCH_SIGN =  1;   // ✅ tu ajuste

// Ganancias mirada
const LOOK_DIST  = 0.9;
const H_GAIN     = 0.9;
const V_GAIN     = 0.6;
const EYES_GAIN  = 1.2;

// Límites (radianes)
const MAX_YAW   = 0.35;
const MAX_PITCH = 0.25;
const MAX_EYE   = 0.30;

// Idle corporal (intensidades) — más pequeñas y seguras
const IDLE = {
  breath: 0.02,    // respiración columna
  hipsZ:  0.015,   // sway caderas (roll)
  hipsY:  0.010,   // sway caderas (yaw)
  shldr:  0.020,   // contrabalanceo hombros
  arm:    0.025,   // balanceo brazos
  fore:   0.015,   // antebrazos
  hand:   0.015,   // manos
  leg:    0.012    // cambio de peso piernas
};

// Debug visual de huesos
const SHOW_BONE_MARKERS = false; // false para ocultar esferas
const BONE_MARKER_SIZE = 0.012;

/* ================ UTILES UI ================ */
const $ = id => document.getElementById(id);
const addMsg = (role, text) => {
  const d = document.createElement('div');
  d.className = role === 'user' ? 'user' : 'bot';
  d.textContent = (role === 'user' ? '🧑: ' : '🤖: ') + text;
  const log = $('log'); log.appendChild(d); log.scrollTop = log.scrollHeight;
};
const log = t => addMsg('bot', t);

/* ================ ESCENA =================== */
const app = document.getElementById('app');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1117);

const camera = new THREE.PerspectiveCamera(45, innerWidth/innerHeight, 0.1, 200);
camera.position.set(0, 1.6, 3);

const renderer = new THREE.WebGLRenderer({ antialias:true });
renderer.outputEncoding = THREE.sRGBEncoding;
renderer.setSize(innerWidth, innerHeight);
app.appendChild(renderer.domElement);

scene.add(new THREE.AmbientLight(0xffffff, .6));
const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(2,5,3); scene.add(key);

const floor = new THREE.Mesh(new THREE.PlaneGeometry(20,20), new THREE.MeshStandardMaterial({ color:0x111827, roughness:1 }));
floor.rotation.x = -Math.PI/2; scene.add(floor);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor=.08;
controls.enablePan=false; controls.minDistance=1; controls.maxDistance=8;

/* ================ CARGA AVATAR ============== */
let model, mixer, actions={}, current;

// Huesos (según tu lista)
let Hips, Spine, Spine1, Spine2, Neck, Head;
let LeftShoulder, RightShoulder, LeftArm, RightArm, LeftForeArm, RightForeArm, LeftHand, RightHand;
let LeftUpLeg, RightUpLeg, LeftLeg, RightLeg;
let LeftEye, RightEye, Jaw;

let mouthMT=null, blinkL=null, blinkR=null;  // {mesh,index}
let headRestLocal=null;                       // quat base de cabeza/cuello

// Pose base por hueso (Euler) + offsets idle/gesto
const baseRot = new Map();   // bone -> Euler (clonado al cargar)
const idleOff = new Map();   // bone -> {x,y,z} offsets idle (se recalculan cada frame)
const tweenOff = new Map();  // bone -> {x,y,z} offsets de gestos (animados)

// marcadores de huesos (debug)
let boneMarkers = []; // [{bone, mesh}]

// mouse
const mouse = new THREE.Vector2(0,0);
addEventListener('mousemove', (e)=>{
  mouse.x = (e.clientX/innerWidth)*2 - 1;
  mouse.y = -(e.clientY/innerHeight)*2 + 1;
});

const loader = new GLTFLoader();
loader.load('/avatar.glb', (gltf)=>{
  model = gltf.scene;
  model.traverse(o=>{ if(o.isMesh){ o.castShadow=true; o.receiveShadow=true; }});
  model.scale.set(1,1,1);
  scene.add(model);

  // Apoya al piso + encuadra
  const box = new THREE.Box3().setFromObject(model);
  model.position.y -= box.min.y;
  frameObject(model, 1.35);

  // Animaciones (si existen)
  mixer = new THREE.AnimationMixer(model);
  gltf.animations.forEach(c => actions[c.name] = mixer.clipAction(c));
  if (actions['Idle']) play('Idle'); else if (gltf.animations.length) play(gltf.animations[0].name);

  // Mapear huesos por nombre exacto
  const by = (n)=>model.getObjectByName(n);
  Hips = by('Hips');
  Spine = by('Spine'); Spine1 = by('Spine1'); Spine2 = by('Spine2');
  Neck = by('Neck');   Head   = by('Head');
  LeftEye  = by('LeftEye');  RightEye = by('RightEye');
  Jaw      = by('Jaw');

  LeftShoulder = by('LeftShoulder'); RightShoulder = by('RightShoulder');
  LeftArm = by('LeftArm'); RightArm = by('RightArm');
  LeftForeArm = by('LeftForeArm'); RightForeArm = by('RightForeArm');
  LeftHand = by('LeftHand'); RightHand = by('RightHand');

  LeftUpLeg = by('LeftUpLeg'); RightUpLeg = by('RightUpLeg');
  LeftLeg = by('LeftLeg'); RightLeg = by('RightLeg');

  // Guardar rotación base de todos los huesos
  model.traverse(o=>{
    if (o.isBone){
      baseRot.set(o, o.rotation.clone()); // Euler base
    }
  });

  // Morphs: boca + párpados (reset)
  model.traverse(o=>{
    if (!o.isMesh || !o.morphTargetDictionary) return;
    const dict = o.morphTargetDictionary;

    if (!mouthMT) {
      const kMouth = Object.keys(dict).find(k => /mouthopen|viseme_aa|aa|jawopen/i.test(k));
      if (kMouth) mouthMT = { mesh:o, index: dict[kMouth] };
    }
    const kBlinkL = Object.keys(dict).find(k => /(eyeblink_left|eyeBlinkLeft|blink_l|blinkleft|eyesclosed_l)/i.test(k));
    const kBlinkR = Object.keys(dict).find(k => /(eyeblink_right|eyeBlinkRight|blink_r|blinkright|eyesclosed_r)/i.test(k));
    if (!blinkL && kBlinkL) blinkL = { mesh:o, index: dict[kBlinkL] };
    if (!blinkR && kBlinkR) blinkR = { mesh:o, index: dict[kBlinkR] };

    Object.entries(dict).forEach(([name, idx])=>{
      if (/blink|close/i.test(name)) o.morphTargetInfluences[idx] = 0;
    });
  });

  const headRef = Neck || Head;
  if (headRef) headRestLocal = headRef.quaternion.clone();

  // LOG huesos
  console.group("Lista de huesos");
  model.traverse(o => { if (o.isBone) console.log(o.name); });
  console.groupEnd();

  // Marcadores visuales
  if (SHOW_BONE_MARKERS) {
    const geo = new THREE.SphereGeometry(BONE_MARKER_SIZE, 8, 8);
    const mat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    model.traverse(o=>{
      if (!o.isBone) return;
      const m = new THREE.Mesh(geo, mat.clone());
      scene.add(m);
      boneMarkers.push({ bone:o, mesh:m });
    });
  }

  log(`✅ Avatar listo. Ref=${headRef?.name||'—'} eyeL=${LeftEye?.name||'—'} eyeR=${RightEye?.name||'—'} jaw=${Jaw?.name||'—'} MT=${mouthMT?'sí':'no'} BL=${!!blinkL} BR=${!!blinkR}`);
}, undefined, (err)=>{ log('❌ Error cargando /avatar.glb'); console.error(err); });

/* ================ ENCUADRAR ================= */
function frameObject(object, fitOffset=1.25){
  const box = new THREE.Box3().setFromObject(object);
  const size = box.getSize(new THREE.Vector3()).length();
  const center = box.getCenter(new THREE.Vector3());
  object.position.y -= box.min.y;

  const half=size*.5, halfFovY=THREE.MathUtils.degToRad(camera.fov*.5);
  const dist = half/Math.tan(halfFovY)*fitOffset;

  const dir = new THREE.Vector3().subVectors(camera.position, controls.target).normalize();
  camera.position.copy(dir.multiplyScalar(dist).add(center));

  camera.near=size/100; camera.far=size*100; camera.updateProjectionMatrix();
  controls.target.copy(center); controls.update();
}
addEventListener('dblclick', ()=>{ if(model) frameObject(model,1.35); });

/* ============== MIRADA (alrededor cabeza) ============= */
function computeLookTargetAround(refPos, gains){
  const fwd = camera.getWorldDirection(new THREE.Vector3()).normalize();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0,1,0)).normalize().negate();
  const up = new THREE.Vector3().crossVectors(right, fwd).normalize();

  const x = mouse.x * gains.h;
  const y = mouse.y * gains.v;

  return new THREE.Vector3()
    .copy(refPos)
    .add(fwd.multiplyScalar(gains.d))
    .add(right.multiplyScalar(x))
    .add(up.multiplyScalar(y));
}
function worldToLocalQuat(worldQuat, bone){
  const parentWQ = bone.parent?.getWorldQuaternion(new THREE.Quaternion()) || new THREE.Quaternion();
  const parentWQInv = parentWQ.clone().invert();
  return parentWQInv.multiply(worldQuat);
}
function clampNoRoll(localQuat, maxYaw, maxPitch){
  const e = new THREE.Euler().setFromQuaternion(localQuat, 'YXZ');
  e.z = 0;
  e.y = THREE.MathUtils.clamp(e.y, -maxYaw,   maxYaw);
  e.x = THREE.MathUtils.clamp(e.x, -maxPitch, maxPitch);
  return new THREE.Quaternion().setFromEuler(e);
}
function updateHeadLook(){
  const headRef = Neck || Head;
  if (!model || !headRef) return;

  const refPos = new THREE.Vector3(); headRef.getWorldPosition(refPos);
  const target = computeLookTargetAround(refPos, {
    d: LOOK_DIST,
    h: H_GAIN * HEAD_YAW_SIGN,
    v: V_GAIN * HEAD_PITCH_SIGN
  });

  const worldQuat = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(refPos, target, new THREE.Vector3(0,1,0))
  );
  let localQuat = worldToLocalQuat(worldQuat, headRef);
  localQuat = clampNoRoll(localQuat, MAX_YAW, MAX_PITCH);

  const base = headRestLocal || headRef.quaternion;
  const targetLocal = base.clone().slerp(localQuat, 0.7);
  headRef.quaternion.slerp(targetLocal, 0.25);
}
function updateEyesLook(){
  if (!LeftEye || !RightEye) return;

  [LeftEye, RightEye].forEach(eye=>{
    const p = new THREE.Vector3(); eye.getWorldPosition(p);
    const target = computeLookTargetAround(p, {
      d: LOOK_DIST * 0.6,
      h: EYES_GAIN * EYES_YAW_SIGN,
      v: EYES_GAIN * EYES_PITCH_SIGN
    });
    const worldQuat = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().lookAt(p, target, new THREE.Vector3(0,1,0))
    );
    let localQuat = worldToLocalQuat(worldQuat, eye);
    localQuat = clampNoRoll(localQuat, MAX_EYE, MAX_EYE);

    const rest = eye.quaternion.clone();
    const blended = rest.slerp(localQuat, 0.8);
    eye.quaternion.slerp(blended, 0.35);
  });
}

/* ============== BOCA / PARPADEO / VOZ ============== */
let talking=false;
function startTalking(){ talking=true; }
function stopTalking(){
  talking=false;
  if (Jaw)     Jaw.rotation.x = 0;
  if (mouthMT) mouthMT.mesh.morphTargetInfluences[mouthMT.index]=0;
}
let nextBlinkAt = 0;
function updateBlink(time){
  if (!blinkL && !blinkR) return;
  if (time < nextBlinkAt) return;
  const dur = 0.12;
  const phase = (time - nextBlinkAt) / dur;
  const v = phase < 0 ? 0 : phase < 0.5 ? phase*2 : (phase<1 ? (1-(phase-0.5)*2) : 0);
  const setBlink = (b, val)=>{ if(b) b.mesh.morphTargetInfluences[b.index] = val; };
  setBlink(blinkL, v); setBlink(blinkR, v);
  if (phase >= 1) nextBlinkAt = time + 2 + Math.random()*4;
}

/* ============== IDLE CORPORAL SIN DERIVA ============== */
const drivenBones = ()=>[
  Hips, Spine, Spine1, Spine2, LeftShoulder, RightShoulder, LeftArm, RightArm,
  LeftForeArm, RightForeArm, LeftHand, RightHand, LeftUpLeg, RightUpLeg
].filter(Boolean);

// helper: aplica base + idle + tween (sumando ejes)
function applyRot(bone){
  const base = baseRot.get(bone) || bone.rotation; // Euler
  const io = idleOff.get(bone) || {x:0,y:0,z:0};
  const to = tweenOff.get(bone) || {x:0,y:0,z:0};
  bone.rotation.set(
    base.x + io.x + to.x,
    base.y + io.y + to.y,
    base.z + io.z + to.z,
    'XYZ'
  );
}

function computeIdle(time){
  // reset offsets
  drivenBones().forEach(b=> idleOff.set(b, {x:0,y:0,z:0}));

  const b = Math.sin(time * 1.2);
  if (Spine)  idleOff.set(Spine,  {x: b * IDLE.breath, y:0, z:0});
  if (Spine1) idleOff.set(Spine1, {x: b * IDLE.breath * 0.7, y:0, z:0});
  if (Spine2) idleOff.set(Spine2, {x: b * IDLE.breath * 0.5, y:0, z:0});

  const s = Math.sin(time * 0.8);
  if (Hips)   idleOff.set(Hips,   {x:0, y: Math.sin(time*0.4)*IDLE.hipsY, z: Math.sin(time*0.6)*IDLE.hipsZ});

  if (LeftShoulder)  idleOff.set(LeftShoulder,  {x:0, y:0, z: -s * IDLE.shldr});
  if (RightShoulder) idleOff.set(RightShoulder, {x:0, y:0, z:  s * IDLE.shldr});

  if (LeftArm)  idleOff.set(LeftArm,  {x: Math.sin(time*0.9) * IDLE.arm, y:0, z:0});
  if (RightArm) idleOff.set(RightArm, {x: Math.sin(time*0.9 + Math.PI) * IDLE.arm, y:0, z:0});

  if (LeftForeArm)  idleOff.set(LeftForeArm,  {x: Math.sin(time*1.1 + 0.4) * IDLE.fore, y:0, z:0});
  if (RightForeArm) idleOff.set(RightForeArm, {x: Math.sin(time*1.1 + Math.PI + 0.4) * IDLE.fore, y:0, z:0});

  if (LeftHand)  idleOff.set(LeftHand,  {x:0, y:0, z: Math.sin(time*1.3) * IDLE.hand});
  if (RightHand) idleOff.set(RightHand, {x:0, y:0, z:-Math.sin(time*1.3) * IDLE.hand});

  if (LeftUpLeg)  idleOff.set(LeftUpLeg,  {x:0, y:0, z:  s * IDLE.leg});
  if (RightUpLeg) idleOff.set(RightUpLeg, {x:0, y:0, z: -s * IDLE.leg});
}

/* ============== GESTOS PROCEDURALES (sumados) ============== */
const tweens = [];
function addTween({bone, to, dur=0.35, ease=(t)=>t, hold=0, backTo=null}){
  const start = performance.now();
  const from = {...(tweenOff.get(bone) || {x:0,y:0,z:0})}; // partimos desde offset actual
  tweens.push({bone, from, to, dur, ease, hold, backTo, phase:'go', start});
}
function updateTweens(){
  const now = performance.now();
  for (let i=tweens.length-1; i>=0; i--){
    const tw = tweens[i];
    let t = (now - tw.start) / (tw.dur*1000);
    if (tw.phase==='hold'){
      if (now >= tw.start){ // fin del hold
        if (tw.backTo){ tw.phase='back'; tw.start=now; tw.from={...tw.to}; tw.to=tw.backTo; continue; }
        else { tweens.splice(i,1); continue; }
      } else { continue; }
    }
    t = Math.min(1, Math.max(0,t));
    const k = tw.ease(t);

    const cur = {x:0,y:0,z:0};
    cur.x = tw.from.x + (tw.to.x - tw.from.x)*k;
    cur.y = tw.from.y + (tw.to.y - tw.from.y)*k;
    cur.z = tw.from.z + (tw.to.z - tw.from.z)*k;
    tweenOff.set(tw.bone, cur);

    if (t>=1){
      if (tw.hold>0){ tw.phase='hold'; tw.start = now + tw.hold*1000; }
      else if (tw.backTo){ tw.phase='back'; tw.start=now; tw.from={...tw.to}; tw.to=tw.backTo; }
      else { tweens.splice(i,1); }
    }
  }
}
// Resetea todos los offsets de gestos (para STOP)
function clearTweens(){
  tweens.length = 0;
  tweenOff.clear();
}

// Gestos:
function gestureWave(){
  if (!RightArm || !RightForeArm || !RightHand) { log('ℹ️ No se hallaron huesos para saludar.'); return; }
  const baseA = {x:0,y:0,z:0}, baseF={x:0,y:0,z:0}, baseH={x:0,y:0,z:0};
  addTween({ bone: RightArm,    to: {x:-0.8, y: 0.2, z:0},  dur:0.35, backTo: baseA });
  addTween({ bone: RightForeArm,to: {x:-0.2, y: 0.0, z:0},  dur:0.35, backTo: baseF });
  const swings = [0.6, -0.6, 0.6, -0.3, 0.0];
  let delay=0.35;
  swings.forEach(val=>{
    setTimeout(()=> addTween({bone: RightHand, to:{x:0,y:0,z:val}, dur:0.18, backTo: baseH}), delay*1000);
    delay += 0.18;
  });
}
function gesturePoint(side='L'){
  const isL = side==='L';
  const Arm = isL? LeftArm: RightArm;
  const Fore = isL? LeftForeArm: RightForeArm;
  const Hand = isL? LeftHand: RightHand;
  if (!Arm || !Fore || !Hand){ log('ℹ️ No se hallaron huesos para señalar.'); return; }
  addTween({ bone: Arm,  to:{x:-0.25, y: isL?-0.7:0.7, z: isL?0.15:-0.15}, dur:0.35, backTo:{x:0,y:0,z:0}});
  addTween({ bone: Fore, to:{x:-0.15, y:0, z:0}, dur:0.35, backTo:{x:0,y:0,z:0}});
  addTween({ bone: Hand, to:{x:0, y:0, z:isL?0.25:-0.25}, dur:0.35, backTo:{x:0,y:0,z:0}});
}

/* ============== MIC + OPENAI ============== */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec=null, inputMode='mic';
if (SR){
  rec = new SR(); rec.lang='es-ES'; rec.continuous=false; rec.interimResults=false;
  rec.onresult = async (e)=>{
    const t = e.results[0][0].transcript;
    addMsg('user', t);
    const r = await askOpenAI(t);
    addMsg('bot', r); speak(r);
  };
  rec.onerror = e=> addMsg('bot','🎤 Error mic: '+e.error);
  rec.onend = ()=> setListen(false);
} else {
  inputMode='text'; $('btnTipo').textContent='Entrada: Texto';
  log('⚠️ STT no disponible; usaré el modo Texto.');
}

const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const OPENAI_MODEL = 'gpt-3.5-turbo';
let keyCache=null;
async function askOpenAI(message){
  try{
    if (!keyCache){ keyCache = prompt('Pega tu OpenAI API key (temporal):'); if(!keyCache) return 'No tengo clave para consultar el servicio.'; }
    const r = await fetch(OPENAI_ENDPOINT,{
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':`Bearer ${keyCache}`},
      body: JSON.stringify({
        model: OPENAI_MODEL,
        messages: [
          { role:'system', content:'Eres un asistente amable y conciso. Responde en español.' },
          { role:'user', content: message }
        ]
      })
    });
    const data = await r.json();
    if (!r.ok){ console.error(data); return data.error?.message || 'Error en OpenAI.'; }
    return data.choices?.[0]?.message?.content || 'Sin respuesta.';
  }catch(e){ console.error(e); return 'Error de red.'; }
}

async function speak(text){
  if (!('speechSynthesis' in window)) { log('⚠️ Tu navegador no soporta voz.'); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang='es-ES'; u.rate=1; u.pitch=1;
  let resume = setInterval(()=>speechSynthesis.resume(), 100);
  u.onstart = ()=>{ clearInterval(resume); startTalking(); };
  u.onend   = ()=>{ clearInterval(resume); stopTalking(); };
  u.onerror = ()=>{ clearInterval(resume); stopTalking(); };
  speechSynthesis.speak(u);
}

/* ============== BOTONES =================== */
function setListen(b){ const el=$('btnListen'); if(el) el.textContent = b?'⏺ Escuchando...':'Escuchar 🎤'; }
$('btnIdle').onclick   = ()=> { log('ℹ️ Idle procedural activo (base + offsets).'); };
$('btnWave').onclick   = ()=> { if(actions['Wave']) play('Wave'); else gestureWave(); };
$('btnPointL').onclick = ()=> { if(actions['Point_L']) play('Point_L'); else gesturePoint('L'); };
$('btnPointR').onclick = ()=> { if(actions['Point_R']) play('Point_R'); else gesturePoint('R'); };
$('btnTalk').onclick   = async ()=>{ const t='Hola, soy tu asistente. ¿En qué puedo ayudarte?'; addMsg('bot', t); speak(t); };
$('btnListen').onclick = async ()=>{
  if (inputMode==='mic'){
    if (!rec){ addMsg('bot','⚠️ Sin micrófono. Cambia a Texto.'); return; }
    try{ setListen(true); rec.start(); }catch{ setListen(false); }
  } else {
    const q = prompt('Escribe tu pregunta:'); if(!q) return;
    addMsg('user', q); const r = await askOpenAI(q); addMsg('bot', r); speak(r);
  }
};
$('btnTipo').onclick = ()=>{ inputMode = inputMode==='mic'?'text':'mic'; $('btnTipo').textContent = `Entrada: ${inputMode==='mic'?'Mic':'Texto'}`; };
$('btnStop').onclick = ()=>{ if(current) current.stop(); speechSynthesis.cancel(); stopTalking(); clearTweens(); };

/* ============== ANIMACIONES ================ */
function play(name){
  if (!actions[name]){ addMsg('bot',`ℹ️ Animación "${name}" no encontrada (uso gesto procedural).`); return; }
  if (current && current!==actions[name]) current.fadeOut(.2);
  current = actions[name]; current.reset().fadeIn(.2).play();
}

/* ============== LOOP ======================= */
const clock = new THREE.Clock();
function loop(){
  const dt = clock.getDelta();
  const t  = clock.elapsedTime;

  if (mixer) mixer.update(dt);

  // Recalcular offsets de idle y aplicarlos
  computeIdle(t);

  // Aplicar rotación final = base + idle + tween
  drivenBones().forEach(applyRot);

  // Mirada + parpadeo
  updateHeadLook();
  updateEyesLook();
  updateBlink(t);

  // Boca
  if (talking){
    const k = (Math.sin(Date.now()*0.03)*.5 + .5);
    if (mouthMT) mouthMT.mesh.morphTargetInfluences[mouthMT.index] = k*0.9;
    else if (Jaw) Jaw.rotation.x = k*0.18;
  }

  // Tweens (gestos procedurales)
  updateTweens();

  // Marcadores de huesos
  if (SHOW_BONE_MARKERS && boneMarkers.length){
    boneMarkers.forEach(({bone, mesh})=>{
      bone.getWorldPosition(mesh.position);
    });
  }

  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
loop();

addEventListener('resize', ()=>{
  camera.aspect = innerWidth/innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
