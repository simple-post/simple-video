import { cameraMove, centerCrop, type Shot } from "@simple-post/video-core";

export async function loadTexture(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const image = new Image();
  image.crossOrigin = "anonymous";
  const cancel = () => image.removeAttribute("src");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    return image;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

const vertex = `#version 300 es
out vec2 screenUV;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  screenUV = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// A depth map is a height field. Trace from the closest plane toward the
// background so a foreground silhouette wins when two surfaces overlap.
const fragment = `#version 300 es
precision highp float;
uniform sampler2D photo, depthMap, caption;
uniform vec2 coverSpan, insideSpan, crop, pan, travel;
uniform float zoom, relief, panelAspect;
uniform bool contain, captioned, layered;
vec3 layerAt(vec2 uv,float plane){
 vec2 halfPixel=0.5/vec2(textureSize(depthMap,0));
 return textureLod(depthMap,clamp(vec2((uv.x+plane)*.5,uv.y),vec2(plane*.5,0.)+halfPixel,vec2((plane+1.)*.5,1.)-halfPixel),0.).rgb;
}
in vec2 screenUV;
out vec4 color;

vec2 insideUV(vec2 p) { return (p - 0.5) / insideSpan + 0.5; }
bool outside(vec2 p) { return any(lessThan(p, vec2(0))) || any(greaterThan(p, vec2(1))); }
vec2 mirrorUV(vec2 p) { return 1.0 - abs(mod(p, 2.0) - 1.0); }
float heightAt(vec2 p) {
  p = mirrorUV(p);
  if (contain) {
    p = insideUV(p);
    if (outside(p)) return 0.0;
  }
  return textureLod(depthMap, p, 0.0).r;
}

vec4 scene() {
  vec2 p = (screenUV - 0.5 + pan) / zoom + 0.5;
  if (!contain) p = crop * (1.0 - coverSpan) + p * coverSpan;
  if (relief > 0.0) {
    // Match DepthFlow's orthographic projection. Parallel rays keep
    // foreground edges from expanding away from the image center.
    vec2 shift = travel * vec2(1.0 / panelAspect, -1.0) * 0.10;
    if(layered){
      vec2 uv=contain?insideUV(p):p;
      if(contain && outside(uv))return textureLod(photo,(p-.5)*coverSpan+.5,5.);
      if(contain)shift/=insideSpan;
      vec2 front=uv,back=uv;
      for(int pass=0;pass<2;pass++){
       front=mirrorUV(uv+shift*(layerAt(front,0.).r-.30));
       back=mirrorUV(uv+shift*(layerAt(back,0.).g-.30));
      }
      vec3 background=layerAt(back,0.).b>0.?layerAt(back,1.):texture(photo,back).rgb;
      return vec4(mix(background,texture(photo,front).rgb,layerAt(front,0.).b),1.);
    }
    vec2 farUV = p - shift * 0.30;
    float low = 0.0, high = 1.0;
    for (int i = 0; i <= 20; ++i) {
      float level = 1.0 - float(i) / 20.0;
      if (heightAt(farUV + level * shift) >= level) {
        low = level; high = min(1.0, level + 0.05); break;
      }
    }
    for (int i = 0; i < 4; ++i) {
      float level = (low + high) * 0.5;
      if (heightAt(farUV + level * shift) >= level) low = level; else high = level;
    }
    p = mirrorUV(farUV + low * shift);
  }
  if (contain) {
    vec2 uv = insideUV(p);
    if (outside(uv)) {
      // The native parallax panel has a blurred photo behind its inset.
      return relief > 0.0 ? textureLod(photo, (p - 0.5) * coverSpan + 0.5, 5.0)
                           : vec4(20.0/255.0, 24.0/255.0, 36.0/255.0, 1);
    }
    p = uv;
  }
  return vec4(texture(photo, p).rgb, 1);
}
void main() {
  color = scene();
  if (captioned) {
    vec4 ink = texture(caption, screenUV);
    color.rgb = mix(color.rgb, ink.rgb, ink.a);
  }
}`;

export function liveCamera(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) throw Error("WebGL 2 is unavailable");
  const release = () => gl.getExtension("WEBGL_lose_context")?.loseContext();
  try {
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error("Could not start the live camera");
    gl.useProgram(program);
    const uniform = Object.fromEntries(
      [
        "photo",
        "depthMap",
        "caption",
        "captioned",
        "coverSpan",
        "insideSpan",
        "crop",
        "pan",
        "travel",
        "zoom",
        "relief",
        "panelAspect",
        "contain",
        "layered",
      ].map((name) => [name, gl.getUniformLocation(program, name)]),
    );
    const textures = ["photo", "depthMap", "caption"].map((name, unit) => {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        1,
        1,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        new Uint8Array([0, 0, 0, 255]),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        unit === 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(uniform[name], unit);
      return texture;
    });
    let imageAspect = 1;
    return {
      release,
      upload(image: HTMLImageElement | HTMLCanvasElement, unit: 0 | 1 | 2) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          image,
        );
        if (unit === 0) {
          imageAspect =
            image instanceof HTMLImageElement
              ? image.naturalWidth / image.naturalHeight
              : image.width / image.height;
          gl.generateMipmap(gl.TEXTURE_2D);
        }
        if (gl.getError() !== gl.NO_ERROR)
          throw Error("This device could not load the video textures");
      },
      setSize(width: number, height: number) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      },
      resize() {
        const { width, height } = canvas.getBoundingClientRect();
        if (!width || !height) return;
        const scale = Math.min(
          window.devicePixelRatio || 1,
          2,
          1600 / Math.max(width, height),
          Math.sqrt(1_200_000 / (width * height)),
        );
        const w = Math.max(1, Math.round(width * scale)),
          h = Math.max(1, Math.round(height * scale));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          gl.viewport(0, 0, w, h);
        }
      },
      draw(shot: Shot, frame: number, hasDepth: boolean, captioned = false) {
        if (gl.isContextLost()) return false;
        const aspect = canvas.width / canvas.height;
        const t = frame / Math.max(1, shot.frames - 1);
        const move = cameraMove(shot);
        const zoom = move?.zoom ?? 0,
          x = move?.panX ?? 0,
          y = move?.panY ?? 0;
        const active = hasDepth && shot.direction !== "still";
        const contain = shot.fit === "contain";
        const crop = shot.cropPosition ?? centerCrop;
        const inset = active ? 0.72 : 1;
        const sign =
          shot.direction === "left" || shot.direction === "diagonal-back"
            ? -1
            : 1;
        const travel = sign * shot.intensity * ((2 * frame) / shot.frames - 1);
        gl.uniform2f(
          uniform.coverSpan,
          Math.min(1, aspect / imageAspect),
          Math.min(1, imageAspect / aspect),
        );
        gl.uniform2f(
          uniform.insideSpan,
          inset * Math.min(1, imageAspect / aspect),
          inset * Math.min(1, aspect / imageAspect),
        );
        gl.uniform2f(uniform.crop, crop.x, crop.y);
        gl.uniform2f(uniform.pan, (t - 0.5) * x, (t - 0.5) * y);
        gl.uniform1f(
          uniform.zoom,
          (1 + Math.max(Math.abs(x), Math.abs(y))) *
            (1 + Math.abs(zoom) * (zoom < 0 ? 1 - t : t)),
        );
        gl.uniform2f(
          uniform.travel,
          travel,
          shot.direction.startsWith("diagonal") ? travel : 0,
        );
        gl.uniform1f(uniform.relief, active ? 1 : 0);
        gl.uniform1f(uniform.panelAspect, contain ? aspect : imageAspect);
        gl.uniform1i(uniform.layered, active && shot.lama ? 1 : 0);
        gl.uniform1i(uniform.contain, contain ? 1 : 0);
        gl.uniform1i(uniform.captioned, captioned ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return true;
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
