import type { LegacyModel } from './reader'
import type { LegacyDrawable } from './pose'

type GL = WebGLRenderingContext
const vertex = `
attribute vec2 aPos;
attribute vec2 aUV;
uniform mat4 projection;
varying vec2 uv;
varying vec2 screen;
void main(){
  vec2 p = (projection * vec4(aPos, 0., 1.)).xy;
  gl_Position = vec4(p, 0., 1.);
  screen = p * .5 + .5;
  uv = vec2(aUV.x, 1. - aUV.y);
}`
const fragment = `
precision mediump float;
uniform sampler2D image;
uniform sampler2D clipImage;
uniform bool masked;
uniform float opacity;
varying vec2 uv;
varying vec2 screen;
void main(){
  float weight = masked ? texture2D(clipImage, screen).a : 1.;
  gl_FragColor = texture2D(image, uv) * opacity * weight;
}`

function program(gl: GL): WebGLProgram {
  const result = gl.createProgram()
  if (!result) throw Error('WebGL 初始化失败')
  for (const [kind, source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const) {
    const shader = gl.createShader(kind)
    if (!shader) throw Error('WebGL 着色器不可用')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(result, shader)
    gl.deleteShader(shader)
  }
  gl.bindAttribLocation(result, 0, 'aPos')
  gl.bindAttribLocation(result, 1, 'aUV')
  gl.linkProgram(result)
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(result)
    gl.deleteProgram(result)
    throw Error('Live2D 2.1 着色器初始化失败 ' + log)
  }
  return result
}

interface Span { vertex: number; index: number }
/** One shared vertex stream per model. UVs and triangle indices never change.
 * Pixi supplies premultiplied textures with textureFlipY enabled for Cubism 2. */
export class LegacyRenderer {
  private readonly shader: WebGLProgram
  private readonly xy: WebGLBuffer
  private readonly uv: WebGLBuffer
  private readonly indices: WebGLBuffer
  private readonly vertices: Float32Array
  private readonly spans: Span[] = []
  private readonly byId = new Map<string,LegacyDrawable>()
  private readonly uniform
  private mask?: { frame: WebGLFramebuffer; texture: WebGLTexture; w:number; h:number }
  constructor(private gl: GL, model: LegacyModel) {
    this.shader = program(gl)
    const loc = (name: string) => gl.getUniformLocation(this.shader,name)
    this.uniform = { image: loc('image'), clip: loc('clipImage'), matrix: loc('projection'),
      masked: loc('masked'), opacity: loc('opacity') }
    const buffer = (): WebGLBuffer => {
      const b = gl.createBuffer()
      if (!b) throw Error('WebGL 缓冲区不可用')
      return b
    }
    this.xy=buffer()
    this.uv=buffer()
    this.indices=buffer()
    let floats=0, count=0
    for(const mesh of model.meshes) {
      this.spans.push({vertex:floats*4,index:count*2})
      floats+=mesh.uvs.length
      count+=mesh.indices.length
    }
    this.vertices=new Float32Array(floats)
    const texcoords = new Float32Array(floats)
    const triangles = new Uint16Array(count)
    model.meshes.forEach((mesh,i) => {
      texcoords.set(mesh.uvs,this.spans[i].vertex/4)
      triangles.set(mesh.indices,this.spans[i].index/2)
    })
    gl.bindBuffer(gl.ARRAY_BUFFER,this.uv)
    gl.bufferData(gl.ARRAY_BUFFER,texcoords,gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.indices)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,triangles,gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER,this.xy)
    gl.bufferData(gl.ARRAY_BUFFER,this.vertices.byteLength,gl.DYNAMIC_DRAW)
  }
  private maskBuffer(w:number,h:number) {
    const gl=this.gl
    if(!this.mask) {
      const texture=gl.createTexture()
      const frame=gl.createFramebuffer()
      if(!texture || !frame) throw Error('无法创建遮罩')
      this.mask={texture,frame,w:0,h:0}
    }
    const mask=this.mask
    gl.bindFramebuffer(gl.FRAMEBUFFER,mask.frame)
    if(mask.w!==w||mask.h!==h) {
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D,mask.texture)
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,mask.texture,0)
      mask.w=w; mask.h=h
    }
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D,null)
    gl.activeTexture(gl.TEXTURE0)
    gl.viewport(0,0,w,h)
    gl.clearColor(0,0,0,0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    return mask.texture
  }
  draw(order: LegacyDrawable[], textures: WebGLTexture[], matrix: Float32Array): void {
    const gl = this.gl
    if (!order.length || gl.isContextLost()) return
    for(const draw of order) {
      this.vertices.set(draw.vertices,this.spans[draw.index].vertex/4)
      if(this.byId.size < order.length) this.byId.set(draw.id,draw)
    }
    gl.useProgram(this.shader)
    gl.uniformMatrix4fv(this.uniform.matrix,false,matrix)
    gl.uniform1i(this.uniform.image,0)
    gl.uniform1i(this.uniform.clip,1)
    gl.bindBuffer(gl.ARRAY_BUFFER,this.xy)
    gl.bufferSubData(gl.ARRAY_BUFFER,0,this.vertices)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,this.indices)
    gl.enableVertexAttribArray(0)
    gl.enableVertexAttribArray(1)
    gl.activeTexture(gl.TEXTURE0)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.DEPTH_TEST)
    gl.enable(gl.BLEND)
    gl.blendEquation(gl.FUNC_ADD)
    const paint=(draw: LegacyDrawable, masked:boolean, blend:number) => {
      const tex = textures[draw.mesh.texture]
      if (!tex || draw.opacity<=0) return
      const offset=this.spans[draw.index]
      gl.bindTexture(gl.TEXTURE_2D,tex)
      gl.bindBuffer(gl.ARRAY_BUFFER,this.xy)
      gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,offset.vertex)
      gl.bindBuffer(gl.ARRAY_BUFFER,this.uv)
      gl.vertexAttribPointer(1,2,gl.FLOAT,false,0,offset.vertex)
      gl.uniform1f(this.uniform.opacity,Math.min(draw.opacity,1))
      gl.uniform1i(this.uniform.masked,masked?1:0)
      if (blend===1) gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ZERO,gl.ONE)
      else if (blend===2) gl.blendFuncSeparate(gl.DST_COLOR,gl.ONE_MINUS_SRC_ALPHA,gl.ZERO,gl.ONE)
      else gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
      gl.drawElements(gl.TRIANGLES,draw.mesh.indices.length,gl.UNSIGNED_SHORT,offset.index)
    }
    let target: WebGLFramebuffer | null = null
    let viewport: Int32Array | undefined
    let clear: Float32Array | undefined
    let activeMask=''
    for(const draw of order) {
      if(draw.opacity<=0) continue
      const masks=draw.mesh.masks
      if(masks.length) {
        const key=masks.join('\n')
        if(activeMask!==key) {
          if(!viewport) {
            viewport=gl.getParameter(gl.VIEWPORT) as Int32Array
            target=gl.getParameter(gl.FRAMEBUFFER_BINDING)
            clear=gl.getParameter(gl.COLOR_CLEAR_VALUE)
          }
          const texture=this.maskBuffer(Math.min(1024,viewport[2]),Math.min(1024,viewport[3]))
          for(const id of masks) {
            const shape=this.byId.get(id)
            if(shape) paint(shape,false,0)
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER,target)
          gl.viewport(viewport[0],viewport[1],viewport[2],viewport[3])
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D,texture)
          gl.activeTexture(gl.TEXTURE0)
          activeMask=key
        }
      }
      paint(draw,masks.length!==0,draw.mesh.blend)
    }
    if(clear) {
      gl.clearColor(clear[0],clear[1],clear[2],clear[3])
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D,null)
      gl.activeTexture(gl.TEXTURE0)
    }
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
    gl.disableVertexAttribArray(0)
    gl.disableVertexAttribArray(1)
    gl.bindBuffer(gl.ARRAY_BUFFER,null)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,null)
    gl.useProgram(null)
  }
  destroy(): void {
    const gl=this.gl
    gl.deleteProgram(this.shader)
    gl.deleteBuffer(this.xy)
    gl.deleteBuffer(this.uv)
    gl.deleteBuffer(this.indices)
    if(this.mask) {
      gl.deleteTexture(this.mask.texture)
      gl.deleteFramebuffer(this.mask.frame)
    }
  }
}
