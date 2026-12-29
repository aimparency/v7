#version 300 es
// Arrow Vertex Shader (Triangle-based Arc Rendering)
// A triangle strip follows the annulus.

// Position along the tangent edge and half a segment (zero on inner vertices).
in vec2 a_strip;

// Per-instance attributes
in vec2 a_arcCenter;            // M - arc center
in vec2 a_triangleV1;           // Extended towards S
in vec2 a_triangleV2;           // Extended towards tip
in float a_centerRadius;        // Distance from M to arc centerline
in float a_normalizedHalfWidth; // halfWidth / centerRadius (precomputed)
in float a_trunkLength;         // Where trunk ends (precomputed, 0-1)
in vec2 a_sourceDir;            // Normalized direction from M to S (precomputed)
in vec2 a_sourceCapCenter;       // Center of optional round source cap
in float a_sourceCapRadiusSq;    // Zero disables the round cap
in vec2 a_targetCenter;         // T - for end bound
in float a_targetRadiusSq;      // target radius squared
in vec3 a_color;
in float a_opacity;
in float a_moving;              // Movement flag for TAA (0.0 or 1.0)
in float a_selected;            // Selected connection (0.0 or 1.0)

// Uniforms
uniform mat3 u_viewMatrix;
uniform vec2 u_viewportSize;
uniform vec2 u_jitter;  // Sub-pixel jitter for TAA (-0.5 to 0.5)

// Output to fragment shader
out vec2 v_worldPos;
out vec2 v_arcCenter;
out float v_centerRadius;
out float v_normalizedHalfWidth;
out float v_trunkLength;
out vec2 v_sourceDir;
out vec2 v_sourceCapCenter;
out float v_sourceCapRadiusSq;
out vec2 v_targetCenter;
out float v_targetRadiusSq;
out vec3 v_color;
out float v_opacity;
out float v_tip;        // 0 at V1 (source side), 0.5 at M, 1 at V2 (tip side)
out float v_distFromM;  // 0 at M, 1 at V1 and V2 - for radial correction
flat out float v_moving;
flat out float v_selected;
flat out float v_pixelsPerWorld; // Camera zoom: screen pixels per world unit (for AA)

void main() {
  // Divide the original tangent edge into equal segments. Each ray
  // has an inner and an outer point, leaving a pixel for antialiasing.
  float t = a_strip.x;
  vec2 ray = mix(a_triangleV1, a_triangleV2, t) - a_arcCenter;
  float halfWidth = a_centerRadius * a_normalizedHalfWidth;
  float pad = 1.0 / max(u_viewMatrix[0][0], 1e-4);
  float radius = max(0.0, a_centerRadius - halfWidth - pad);
  if (a_strip.y > 0.0) {
    // The widest angular step is bounded by a segment centered on
    // the tangent point. Expand by sec(half step) so even the middle
    // of the outer chord covers the arc.
    float outerRadius = a_centerRadius + halfWidth;
    float halfStep = length(a_triangleV2 - a_triangleV1) * a_strip.y;
    radius = (outerRadius + pad) * length(vec2(1.0, halfStep / max(outerRadius, 1e-6)));
  }
  float distFromM = radius / max(length(ray), 1e-6);
  vec2 worldPos = a_arcCenter + ray * distFromM;
  // Preserve the full triangle's linear interpolants for radial correction.
  float tip = mix(0.5, t, distFromM);

  // Apply camera transform
  vec3 viewPos = u_viewMatrix * vec3(worldPos, 1.0);

  // Convert to NDC
  vec2 ndc = (viewPos.xy / u_viewportSize) * 2.0 - 1.0;
  ndc.y *= -1.0;

  // Apply sub-pixel jitter for TAA (convert pixel offset to NDC).
  // Selected connections skip jitter: they bypass TAA accumulation (movement
  // is forced on in the fragment shader for crisp stripe animation), so
  // jittering them would just shimmer the geometry frame to frame.
  ndc += u_jitter * 2.0 / u_viewportSize * (1.0 - step(0.5, a_selected));

  gl_Position = vec4(ndc, 0.0, 1.0);

  // Pass to fragment shader
  v_worldPos = worldPos;
  v_arcCenter = a_arcCenter;
  v_centerRadius = a_centerRadius;
  v_normalizedHalfWidth = a_normalizedHalfWidth;
  v_trunkLength = a_trunkLength;
  v_sourceDir = a_sourceDir;
  v_sourceCapCenter = a_sourceCapCenter;
  v_sourceCapRadiusSq = a_sourceCapRadiusSq;
  v_targetCenter = a_targetCenter;
  v_targetRadiusSq = a_targetRadiusSq;
  v_color = a_color;
  v_opacity = a_opacity;
  v_tip = tip;
  v_distFromM = distFromM;
  v_moving = a_moving;
  v_selected = a_selected;
  // u_viewMatrix[0][0] is the uniform zoom factor (world units -> pixels).
  v_pixelsPerWorld = u_viewMatrix[0][0];
}
