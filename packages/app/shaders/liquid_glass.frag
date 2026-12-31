#version 460 core
#include <flutter/runtime_effect.glsl>

// Fuck Music — Liquid Glass GPU Optical Fragment Shader
// Ported from liquidglass.onemorethink.dev (WebGL2 engine.ts & glass-surface.tsx):
// - Squircle (smoothing 0.8125) & pill SDF + gooey smooth-union (melt) for ActionButton droplets
// - Spherical-cap bezel refraction (tabProfile) + center lens magnification + RGB chromatic dispersion
// - Hybrid/frosted dark face tone mapping, top reflection, inner shading ring, Fresnel rim light,
//   pointer-aimed specular, warm bottom caustic, and press internal luminance glow.
//
// Uniform layout for Flutter ImageFilter.shader (Impeller):
//   0..1  : uSize       (vec2, auto-bound by Impeller to bound texture physical dimensions)
//   2..5  : uRect       (vec4: left, top, width, height in local texture pixels; if zw <= 0 uses full uSize)
//   6..9  : uShape      (vec4: radiusPx, bevelPx, squircleAmount [0..1], mode [0=single, 1=droplet])
//   10..13: uDrop       (vec4: bodyShiftX, dropCenterX, dropRadius, meltK — all in local px)
//   14..17: uOptics     (vec4: refractPx, magnify, dispersion, saturation)
//   18..21: uTint       (vec4: tintR, tintG, tintB, tintAlpha)
//   22..25: uRim        (vec4: rimR, rimG, rimB, rimIntensity)
//   26..29: uLight      (vec4: lightDirX, lightDirY, causticStrength, innerShading)
//   30..33: uGlow       (vec4: glowX, glowY, glowRadiusPx, glowAmount)
//   34..37: uFace       (vec4: lift, gain, curve, faceMix [0=pure liquid, 1=hybrid dark face])
//   sampler 0: uTexture (auto-bound by Impeller to live captured backdrop)

uniform vec2 uSize;
uniform vec4 uRect;
uniform vec4 uShape;
uniform vec4 uDrop;
uniform vec4 uOptics;
uniform vec4 uTint;
uniform vec4 uRim;
uniform vec4 uLight;
uniform vec4 uGlow;
uniform vec4 uFace;

uniform sampler2D uTexture;

out vec4 fragColor;

float faceLuma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float dimCurve(float k) {
  return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2);
}

vec3 dimCurve3(vec3 k) {
  return pow(clamp(k, 0.0, 1.0), vec3(1.0 / 2.2));
}

float tabProfile(float within, float band) {
  float t = clamp(within / max(band, 1e-4), 0.0, 1.0);
  return 1.0 - sqrt(t * (2.0 - t));
}

float roundRectSdf(vec2 p, vec2 b, float r) {
  float rr = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + rr;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rr;
}

vec2 squircleTurn(float s, float psi) {
  float from = 1.5707963 - 0.7853982 * s;
  if (s < 1e-3 || psi <= from) return vec2(1.0, 0.0);
  float span = 1.5707963 + atan(s) - from;
  float root = sqrt(1.0 + s * s);
  float m1 = s * root * span;
  float k1 = s * s * (-0.76417 + s * (0.00658 + s * (1.63745 - 0.77474 * s)));
  float k2 = s * s * (0.29963 + s * (-0.15395 + s * (0.60184 + 0.57503 * s)));
  float u = clamp((psi - from) / span, 0.0, 1.0);
  float v = 1.0 - u;
  float bump = u * u * v * v;
  float bumps = 2.0 * u * v * v - 2.0 * u * u * v;
  float at = 1.0 + u * u * ((3.0 - 2.0 * u) * (root - 1.0) + (u - 1.0) * m1) + k1 * bump + k2 * bump * u;
  float slope = u * (6.0 * v * (root - 1.0) + (3.0 * u - 2.0) * m1) + k1 * bumps + k2 * (bumps * u + bump);
  return vec2(at, slope / span);
}

float squircleSdf(vec2 p, vec2 b, float r, float much) {
  r = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + r;
  float edge = max(q.x, q.y) - r;
  if (r < 1e-3 || much < 0.01) return roundRectSdf(p, b, r);
  vec2 s = clamp(b / r - 1.0, 0.0, 0.8125 * much);
  float span = length(q);
  if (span < 1e-4 || q.y < -s.y * q.x || q.x < -s.x * q.y) return edge;
  float phi = atan(q.y, q.x);
  bool top = phi > 0.7853982;
  vec2 turn = squircleTurn(top ? s.x : s.y, top ? phi : 1.5707963 - phi);
  float slope = turn.y / turn.x;
  return max((span - r * turn.x) * inversesqrt(1.0 + slope * slope), edge);
}

float melt(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / max(k, 1e-3), 0.0, 1.0);
  return mix(a, b, h) - k * h * (1.0 - h);
}

float glassSdf(vec2 p, vec2 halfSize, float radius, float sq) {
  float body = squircleSdf(p - vec2(uDrop.x, 0.0), halfSize, radius, sq);
  if (uShape.w > 0.5 && uDrop.z > 0.5) {
    float drop = length(p - vec2(uDrop.y, 0.0)) - uDrop.z;
    body = melt(drop, body, uDrop.w);
  }
  return body;
}

float bevelHeight(vec2 p, vec2 halfSize, float radius, float sq, float bevel) {
  float d = glassSdf(p, halfSize, radius, sq);
  float t = pow(clamp(-d / max(bevel, 1.0), 0.0, 1.0), 1.0 / 1.4);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}

vec3 sampleBackdrop(vec2 pxPos) {
  vec2 uv = clamp(pxPos / max(uSize, vec2(1.0)), vec2(0.001), vec2(0.999));
#ifdef IMPELLER_TARGET_OPENGLES
  uv.y = 1.0 - uv.y;
#endif
  return texture(uTexture, uv).rgb;
}

void main() {
  vec2 frag = FlutterFragCoord().xy;
  vec2 safeSize = max(uSize, vec2(1.0));

  // Auto-detect whether Impeller bound a widget-clipped texture (uSize ~= uRect.zw)
  // or a larger screen/layer framebuffer (uSize > uRect.zw + 8.0).
  bool isFullScreenTex = uRect.z > 1.0 && (uSize.x > uRect.z + 8.0 || uSize.y > uRect.w + 8.0);
  vec2 boxPos = isFullScreenTex ? uRect.xy : vec2(0.0);
  vec2 boxSize = isFullScreenTex ? uRect.zw : safeSize;
  vec2 center = boxPos + boxSize * 0.5;
  vec2 halfSize = max(boxSize * 0.5, vec2(2.0));
  vec2 local = frag - center;

  float radius = min(uShape.x, min(halfSize.x, halfSize.y));
  float bevel = max(uShape.y, 2.0);
  float sq = clamp(uShape.z, 0.0, 1.0);

  float dist = glassSdf(local, halfSize, radius, sq);

  // Outside the SDF glass shape (e.g. gap between ActionButton body and droplet):
  // pass through unmodified backdrop so the gooey silhouette is crisp & transparent.
  if (dist > 1.5) {
    vec2 passUv = clamp(frag / safeSize, vec2(0.0005), vec2(0.9995));
#ifdef IMPELLER_TARGET_OPENGLES
    passUv.y = 1.0 - passUv.y;
#endif
    fragColor = texture(uTexture, passUv);
    return;
  }

  float mask = 1.0 - smoothstep(-0.9, 0.9, dist);
  float e = max(1.0, min(halfSize.x, halfSize.y) * 0.02);

  // Outward normal of SDF
  vec2 dir = normalize(vec2(
    glassSdf(local + vec2(e, 0.0), halfSize, radius, sq) - glassSdf(local - vec2(e, 0.0), halfSize, radius, sq),
    glassSdf(local + vec2(0.0, e), halfSize, radius, sq) - glassSdf(local - vec2(0.0, e), halfSize, radius, sq)
  ) + 1e-6);

  // Curved bezel height field normal (for Fresnel & optical depth)
  float h = bevelHeight(local, halfSize, radius, sq, bevel);
  vec2 grad = vec2(
    bevelHeight(local + vec2(e, 0.0), halfSize, radius, sq, bevel) - h,
    bevelHeight(local + vec2(0.0, e), halfSize, radius, sq, bevel) - h
  ) / e;
  vec3 normal = normalize(vec3(-grad * 24.0, 1.0));
  float depth = clamp(1.0 - h, 0.0, 1.0);

  // Spherical-cap bezel bend + center magnification + RGB chromatic dispersion
  float within = max(-dist, 0.0);
  float bendWeight = tabProfile(within, bevel);
  vec2 magnified = local / (uOptics.y * h + 1.0);
  vec2 bend = -dir * uOptics.x * bendWeight;
  float split = uOptics.z * 0.38;

  vec2 sampleAt = center + magnified;
  vec3 glass;
  if (split > 0.002 && length(bend) > 0.25) {
    glass = vec3(
      sampleBackdrop(sampleAt + bend * (1.0 + split)).r,
      sampleBackdrop(sampleAt + bend).g,
      sampleBackdrop(sampleAt + bend * (1.0 - split)).b
    );
  } else {
    glass = sampleBackdrop(sampleAt + bend);
  }

  // Vibrancy / saturation boost (liquidglass.onemorethink.dev dark glass uses 1.3..1.5x)
  float luma = faceLuma(glass);
  float most = max(max(glass.r, glass.g), glass.b);
  float chroma = most - min(min(glass.r, glass.g), glass.b);
  float sat = uOptics.w * (1.0 - 0.32 * smoothstep(0.14, 0.72, chroma));
  glass = max(mix(vec3(luma), glass, sat), 0.0);

  // Optional hybrid dark frosted face tone mapping (ensures readable white text over bright covers)
  if (uFace.w > 0.01) {
    float fl = faceLuma(glass);
    vec3 toned = clamp(vec3(uFace.x + fl * (uFace.y - uFace.z * fl)) + (glass - fl) * sat, 0.0, 1.0);
    glass = mix(glass, toned, uFace.w);
  }

  // Glass body tint blend
  glass = mix(glass, uTint.rgb, clamp(uTint.a, 0.0, 0.96));

  // Top specular reflection & subtle vertical thickness falloff
  float ny = clamp(local.y / halfSize.y, -1.0, 1.0);
  float nx = clamp((local.x - uDrop.x) / halfSize.x, -1.0, 1.0);
  float topRefl = (1.0 - smoothstep(-0.08, 0.72, ny)) * (1.0 - nx * 0.12) * 0.16;
  glass *= dimCurve3(1.0 - vec3(0.95, 0.97, 0.80) * topRefl * 0.35);

  // Inner optical depth shading bands + internal thickness ring
  float up = clamp(-dir.y, 0.0, 1.0);
  float right = clamp(dir.x, 0.0, 1.0);
  float left = clamp(-dir.x, 0.0, 1.0);
  float down = clamp(dir.y, 0.0, 1.0);
  float inner = uLight.w;
  float innerBand = smoothstep(-bevel * 0.22, -bevel * 0.025, dist);
  glass *= dimCurve(1.0 - innerBand * (up * 0.65 + left * 0.45 + right * 0.25 + down * 0.15) * inner);
  float ringX = (dist + bevel * 0.44) / max(bevel * 0.26, 1.0);
  float ring = exp(-ringX * ringX);
  glass *= dimCurve(1.0 - ring * (right * 0.5 + up * 0.3 + left * 0.25 + down * 0.2) * inner * 0.75);

  // Specular Fresnel rim light leaning toward pointer/studio light direction
  float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 5.0);
  float rimW = max(1.15, min(halfSize.x, halfSize.y) * 0.018);
  float rimLine = 1.0 - smoothstep(0.0, rimW * 1.8, abs(dist + rimW * 1.1));
  vec2 lightDir = normalize(uLight.xy + vec2(1e-4, -1e-4));
  float lightCos = dot(dir, lightDir);
  float facing = clamp(lightCos, 0.0, 1.0);
  float away = clamp(-lightCos, 0.0, 1.0);
  // Top-left primary specular + bottom-right optical bounce echo (Glisse/iOS Liquid Glass signature)
  float rimPattern = pow(facing, 1.8) * 0.95 + pow(away, 2.0) * 0.48 + up * 0.24;
  float rimIntensity = uRim.a;
  glass += uRim.rgb * (rimLine * rimPattern * rimIntensity + fresnel * (0.35 + 0.65 * facing) * rimIntensity * 0.52);

  // Warm bottom caustic light gathering along lower edge
  glass += vec3(1.0, 0.93, 0.87) * smoothstep(0.68, 0.98, depth) * down * uLight.z;

  // Press internal luminance glow (GLOW: L^(1 / (1 + glow)) preserves hue, never washes out to grey)
  if (uGlow.w > 0.005) {
    vec2 gd = (local - uGlow.xy) / max(uGlow.z, 1.0);
    float glowAt = uGlow.w * exp(-dot(gd, gd));
    float gL = max(faceLuma(glass), 0.015);
    glass *= pow(gL, 1.0 / (1.0 + glowAt)) / gL;
    float whiteSpec = clamp(uGlow.w * 0.14 * max(1.0 - length(local - uGlow.xy) / max(uGlow.z * 0.95, 1.0), 0.0), 0.0, 0.32);
    glass = mix(glass, vec3(1.0), whiteSpec);
  }

  vec3 bgRaw = sampleBackdrop(frag);
  vec3 finalCol = mix(bgRaw, clamp(glass, 0.0, 1.0), mask);
  fragColor = vec4(finalCol, 1.0);
}
