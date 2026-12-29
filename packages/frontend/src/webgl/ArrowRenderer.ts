/**
 * WebGL2 Arrow Renderer (Triangle-based Arc Rendering)
 *
 * Renders arrows as annulus segments using triangles.
 * Each arrow uses a strip between the inner and outer bounds of its arc.
 */

import type { ArrowGeometry } from './utils/arrow-geometry'
import arrowVertexShaderSource from './shaders/arrow.vert.glsl?raw'
import arrowFragmentShaderSource from './shaders/arrow.frag.glsl?raw'

// Two vertices per ray. Keep the subdivision and the shader's angular
// bound together in a single static buffer, shared by all instances.
const SEGMENTS = 6
export const arrowStrip = Float32Array.from(
  Array.from({ length: SEGMENTS + 1 }, (_, i) => [
    i / SEGMENTS, 0,
    i / SEGMENTS, 1 / (2 * SEGMENTS)
  ]).flat()
)

export interface EdgeData {
  id: string
  sourceId: string
  targetId: string
  color: [number, number, number]
  opacity: number
  geometry: ArrowGeometry
  moving: boolean  // Movement flag for TAA
  selected: boolean // Selected connection: animated stripes flowing toward the head
}

// Stride: arcCenter(2) + triangleV1(2) + triangleV2(2) + centerRadius(1) + normalizedHalfWidth(1)
//       + trunkLength(1) + sourceDir(2) + targetCenter(2) + targetRadiusSq(1) + color(3) + opacity(1) + moving(1)
//       + sourceCapCenter(2) + sourceCapRadiusSq(1) + selected(1) = 23
const STRIDE = 23

export class ArrowRenderer {
  private gl: WebGL2RenderingContext
  private canvas: HTMLCanvasElement

  private program: WebGLProgram | null = null
  private stripBuffer: WebGLBuffer | null = null
  private instanceBuffer: WebGLBuffer | null = null
  private instanceData: Float32Array

  // Attribute locations
  private a_strip: number = -1
  private a_arcCenter: number = -1
  private a_triangleV1: number = -1
  private a_triangleV2: number = -1
  private a_centerRadius: number = -1
  private a_normalizedHalfWidth: number = -1
  private a_trunkLength: number = -1
  private a_sourceDir: number = -1
  private a_sourceCapCenter: number = -1
  private a_sourceCapRadiusSq: number = -1
  private a_targetCenter: number = -1
  private a_targetRadiusSq: number = -1
  private a_color: number = -1
  private a_opacity: number = -1
  private a_moving: number = -1
  private a_selected: number = -1

  // Uniform locations
  private u_viewMatrix: WebGLUniformLocation | null = null
  private u_viewportSize: WebGLUniformLocation | null = null
  private u_jitter: WebGLUniformLocation | null = null
  private u_time: WebGLUniformLocation | null = null

  private edges: EdgeData[] = []
  private viewMatrix: Float32Array = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1])

  private maxEdges: number

  constructor(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement, maxEdges: number = 50000) {
    this.gl = gl
    this.canvas = canvas
    this.maxEdges = maxEdges
    this.instanceData = new Float32Array(maxEdges * STRIDE)
  }

  async init(): Promise<void> {
    const gl = this.gl

    // Load shaders
    const vertShader = this.loadShader(gl.VERTEX_SHADER, arrowVertexShaderSource)
    const fragShader = this.loadShader(gl.FRAGMENT_SHADER, arrowFragmentShaderSource)

    // Create program
    this.program = gl.createProgram()
    if (!this.program) throw new Error('Failed to create program')

    gl.attachShader(this.program, vertShader)
    gl.attachShader(this.program, fragShader)
    gl.linkProgram(this.program)

    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      throw new Error('Program link failed: ' + gl.getProgramInfoLog(this.program))
    }

    // Get attribute locations
    this.a_strip = gl.getAttribLocation(this.program, 'a_strip')
    this.a_arcCenter = gl.getAttribLocation(this.program, 'a_arcCenter')
    this.a_triangleV1 = gl.getAttribLocation(this.program, 'a_triangleV1')
    this.a_triangleV2 = gl.getAttribLocation(this.program, 'a_triangleV2')
    this.a_centerRadius = gl.getAttribLocation(this.program, 'a_centerRadius')
    this.a_normalizedHalfWidth = gl.getAttribLocation(this.program, 'a_normalizedHalfWidth')
    this.a_trunkLength = gl.getAttribLocation(this.program, 'a_trunkLength')
    this.a_sourceDir = gl.getAttribLocation(this.program, 'a_sourceDir')
    this.a_sourceCapCenter = gl.getAttribLocation(this.program, 'a_sourceCapCenter')
    this.a_sourceCapRadiusSq = gl.getAttribLocation(this.program, 'a_sourceCapRadiusSq')
    this.a_targetCenter = gl.getAttribLocation(this.program, 'a_targetCenter')
    this.a_targetRadiusSq = gl.getAttribLocation(this.program, 'a_targetRadiusSq')
    this.a_color = gl.getAttribLocation(this.program, 'a_color')
    this.a_opacity = gl.getAttribLocation(this.program, 'a_opacity')
    this.a_moving = gl.getAttribLocation(this.program, 'a_moving')
    this.a_selected = gl.getAttribLocation(this.program, 'a_selected')

    // Get uniform locations
    this.u_viewMatrix = gl.getUniformLocation(this.program, 'u_viewMatrix')
    this.u_viewportSize = gl.getUniformLocation(this.program, 'u_viewportSize')
    this.u_jitter = gl.getUniformLocation(this.program, 'u_jitter')
    this.u_time = gl.getUniformLocation(this.program, 'u_time')

    this.stripBuffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stripBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, arrowStrip, gl.STATIC_DRAW)

    // Create instance buffer
    this.instanceBuffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW)
  }

  private loadShader(type: number, source: string): WebGLShader {
    const gl = this.gl

    const shader = gl.createShader(type)
    if (!shader) throw new Error('Failed to create shader')

    gl.shaderSource(shader, source)
    gl.compileShader(shader)

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader)
      gl.deleteShader(shader)
      throw new Error('Shader compilation failed: ' + info)
    }

    return shader
  }

  updateEdges(edges: EdgeData[]): void {
    this.edges = edges

    // Pack instance data
    for (let i = 0; i < edges.length && i < this.maxEdges; i++) {
      const e = edges[i]!
      const g = e.geometry
      const offset = i * STRIDE

      this.instanceData[offset + 0] = g.arcCenter.x
      this.instanceData[offset + 1] = g.arcCenter.y
      this.instanceData[offset + 2] = g.triangleV1.x
      this.instanceData[offset + 3] = g.triangleV1.y
      this.instanceData[offset + 4] = g.triangleV2.x
      this.instanceData[offset + 5] = g.triangleV2.y
      this.instanceData[offset + 6] = g.centerRadius
      this.instanceData[offset + 7] = g.normalizedHalfWidth
      this.instanceData[offset + 8] = g.trunkLength
      this.instanceData[offset + 9] = g.sourceDirX
      this.instanceData[offset + 10] = g.sourceDirY
      this.instanceData[offset + 11] = g.sourceCapCenter.x
      this.instanceData[offset + 12] = g.sourceCapCenter.y
      this.instanceData[offset + 13] = g.sourceCapRadiusSq
      this.instanceData[offset + 14] = g.targetCenter.x
      this.instanceData[offset + 15] = g.targetCenter.y
      this.instanceData[offset + 16] = g.targetRadiusSq
      this.instanceData[offset + 17] = e.color[0]
      this.instanceData[offset + 18] = e.color[1]
      this.instanceData[offset + 19] = e.color[2]
      this.instanceData[offset + 20] = e.opacity
      this.instanceData[offset + 21] = e.moving ? 1.0 : 0.0
      this.instanceData[offset + 22] = e.selected ? 1.0 : 0.0
    }

    // Upload to GPU
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.instanceData.subarray(0, edges.length * STRIDE))
  }

  setCamera(viewMatrix: Float32Array): void {
    this.viewMatrix = viewMatrix
  }

  render(jitterX: number = 0, jitterY: number = 0, time: number = 0): void {
    if (!this.program || this.edges.length === 0) return

    const gl = this.gl

    gl.useProgram(this.program)

    // Set uniforms
    gl.uniformMatrix3fv(this.u_viewMatrix, false, this.viewMatrix)
    gl.uniform2f(this.u_viewportSize, this.canvas.width, this.canvas.height)
    gl.uniform2f(this.u_jitter, jitterX, jitterY)
    gl.uniform1f(this.u_time, time)

    // Bind strip buffer (per-vertex, not instanced)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stripBuffer)
    gl.enableVertexAttribArray(this.a_strip)
    gl.vertexAttribPointer(this.a_strip, 2, gl.FLOAT, false, 0, 0)
    // NOT instanced - divisor stays 0

    // Bind instance buffer
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer)
    const byteStride = STRIDE * 4

    // Setup instance attributes (all with divisor 1)
    const attrs = [
      { loc: this.a_arcCenter, size: 2, offset: 0 },
      { loc: this.a_triangleV1, size: 2, offset: 2 },
      { loc: this.a_triangleV2, size: 2, offset: 4 },
      { loc: this.a_centerRadius, size: 1, offset: 6 },
      { loc: this.a_normalizedHalfWidth, size: 1, offset: 7 },
      { loc: this.a_trunkLength, size: 1, offset: 8 },
      { loc: this.a_sourceDir, size: 2, offset: 9 },
      { loc: this.a_sourceCapCenter, size: 2, offset: 11 },
      { loc: this.a_sourceCapRadiusSq, size: 1, offset: 13 },
      { loc: this.a_targetCenter, size: 2, offset: 14 },
      { loc: this.a_targetRadiusSq, size: 1, offset: 16 },
      { loc: this.a_color, size: 3, offset: 17 },
      { loc: this.a_opacity, size: 1, offset: 20 },
      { loc: this.a_moving, size: 1, offset: 21 },
      { loc: this.a_selected, size: 1, offset: 22 }
    ]

    for (const attr of attrs) {
      if (attr.loc >= 0) {
        gl.enableVertexAttribArray(attr.loc)
        gl.vertexAttribPointer(attr.loc, attr.size, gl.FLOAT, false, byteStride, attr.offset * 4)
        gl.vertexAttribDivisor(attr.loc, 1)
      }
    }

    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, arrowStrip.length / 2, Math.min(this.edges.length, this.maxEdges))

    // Reset divisors
    for (const attr of attrs) {
      if (attr.loc >= 0) {
        gl.vertexAttribDivisor(attr.loc, 0)
      }
    }
  }

  destroy(): void {
    const gl = this.gl
    if (this.stripBuffer) gl.deleteBuffer(this.stripBuffer)
    if (this.instanceBuffer) gl.deleteBuffer(this.instanceBuffer)
    if (this.program) gl.deleteProgram(this.program)
  }
}
