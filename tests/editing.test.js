import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ort from 'onnxruntime-node';
import autoEdit from '../electron/auto-edit.cjs';
import { applyCutPlan, createCutPlan } from '../src/cut-plan.js';
import { gradeFilter, normalizeGrade } from '../electron/color-grade.mjs';
import captions from '../electron/captions.cjs';
import { outgoingSource, setTransformKeyframe, setTransition, transformAt } from '../electron/timeline-effects.mjs';

const { removePauses, validateTimeline } = autoEdit;

function projectWithTwoClips() {
  return {
    canvas: { frameRate: 30 },
    duration: 11,
    media: [{ id: 'example', path: 'synthetic.mp4', duration: 12, hasVideo: true, hasAudio: false }],
    clips: [
      { id: 'take', name: 'Take', trackId: 'video-main', mediaId: 'example', start: 1, sourceStart: 3, sourceEnd: 9 },
      { id: 'broll', name: 'B-roll', trackId: 'video-main', mediaId: 'example', start: 9, sourceStart: 10, sourceEnd: 12 },
    ],
  };
}

test('automatic editing closes timeline gaps while preserving silent footage', async () => {
  const project = projectWithTwoClips();
  const before = structuredClone(project);
  const result = await removePauses(project);
  assert.equal(result.changed, true);
  assert.deepEqual(result.stats, { pauseCount: 0, gapCount: 2, secondsRemoved: 3, preservedQuiet: 2, duration: 8 });
  assert.deepEqual(result.project.clips.map(({ start, sourceStart, sourceEnd }) => [start, sourceStart, sourceEnd]),
    [[0, 3, 9], [6, 10, 12]]);
  assert.deepEqual(project, before);
});

test('automatic editing reports projects that would export incorrectly', () => {
  const project = projectWithTwoClips();
  project.clips[1].start = 6;
  assert.throws(() => validateTimeline(project), /overlap/);
  project.clips[1].trackId = 'overlay-1';
  assert.throws(() => validateTimeline(project), /main track/);
});

test('canceling automatic editing leaves the original timeline intact', async () => {
  const project = projectWithTwoClips();
  const before = structuredClone(project);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(removePauses(project, { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(project, before);
});

test('cut plans use timeline times and preserve source offsets when applied', () => {
  const project = projectWithTwoClips();
  const plan = createCutPlan(project, { id: 'take', reason: 'Tighten the take', keep: [{ start: 2, end: 3 }, { start: 5, end: 7 }] });
  assert.equal(plan.removed, 3);
  const edited = applyCutPlan(project, plan);
  assert.deepEqual(edited.clips.map(({ start, sourceStart, sourceEnd }) => [start, sourceStart, sourceEnd]),
    [[1, 4, 5], [2, 7, 9], [6, 10, 12]]);
  assert.equal(project.clips.length, 2);
});

test('cut plans reject overlapping keep ranges', () => {
  const project = projectWithTwoClips();
  assert.throws(() => createCutPlan(project, { id: 'take', reason: 'Tighten the take', keep: [{ start: 2, end: 4 }, { start: 3, end: 5 }] }),
    /non-overlapping/);
});

test('the bundled speech model runs locally on the CPU', async () => {
  const bytes = await readFile(new URL('../electron/models/silero_vad.onnx', import.meta.url));
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['cpu'], intraOpNumThreads: 1 });
  try {
    const result = await session.run({
      input: new ort.Tensor('float32', new Float32Array(576), [1, 576]),
      state: new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]),
      sr: new ort.Tensor('int64', BigInt64Array.of(16000n), []),
    });
    assert(result.output.data[0] >= 0 && result.output.data[0] < 0.1);
    assert.deepEqual(result.stateN.dims, [2, 1, 128]);
  } finally {
    await session.release();
  }
});

test('transform keyframes interpolate in source time and keep their position after a timeline move', () => {
  const clip = { id: 'visual', start: 10, sourceStart: 3, sourceEnd: 8, trackId: 'video-main' };
  const frames = setTransformKeyframe(clip, 10, { x: 0, y: 0, scale: 100 });
  const animation = setTransformKeyframe({ ...clip, keyframes: frames }, 14, { x: 40, y: -10, scale: 140 });
  assert.deepEqual(transformAt(animation, 5), { x: 20, y: -5, scale: 120 });
  assert.deepEqual(setTransformKeyframe({ ...clip, start: 20, keyframes: frames }, 24, { x: 40, y: -10, scale: 140 }), animation);
  assert.throws(() => setTransformKeyframe(clip, 16, { x: 0, y: 0, scale: 100 }), /inside/);
});

test('incoming transitions use source handles or hold the final frame without moving a cut', () => {
  const clip = { id: 'visual', start: 10, sourceStart: 3, sourceEnd: 8, trackId: 'video-main' };
  assert.deepEqual(setTransition(clip, 'dissolve', 0.5, 30), { type: 'dissolve', duration: 0.5 });
  assert.equal(clip.start, 10);
  assert.equal(outgoingSource(clip, { duration: 9 }, 15, 0.5, 30).sourceStart, 8);
  const held = outgoingSource(clip, { duration: 8 }, 15, 0.5, 30);
  assert.ok(Math.abs(held.sourceStart - (8 - 1 / 30)) < 0.001);
  assert.equal(held.sourceEnd, 8);
});

test('offline caption parsing keeps Unicode text and clips cues to the available audio', () => {
  const sample = '1\r\n00:00:01,200 --> 00:00:03,500\r\nSalut\r\nle monde !\r\n\r\n2\r\n00:00:03,500 --> 00:00:04,900\r\n[Music]\r\n';
  assert.deepEqual(captions.readCaptions(sample, 2.5), [{ start: 1.2, end: 2.5, text: 'Salut le monde !' }]);
});

test('color grading keeps legacy clips neutral and validates all adjustable values', () => {
  assert.deepEqual(normalizeGrade(), { exposure: 0, contrast: 100, saturation: 100 });
  assert.equal(gradeFilter(), undefined);
  assert.equal(gradeFilter({ exposure: 1, contrast: 110, saturation: 0 }), 'brightness(2) contrast(110%) saturate(0%)');
  assert.throws(() => normalizeGrade({ exposure: Infinity }), /out of range/);
  assert.throws(() => normalizeGrade({ saturation: -1 }), /out of range/);
});
