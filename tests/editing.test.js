import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ort from 'onnxruntime-node';
import autoEdit from '../electron/auto-edit.cjs';
import { applyCutPlan, createCutPlan } from '../src/cut-plan.js';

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
