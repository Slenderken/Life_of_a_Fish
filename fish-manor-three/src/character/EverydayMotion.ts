import * as THREE from 'three';

// Layout coordinates of the existing chopping board and the spot beside it.
export const PREP_POSITION: [number, number, number] = [158, 18.41, 14];
export const PREP_BOARD: [number, number, number] = [140.5, 51, 24.5];
export const PREP_STEP_HEIGHT = 7;

export function mealLift(elapsed: number): number {
  const time = elapsed % 13.4;
  const sip = (start: number, lift: number, hold: number, lower: number) =>
    THREE.MathUtils.smoothstep(time, start, start + lift)
    * (1 - THREE.MathUtils.smoothstep(time, start + lift + hold, start + lift + hold + lower));
  return sip(0.8, 1.12, 0.72, 1.32) + sip(7.05, 1.24, 0.91, 1.47);
}

export function pageTurn(elapsed: number, duration: number): number {
  const cycle = elapsed % 22.2;
  const start = cycle < 11 ? 5.1 : 15.8;
  const length = 1.05;
  const timeLeftAtStart = duration - elapsed + cycle - start;
  if (timeLeftAtStart < length + 0.32 || cycle < start || cycle >= start + length) return 0;
  return (cycle - start) / length;
}

export function addSleepingEyes(model: THREE.Object3D, closure: { value: number }): THREE.Texture | null {
  // The resident's material is instance-specific because it has pose alpha.
  const skin = model.getObjectByName('Whale_rig_prototype002_1');
  if (!(skin instanceof THREE.SkinnedMesh) || !(skin.material instanceof THREE.MeshStandardMaterial)) return null;
  const material = skin.material;
  if (!material.map) return null;

  // Project the rehearsal's painted lids in bind space so UV seams never break the lash line.
  const texture = new THREE.TextureLoader().load('./textures/Whale_closed_eyes.webp');
  texture.colorSpace = THREE.SRGBColorSpace;
  const dioramaShader = material.onBeforeCompile;
  const dioramaKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    dioramaShader.call(material, shader, renderer);
    shader.uniforms.uSleepLids = { value: texture };
    shader.uniforms.uLidClosure = closure;
    shader.vertexShader = 'uniform float uLidClosure;\nvarying vec3 vSleepFace;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
       // Invert the exported Whale.glb bind placement to recover the original face projection.
       vec3 bindPoint = position - vec3(145.1797, 67.2195, -187.9756);
       vSleepFace = vec3(
         dot(bindPoint.xy, vec2(-0.57352, 0.81919)),
         dot(bindPoint.xy, vec2(0.81919, 0.57352)),
         -bindPoint.z
       ) / 50.20795;
       if (uLidClosure > 0.0 && vSleepFace.x > 0.074) {
         // Match the original sleep shape key over the sculpted open-eye relief.
         float side = abs(vSleepFace.z);
         float height = vSleepFace.y - 0.741;
         float cheek = 0.149 - 2.57 * side * side + 0.13 * height - 0.62 * height * height;
         float radius = length(vec2((side - 0.09) / 0.07776, (vSleepFace.y - 0.746) / 0.0594));
         float soften = (1.0 - smoothstep(0.77, 1.19, radius)) * smoothstep(0.074, 0.095, vSleepFace.x)
           * (1.0 - smoothstep(0.028, 0.048, vSleepFace.x - cheek));
         transformed += vec3(-0.57352, 0.81919, 0.0)
           * (50.20795 * 0.94 * uLidClosure * soften * (cheek - vSleepFace.x));
       }`
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
       if (uLidClosure > 0.0 && vSleepFace.x > 0.074) {
         vec2 faceUV = vec2(0.5) + vec2(-vSleepFace.z, vSleepFace.y - 0.775) / 0.62;
         vec4 lids = texture2D(uSleepLids, faceUV);
         float front = smoothstep(0.074, 0.091, vSleepFace.x);
         diffuseColor.rgb = mix(diffuseColor.rgb, lids.rgb * diffuse, lids.a * uLidClosure * front);
       }`
    );
    shader.fragmentShader = 'varying vec3 vSleepFace;\nuniform sampler2D uSleepLids;\nuniform float uLidClosure;\n'
      + shader.fragmentShader;
  };
  material.customProgramCacheKey = () => dioramaKey + '-sleep-lids';
  return texture;
}
