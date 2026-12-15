import { useEffect, useRef, useState } from 'react';

const vertexSource = `#version 300 es
out vec2 uv;
void main() {
  const vec2 corners[3] = vec2[3](vec2(-1., -1.), vec2(3., -1.), vec2(-1., 3.));
  vec2 corner = corners[gl_VertexID];
  gl_Position = vec4(corner, 0., 1.);
  uv = vec2(corner.x + 1., 1. - corner.y) * .5;
}`;

const fragmentSource = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D frame;
uniform sampler3D cube;
uniform vec3 domainMin;
uniform vec3 domainMax;
uniform int size;
in vec2 uv;
out vec4 color;
vec3 samplePlane(ivec3 lo, ivec3 hi, vec2 f, int z) {
  vec3 left = mix(texelFetch(cube, ivec3(lo.x, lo.y, z), 0).rgb, texelFetch(cube, ivec3(lo.x, hi.y, z), 0).rgb, f.y);
  vec3 right = mix(texelFetch(cube, ivec3(hi.x, lo.y, z), 0).rgb, texelFetch(cube, ivec3(hi.x, hi.y, z), 0).rgb, f.y);
  return mix(left, right, f.x);
}
void main() {
  vec4 inputColor = texture(frame, uv);
  vec3 p = clamp((inputColor.rgb - domainMin) / (domainMax - domainMin), 0., 1.) * float(size - 1);
  ivec3 lo = ivec3(p);
  ivec3 hi = min(lo + 1, ivec3(size - 1));
  vec3 f = fract(p);
  color = vec4(mix(samplePlane(lo, hi, f.xy, lo.z), samplePlane(lo, hi, f.xy, hi.z), f.z), inputColor.a);
}`;

function createRenderer(gl, lut) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);

  const frame = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, frame);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const cube = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, cube);
  const rgba = new Float32Array(lut.size ** 3 * 4);
  for (let i = 0; i < rgba.length / 4; i += 1) {
    rgba[i * 4] = lut.values[i * 3];
    rgba[i * 4 + 1] = lut.values[i * 3 + 1];
    rgba[i * 4 + 2] = lut.values[i * 3 + 2];
    rgba[i * 4 + 3] = 1;
  }
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.FLOAT, rgba);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.uniform1i(gl.getUniformLocation(program, 'frame'), 0);
  gl.uniform1i(gl.getUniformLocation(program, 'cube'), 1);
  gl.uniform1i(gl.getUniformLocation(program, 'size'), lut.size);
  gl.uniform3fv(gl.getUniformLocation(program, 'domainMin'), lut.domainMin);
  gl.uniform3fv(gl.getUniformLocation(program, 'domainMax'), lut.domainMax);
  gl.activeTexture(gl.TEXTURE0);
  return {
    draw(source) {
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteTexture(frame);
      gl.deleteTexture(cube);
      gl.deleteProgram(program);
    },
  };
}

export function LutPreview({ source, lut, className, style }) {
  const canvas = useRef(null);
  const [state, setState] = useState('loading');
  useEffect(() => {
    const surface = canvas.current;
    const media = source.current;
    const gl = surface.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true });
    let renderer;
    try {
      if (!gl) throw new Error('WebGL2 unavailable');
      renderer = createRenderer(gl, lut);
    } catch {
      setState('unavailable');
      return;
    }

    let callback;
    let failed = false;
    let drawn = false;
    const onFailure = () => {
      failed = true;
      setState('unavailable');
    };
    const draw = () => {
      if (failed) return;
      const width = media.videoWidth ?? media.naturalWidth;
      const height = media.videoHeight ?? media.naturalHeight;
      if (!width || !height || (media.readyState !== undefined && media.readyState < 2)) return;
      const scale = Math.min(1, 1080 / Math.max(width, height));
      const fitWidth = Math.max(1, Math.round(width * scale));
      const fitHeight = Math.max(1, Math.round(height * scale));
      if (surface.width !== fitWidth) surface.width = fitWidth;
      if (surface.height !== fitHeight) surface.height = fitHeight;
      try {
        renderer.draw(media);
        if (!drawn) setState('ready');
        drawn = true;
      } catch {
        onFailure();
      }
    };
    const nextFrame = () => {
      draw();
      if (!failed) callback = media.requestVideoFrameCallback(nextFrame);
    };
    const events = ['load', 'loadeddata', 'seeked'];
    for (const event of events) media.addEventListener(event, draw);
    surface.addEventListener('webglcontextlost', onFailure);
    setState('loading');
    if (media.requestVideoFrameCallback) callback = media.requestVideoFrameCallback(nextFrame);
    draw();
    return () => {
      for (const event of events) media.removeEventListener(event, draw);
      surface.removeEventListener('webglcontextlost', onFailure);
      if (callback !== undefined) media.cancelVideoFrameCallback(callback);
      renderer.dispose();
    };
  }, [source, lut]);

  return <>
    <canvas ref={canvas} className={className + ' lut-preview'} style={{ ...style, visibility: state === 'ready' ? 'visible' : 'hidden' }}
      data-lut-preview={state} aria-hidden="true" />
    {state === 'unavailable' && <small className="lut-preview-warning">LUT applied during export</small>}
  </>;
}
