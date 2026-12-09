import {
  EMPTY_SCREEN_BRAND_HYPHEN_D,
  EMPTY_SCREEN_BRAND_LETTERS_D,
} from "../emptyScreenBrand";
import type { RgbColor } from "./emptyScreenTypes";
import {
  BRAND_MASK_ASPECT,
  BRAND_MASK_VB_H,
  BRAND_MASK_VB_W,
  BRAND_MASK_VB_X,
  BRAND_MASK_VB_Y,
  ETHER_FRAGMENT_SHADER,
  ETHER_VERTEX_SHADER,
  buildEtherMaskPixels,
} from "./etherBrandShader";

let cachedLettersPath: Path2D | null = null;
let cachedHyphenPath: Path2D | null = null;

function getBrandPath2D(): { letters: Path2D; hyphen: Path2D } {
  if (!cachedLettersPath) {
    cachedLettersPath = new Path2D(EMPTY_SCREEN_BRAND_LETTERS_D);
  }
  if (!cachedHyphenPath) {
    cachedHyphenPath = new Path2D(EMPTY_SCREEN_BRAND_HYPHEN_D);
  }
  return { letters: cachedLettersPath, hyphen: cachedHyphenPath };
}

/**
 * Quantizes mask width into coarse buckets (256..640) so window dragging
 * rarely triggers SVG re-rasterization and WebGL texture re-uploads.
 */
function quantizeMaskWidth(cssWidth: number, dpr: number): number {
  const scaled = Math.min(640, Math.max(256, Math.round(cssWidth * Math.min(dpr, 1.5))));
  return Math.min(640, Math.ceil(scaled / 128) * 128);
}

interface UniformLocations {
  readonly maskTex: WebGLUniformLocation | null;
  readonly texelSize: WebGLUniformLocation | null;
  readonly aspect: WebGLUniformLocation | null;
  readonly time: WebGLUniformLocation | null;
  readonly pointer: WebGLUniformLocation | null;
  readonly pointerVel: WebGLUniformLocation | null;
  readonly wakeEnergy: WebGLUniformLocation | null;
  readonly reveal: WebGLUniformLocation | null;
  readonly accentColor: WebGLUniformLocation | null;
}

/**
 * Low-power WebGL 1 renderer painting Liquid Ether fluid-curl swirls and
 * refractive glowing rims across the L-MPV splash wordmark.
 */
export class EtherBrandRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private quadBuffer: WebGLBuffer | null = null;
  private maskTexture: WebGLTexture | null = null;
  private uniforms: UniformLocations | null = null;
  private posAttribLoc = -1;
  private maskWidth = 0;
  private maskHeight = 0;
  private failed = false;

  public constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.initializeContext();
  }

  public isAvailable(): boolean {
    return !this.failed && this.gl !== null && this.program !== null;
  }

  private compileShader(
    gl: WebGLRenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? "unknown shader error";
      console.warn(`[EtherBrandRenderer] Shader compile failed: ${log}`);
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private initializeContext(): boolean {
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = this.canvas.getContext("webgl", {
        alpha: true,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "low-power",
      });
    } catch (error) {
      console.warn("[EtherBrandRenderer] WebGL context unavailable:", error);
      this.failed = true;
      return false;
    }

    if (!gl) {
      console.warn("[EtherBrandRenderer] WebGL context not supported; falling back to SVG.");
      this.failed = true;
      return false;
    }

    const vert = this.compileShader(gl, gl.VERTEX_SHADER, ETHER_VERTEX_SHADER);
    const frag = this.compileShader(gl, gl.FRAGMENT_SHADER, ETHER_FRAGMENT_SHADER);
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert);
      if (frag) gl.deleteShader(frag);
      this.failed = true;
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      this.failed = true;
      return false;
    }

    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "unknown link error";
      console.warn(`[EtherBrandRenderer] Program link failed: ${log}`);
      gl.deleteProgram(program);
      this.failed = true;
      return false;
    }

    const quadBuffer = gl.createBuffer();
    if (!quadBuffer) {
      gl.deleteProgram(program);
      this.failed = true;
      return false;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    this.gl = gl;
    this.program = program;
    this.quadBuffer = quadBuffer;
    this.posAttribLoc = posLoc;
    this.uniforms = {
      maskTex: gl.getUniformLocation(program, "u_maskTex"),
      texelSize: gl.getUniformLocation(program, "u_texelSize"),
      aspect: gl.getUniformLocation(program, "u_aspect"),
      time: gl.getUniformLocation(program, "u_time"),
      pointer: gl.getUniformLocation(program, "u_pointer"),
      pointerVel: gl.getUniformLocation(program, "u_pointerVel"),
      wakeEnergy: gl.getUniformLocation(program, "u_wakeEnergy"),
      reveal: gl.getUniformLocation(program, "u_reveal"),
      accentColor: gl.getUniformLocation(program, "u_accentColor"),
    };
    this.maskWidth = 0;
    this.maskHeight = 0;
    return true;
  }

  public handleContextRestored(): boolean {
    this.failed = false;
    return this.initializeContext();
  }

  private updateMaskTexture(targetWidth: number, targetHeight: number): void {
    const gl = this.gl;
    if (!gl) return;
    if (
      this.maskTexture &&
      this.maskWidth === targetWidth &&
      this.maskHeight === targetHeight
    ) {
      return;
    }

    const scratch = document.createElement("canvas");
    scratch.width = targetWidth;
    scratch.height = targetHeight;
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const scaleX = targetWidth / BRAND_MASK_VB_W;
    const scaleY = targetHeight / BRAND_MASK_VB_H;
    const { letters, hyphen } = getBrandPath2D();

    const rasterizePath = (path2d: Path2D): Uint8ClampedArray => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, targetWidth, targetHeight);
      ctx.setTransform(
        scaleX,
        0,
        0,
        scaleY,
        -BRAND_MASK_VB_X * scaleX,
        -BRAND_MASK_VB_Y * scaleY,
      );
      ctx.fillStyle = "#ffffff";
      ctx.fill(path2d);
      return ctx.getImageData(0, 0, targetWidth, targetHeight).data;
    };

    const lettersData = rasterizePath(letters);
    const hyphenData = rasterizePath(hyphen);
    const packedPixels = buildEtherMaskPixels(
      lettersData,
      hyphenData,
      targetWidth,
      targetHeight,
    );

    if (!this.maskTexture) {
      this.maskTexture = gl.createTexture();
    }
    if (!this.maskTexture) return;

    gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      targetWidth,
      targetHeight,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      packedPixels,
    );

    this.maskWidth = targetWidth;
    this.maskHeight = targetHeight;
  }

  public renderFrame(
    cssWidth: number,
    timeSeconds: number,
    pointerUvX: number,
    pointerUvY: number,
    pointerVelX: number,
    pointerVelY: number,
    wakeEnergy: number,
    reveal: number,
    accent: RgbColor,
  ): void {
    const gl = this.gl;
    const program = this.program;
    const uniforms = this.uniforms;
    if (!gl || !program || !uniforms || this.failed) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const safeCssW = Math.max(120, Math.round(cssWidth));
    const pixelW = quantizeMaskWidth(safeCssW, dpr);
    const pixelH = Math.max(64, Math.round(pixelW / BRAND_MASK_ASPECT));

    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }

    this.updateMaskTexture(pixelW, pixelH);
    if (!this.maskTexture) return;

    gl.viewport(0, 0, pixelW, pixelH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);

    gl.uniform1i(uniforms.maskTex, 0);
    gl.uniform2f(uniforms.texelSize, 1 / pixelW, 1 / pixelH);
    gl.uniform1f(uniforms.aspect, BRAND_MASK_ASPECT);
    gl.uniform1f(uniforms.time, timeSeconds);
    gl.uniform2f(uniforms.pointer, pointerUvX, pointerUvY);
    gl.uniform2f(uniforms.pointerVel, pointerVelX, pointerVelY);
    gl.uniform1f(uniforms.wakeEnergy, wakeEnergy);
    gl.uniform1f(uniforms.reveal, Math.max(0, Math.min(1, reveal)));
    gl.uniform3f(
      uniforms.accentColor,
      accent.r / 255,
      accent.g / 255,
      accent.b / 255,
    );

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    if (this.posAttribLoc >= 0) {
      gl.enableVertexAttribArray(this.posAttribLoc);
      gl.vertexAttribPointer(this.posAttribLoc, 2, gl.FLOAT, false, 0, 0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  public dispose(): void {
    const gl = this.gl;
    if (gl) {
      if (this.maskTexture) gl.deleteTexture(this.maskTexture);
      if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
      if (this.program) gl.deleteProgram(this.program);
    }
    this.maskTexture = null;
    this.quadBuffer = null;
    this.program = null;
    this.uniforms = null;
    this.gl = null;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
