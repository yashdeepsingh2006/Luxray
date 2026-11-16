'use client';

import { useEffect, useRef } from 'react';

// Helper: parse hex color into [r, g, b] in 0..1
function hexToRgb(hex) {
  if (!hex) return [1, 1, 1];
  let h = hex.replace('#', '');
  if (h.length === 3) {
    h = h.split('').map((c) => c + c).join('');
  }
  const num = parseInt(h, 16);
  return [
    ((num >> 16) & 255) / 255,
    ((num >> 8) & 255) / 255,
    (num & 255) / 255
  ];
}

const VERTEX_SHADER = `#version 300 es
in vec2 position;
out vec2 vUv;
void main() {
  vUv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uCoreColor;
uniform float uScale;
uniform float uDetail;
uniform float uGlow;
uniform float uThickness;
uniform float uHaze;
uniform float uSwirl;
uniform float uTurbulence;
uniform float uBrightness;
uniform float uGrain;
uniform float uOpacity;
uniform float uDrift;
uniform vec2 uMouse;
uniform float uMouseStrength;
uniform float uMouseActive;
uniform vec2 uFlareOrigin;
uniform float uFlareTime;
uniform float uIntro;
uniform float uLightMode;

// Pseudo-random hash
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// 2D Simplex/Perlin-like smooth noise
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Caustic plasma domain warping function
float plasmaPattern(vec2 p, float t) {
  float v = 0.0;
  float amp = 1.0;
  float freq = 1.0;
  
  for (int i = 0; i < 5; i++) {
    if (float(i) >= uDetail) break;
    
    vec2 offset = vec2(
      sin(t * 0.4 * freq + p.y * 1.2),
      cos(t * 0.5 * freq + p.x * 1.2)
    ) * uTurbulence;
    
    vec2 q = p * freq + offset;
    float n = sin(q.x * 2.1 + sin(q.y * 2.3 + t)) * cos(q.y * 2.2 + cos(q.x * 2.0 - t));
    v += abs(n) * amp;
    
    freq *= 1.85;
    amp *= 0.55;
  }
  return v;
}

void main() {
  vec2 st = (gl_FragCoord.xy * 2.0 - uResolution.xy) / min(uResolution.x, uResolution.y);
  
  // Aspect ratio coordinates
  float t = uTime;
  
  // Drift current
  st += vec2(uDrift * t * 0.12, uDrift * t * 0.06);
  
  // Swirl transformation
  float r = length(st);
  float angle = atan(st.y, st.x) + (uSwirl * exp(-r * 1.2) * sin(t * 0.35));
  vec2 p = vec2(cos(angle), sin(angle)) * r * (uScale * 0.6);
  
  // Interactive mouse displacement
  if (uMouseActive > 0.5) {
    vec2 mouseNorm = (uMouse * 2.0 - uResolution.xy) / min(uResolution.x, uResolution.y);
    vec2 diff = p - mouseNorm * (uScale * 0.6);
    float dMouse = length(diff);
    float influence = exp(-dMouse * 2.0) * uMouseStrength;
    p += normalize(diff + 0.001) * influence;
  }
  
  // Click flare shockwave
  if (uFlareTime > 0.0 && uFlareTime < 2.5) {
    vec2 flareNorm = (uFlareOrigin * 2.0 - uResolution.xy) / min(uResolution.x, uResolution.y);
    float dFlare = length(p - flareNorm * (uScale * 0.6));
    float waveDist = uFlareTime * 3.5;
    float shock = sin((dFlare - waveDist) * 12.0) * exp(-abs(dFlare - waveDist) * 3.0) * exp(-uFlareTime * 1.2);
    p += normalize(p - flareNorm * (uScale * 0.6) + 0.001) * shock * 0.35;
  }
  
  // Compute caustic plasma field
  float field = plasmaPattern(p, t);
  
  // Caustic filaments: thin, intense white-hot cores surrounded by glowing plasma halo
  float coreDist = abs(field - 0.95);
  float coreIntensity = exp(-coreDist * (16.0 / max(0.2, uThickness))) * (uGlow * 1.2);
  float haloIntensity = exp(-coreDist * (4.5 / max(0.2, uThickness))) * (uHaze * 1.4);
  
  // Intro boot flare bloom
  if (uIntro < 1.0) {
    float bootBloom = (1.0 - uIntro) * 2.5;
    coreIntensity += bootBloom;
    haloIntensity += bootBloom * 0.6;
  }
  
  // Plasma color gradient
  float colorMix = clamp(noise(p * 0.5 + t * 0.1), 0.0, 1.0);
  vec3 filamentColor = mix(uColorA, uColorB, colorMix);
  
  // Final light blending
  vec3 finalColor = mix(vec3(0.005, 0.012, 0.02), uColorA * 0.05, 0.5); // Deep dark abyss attuned to primary hue
  finalColor += filamentColor * haloIntensity;
  finalColor = mix(finalColor, uCoreColor, clamp(coreIntensity, 0.0, 1.0));
  
  // Global exposure & brightness
  finalColor *= uBrightness;
  
  // Invert for lightMode if enabled
  if (uLightMode > 0.5) {
    finalColor = vec3(1.0) - finalColor;
  }
  
  // Organic grain dither to prevent 8-bit banding
  if (uGrain > 0.0) {
    float g = (hash(gl_FragCoord.xy + fract(t)) - 0.5) * uGrain;
    finalColor += g;
  }
  
  fragColor = vec4(clamp(finalColor, 0.0, 1.0), uOpacity);
}`;

export default function MoltenMetal({
  colors = ['#5227FF', '#FF9FFC'],
  coreColor = '#FFFFFF',
  speed = 0.35,
  scale = 4,
  detail = 3,
  glow = 1.6,
  thickness = 1,
  haze = 0.75,
  mouseInteraction = true,
  flareOnClick = true,
  lightMode = false,
  swirl = 1,
  turbulence = 0.2,
  brightness = 1.3,
  colorMode = 'molten',
  rotation = 0,
  offsetX = 0,
  offsetY = 0,
  grain = 0.05,
  opacity = 1,
  drift = 0.3,
  intro = true,
  mouseStrength = 0.5,
  paused = false,
  className = '',
  style
}) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const stateRef = useRef({
    time: 0,
    introProgress: intro ? 0 : 1,
    mouse: [0, 0],
    mouseActive: false,
    flareOrigin: [0, 0],
    flareTime: 999.0
  });

  const propsRef = useRef({
    colors,
    coreColor,
    speed,
    scale,
    detail,
    glow,
    thickness,
    haze,
    mouseInteraction,
    flareOnClick,
    lightMode,
    swirl,
    turbulence,
    brightness,
    colorMode,
    rotation,
    offsetX,
    offsetY,
    grain,
    opacity,
    drift,
    mouseStrength,
    paused
  });

  useEffect(() => {
    propsRef.current = {
      colors,
      coreColor,
      speed,
      scale,
      detail,
      glow,
      thickness,
      haze,
      mouseInteraction,
      flareOnClick,
      lightMode,
      swirl,
      turbulence,
      brightness,
      colorMode,
      rotation,
      offsetX,
      offsetY,
      grain,
      opacity,
      drift,
      mouseStrength,
      paused
    };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance'
    });

    if (!gl) return;

    // Compile shaders
    const createShader = (type, src) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      return shader;
    };

    const vert = createShader(gl.VERTEX_SHADER, VERTEX_SHADER);
    const frag = createShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);

    const program = gl.createProgram();
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);

    gl.useProgram(program);

    // Quad geometry covering full screen
    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]);
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

    const posAttr = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(posAttr);
    gl.vertexAttribPointer(posAttr, 2, gl.FLOAT, false, 0, 0);

    // Uniform locations
    const uRes = gl.getUniformLocation(program, 'uResolution');
    const uTimeLoc = gl.getUniformLocation(program, 'uTime');
    const uColA = gl.getUniformLocation(program, 'uColorA');
    const uColB = gl.getUniformLocation(program, 'uColorB');
    const uCoreCol = gl.getUniformLocation(program, 'uCoreColor');
    const uScaleLoc = gl.getUniformLocation(program, 'uScale');
    const uDetailLoc = gl.getUniformLocation(program, 'uDetail');
    const uGlowLoc = gl.getUniformLocation(program, 'uGlow');
    const uThickLoc = gl.getUniformLocation(program, 'uThickness');
    const uHazeLoc = gl.getUniformLocation(program, 'uHaze');
    const uSwirlLoc = gl.getUniformLocation(program, 'uSwirl');
    const uTurbLoc = gl.getUniformLocation(program, 'uTurbulence');
    const uBrightLoc = gl.getUniformLocation(program, 'uBrightness');
    const uGrainLoc = gl.getUniformLocation(program, 'uGrain');
    const uOpacityLoc = gl.getUniformLocation(program, 'uOpacity');
    const uDriftLoc = gl.getUniformLocation(program, 'uDrift');
    const uMouseLoc = gl.getUniformLocation(program, 'uMouse');
    const uMouseStrLoc = gl.getUniformLocation(program, 'uMouseStrength');
    const uMouseActLoc = gl.getUniformLocation(program, 'uMouseActive');
    const uFlareOrigLoc = gl.getUniformLocation(program, 'uFlareOrigin');
    const uFlareTimeLoc = gl.getUniformLocation(program, 'uFlareTime');
    const uIntroLoc = gl.getUniformLocation(program, 'uIntro');
    const uLightModeLoc = gl.getUniformLocation(program, 'uLightMode');

    let rafId;
    let lastTime = performance.now();
    let width = 0;
    let height = 0;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (width !== w || height !== h) {
        width = w;
        height = h;
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };

    const ro = new ResizeObserver(resize);
    ro.observe(container);
    resize();

    // Event handlers
    const onPointerMove = (e) => {
      if (!propsRef.current.mouseInteraction) return;
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      stateRef.current.mouse = [
        (e.clientX - rect.left) * dpr,
        (rect.height - (e.clientY - rect.top)) * dpr
      ];
      stateRef.current.mouseActive = true;
    };

    const onPointerLeave = () => {
      stateRef.current.mouseActive = false;
    };

    const onPointerDown = (e) => {
      if (!propsRef.current.flareOnClick) return;
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      stateRef.current.flareOrigin = [
        (e.clientX - rect.left) * dpr,
        (rect.height - (e.clientY - rect.top)) * dpr
      ];
      stateRef.current.flareTime = 0.0;
    };

    container.addEventListener('pointermove', onPointerMove, { passive: true });
    container.addEventListener('pointerleave', onPointerLeave, { passive: true });
    container.addEventListener('pointerdown', onPointerDown, { passive: true });

    // Render loop
    const render = (now) => {
      const delta = Math.min((now - lastTime) / 1000, 0.1);
      lastTime = now;

      const p = propsRef.current;
      const s = stateRef.current;

      if (!p.paused) {
        s.time += delta * p.speed;
        if (s.introProgress < 1.0) {
          s.introProgress = Math.min(1.0, s.introProgress + delta * 0.9);
        }
        if (s.flareTime < 10.0) {
          s.flareTime += delta * 1.5;
        }
      }

      gl.useProgram(program);
      gl.bindVertexArray(vao);

      // Pass uniforms
      gl.uniform2f(uRes, width, height);
      gl.uniform1f(uTimeLoc, s.time);

      const rgbA = hexToRgb(p.colors[0] || '#5227FF');
      const rgbB = hexToRgb(p.colors[1] || p.colors[0] || '#FF9FFC');
      const rgbCore = hexToRgb(p.coreColor || '#FFFFFF');

      gl.uniform3f(uColA, rgbA[0], rgbA[1], rgbA[2]);
      gl.uniform3f(uColB, rgbB[0], rgbB[1], rgbB[2]);
      gl.uniform3f(uCoreCol, rgbCore[0], rgbCore[1], rgbCore[2]);

      gl.uniform1f(uScaleLoc, p.scale);
      gl.uniform1f(uDetailLoc, p.detail);
      gl.uniform1f(uGlowLoc, p.glow);
      gl.uniform1f(uThickLoc, p.thickness);
      gl.uniform1f(uHazeLoc, p.haze);
      gl.uniform1f(uSwirlLoc, p.swirl);
      gl.uniform1f(uTurbLoc, p.turbulence);
      gl.uniform1f(uBrightLoc, p.brightness);
      gl.uniform1f(uGrainLoc, p.grain);
      gl.uniform1f(uOpacityLoc, p.opacity);
      gl.uniform1f(uDriftLoc, p.drift);

      gl.uniform2f(uMouseLoc, s.mouse[0], s.mouse[1]);
      gl.uniform1f(uMouseStrLoc, p.mouseStrength);
      gl.uniform1f(uMouseActLoc, s.mouseActive ? 1.0 : 0.0);

      gl.uniform2f(uFlareOrigLoc, s.flareOrigin[0], s.flareOrigin[1]);
      gl.uniform1f(uFlareTimeLoc, s.flareTime);
      gl.uniform1f(uIntroLoc, s.introProgress);
      gl.uniform1f(uLightModeLoc, p.lightMode ? 1.0 : 0.0);

      gl.drawArrays(gl.TRIANGLES, 0, 6);

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerleave', onPointerLeave);
      container.removeEventListener('pointerdown', onPointerDown);
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
      gl.deleteShader(vert);
      gl.deleteShader(frag);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full overflow-hidden ${className}`}
      style={style}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 block w-full h-full"
        aria-hidden="true"
      />
    </div>
  );
}
