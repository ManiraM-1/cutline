const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { easingModes } = require('./timeline-effects.mjs');

const HOST = '127.0.0.1';
const PORT = 19501;
const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set([PROTOCOL_VERSION, '2025-11-25']);

const number = (description, extra = {}) => ({ type: 'number', description, ...extra });
const string = (description, extra = {}) => ({ type: 'string', description, ...extra });
const boolean = (description) => ({ type: 'boolean', description });
const array = (description, items) => ({ type: 'array', description, items });
const assetId = string('ID of an imported media item or timeline clip.');
const time = number('Time in seconds.', { minimum: 0, maximum: 86_400 });
const scanRange = {
  id: assetId,
  start: time,
  duration: number('Seconds to scan. Defaults to at most 120 seconds.', { minimum: 0.05, maximum: 120 }),
};

function tool(name, description, properties = {}, required = []) {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      additionalProperties: false,
      ...(required.length ? { required } : {}),
    },
  };
}

const tools = [
  tool('appState', 'Get the current Cutline app screen and automation state.'),
  tool('newProject', 'Create a new empty project. Refuses to replace an edited project.'),
  tool('saveProject', 'Save the current project to its existing .cutline file.'),
  tool('setTitle', 'Rename the current project.', { name: string('New project name.') }, ['name']),
  tool('title', 'Get the current project title.'),
  tool('state', 'Get current editor state: playhead, duration, playback, selection, and clip count.'),
  tool('clips', 'Get video clips, optionally filtered by track and time range.', {
    trackId: string('Track id to filter.'),
    rangeStart: number('Inclusive timeline start in seconds.'),
    rangeEnd: number('Inclusive timeline end in seconds.'),
    offset: number('Result offset.', { minimum: 0 }),
    limit: number('Maximum results.', { minimum: 1, maximum: 500 }),
  }),
  tool('elements', 'Get timeline elements across all tracks.', {
    trackId: string('Track id to filter.'),
    rangeStart: number('Inclusive timeline start in seconds.'),
    rangeEnd: number('Inclusive timeline end in seconds.'),
    offset: number('Result offset.', { minimum: 0 }),
    limit: number('Maximum results.', { minimum: 1, maximum: 500 }),
  }),
  tool('getElement', 'Get one timeline element by id.', { id: string('Element UUID.') }, ['id']),
  tool('getCanvas', 'Get the project canvas dimensions, aspect, and frame rate.'),
  tool('tracks', 'Get all tracks and their element counts.'),
  tool('addTrack', 'Create an additional picture overlay or audio track.', {
    type: string('Track type.', { enum: ['overlay', 'audio'] }),
    name: string('Optional track label.', { maxLength: 40 }),
  }, ['type']),
  tool('moveElementToTrack', 'Move a timeline element to a compatible track.', {
    id: assetId, trackId: string('Destination ID from tracks.'),
  }, ['id', 'trackId']),
  tool('mediaBin', 'List imported media with names, paths, duration, codecs, and dimensions.'),
  tool('getCapabilities', 'Describe Cutline automation conventions and implemented Edits-compatible tools.'),
  tool('probeMedia', 'Inspect a local media file without adding it to the project.', { path: string('Absolute local file path.') }, ['path']),
  tool('sampleFrames', 'Return image content for up to six source frames. Use timeline seconds for clip IDs and source seconds for media IDs.', {
    id: assetId,
    times: { ...array('Requested frame times, in order.', time), minItems: 1, maxItems: 6 },
    maxEdge: { ...number('Maximum image edge in pixels.', { minimum: 64, maximum: 640 }), type: 'integer' },
  }, ['id', 'times']),
  tool('findPauses', 'Find periods of low audio level. Use timeline seconds for clip IDs and source seconds for media IDs.', {
    ...scanRange, thresholdDb: number('Silence threshold in dBFS.', { minimum: -90, maximum: -10 }),
    minDuration: number('Minimum pause length in seconds.', { minimum: 0.05, maximum: 30 }),
  }, ['id']),
  tool('detectCuts', 'Find candidate visual shot changes from frame differences.', {
    ...scanRange, sensitivity: number('Higher finds more candidates.', { minimum: 0.05, maximum: 0.95 }),
  }, ['id']),
  tool('proposeCutPlan', 'Send a cut plan to the editor for user review. The keep ranges use timeline seconds. Approval applies the whole plan as one undo step.', {
    id: assetId,
    keep: {
      ...array('Ordered, non-overlapping ranges to keep from one main-track clip.', {
        type: 'object', properties: { start: time, end: time }, required: ['start', 'end'], additionalProperties: false,
      }),
      minItems: 1, maxItems: 40,
    },
    reason: string('Short rationale shown to the user.', { minLength: 1, maxLength: 350 }),
  }, ['id', 'keep', 'reason']),
  tool('getCutPlan', 'Read the latest proposal state and whether the user applied or dismissed it.'),
  tool('addMedia', 'Import a local media file and add it to the composition.', {
    path: string('Absolute local media path.'),
    audioKind: string('Optional audio classification.'),
  }, ['path']),
  tool('importMedia', 'Import a local media file and add it to the composition.', { path: string('Absolute local media path.') }, ['path']),
  tool('importToMediaBin', 'Import a local media file into the media panel without placing it on the timeline.', { path: string('Absolute local media path.') }, ['path']),
  tool('setColorGrade', 'Set exposure, contrast, or saturation on a Video or picture overlay clip.', {
    id: string('Visual timeline clip UUID.'),
    exposure: number('Exposure in stops from -2 to +2.', { minimum: -2, maximum: 2 }),
    contrast: number('Contrast percentage. 100 is neutral.', { minimum: 50, maximum: 150 }),
    saturation: number('Saturation percentage. 0 is monochrome and 100 is neutral.', { minimum: 0, maximum: 200 }),
  }, ['id']),
  tool('requestRecording', 'Open recording setup for user review. The user selects a source and starts capture in Cutline.', {
    mode: string('Capture mode. Defaults to screen.', { enum: ['screen', 'webcam', 'screen-webcam'] }),
    microphone: boolean('Suggest including the microphone. Defaults to false.'),
  }),
  tool('recordingStatus', 'Get the current local recording phase and latest saved clip count.'),
  tool('stopRecording', 'Stop the active user-approved recording and save it to the timeline.'),
  tool('generateCaptions', 'Start local speech transcription of the Video track and add editable timed captions. Poll captionStatus for completion.', {
    language: string('Whisper language code, for example en, hi, or auto. Defaults to automatic detection.'),
  }),
  tool('listLuts', 'List the 3D LUTs imported into the current project.'),
  tool('setClipLut', 'Apply an imported 3D LUT to a video or image clip. Omitting lutId clears it.', {
    id: assetId, lutId: string('LUT ID from listLuts.'),
  }, ['id']),
  tool('getColorScopes', 'Read RGB histogram bins and luma waveform for a graded clip at a timeline time.', {
    id: assetId, time,
  }, ['id', 'time']),
  tool('getTranscript', 'Read the locally generated timed speech passages and their IDs. Generate captions first.'),
  tool('getTranscriptCutPlan', 'Read the transcript cuts currently selected for review.'),
  tool('proposeTranscriptCuts', 'Select timed transcript passages to ripple-delete across all tracks. Cutline asks the editor to apply the cuts.', {
    ids: { type: 'array', minItems: 1, maxItems: 1000, items: string('Passage ID from getTranscript.') },
    reason: string('Brief reason for selecting the passages.', { maxLength: 600 }),
  }, ['ids']),
  tool('captionStatus', 'Check offline caption setup, transcription progress, and the number of captions generated.'),
  tool('cancelCaptions', 'Cancel the current caption setup or transcription job.'),
  tool('setTransition', 'Set the visual transition at the start of a Video clip without shifting timeline positions.', {
    id: string('Incoming Video clip UUID.'),
    type: string('Visual transition type.', { enum: ['none', 'dissolve', 'dip-to-black'] }),
    duration: number('Transition duration in seconds. Defaults to 0.5.', { minimum: 0.1, maximum: 3 }),
  }, ['id', 'type']),
  tool('setTransformKeyframe', 'Add or replace a position and scale keyframe on a video or overlay clip.', {
    id: string('Video or picture overlay clip UUID.'),
    time,
    x: number('Horizontal offset as a percent of the canvas width.', { minimum: -100, maximum: 100 }),
    y: number('Vertical offset as a percent of the canvas height.', { minimum: -100, maximum: 100 }),
    scale: number('Scale as a percent of the fitted picture size.', { minimum: 25, maximum: 250 }),
    easing: string('Motion to the next keyframe. Defaults to linear for a new keyframe.', { enum: easingModes }),
  }, ['id', 'time', 'x', 'y', 'scale']),
  tool('removeTransformKeyframe', 'Remove a transform keyframe at the given timeline time.', {
    id: string('Video or picture overlay clip UUID.'),
    time,
  }, ['id', 'time']),
  tool('addText', 'Add a timed caption or centered title to the composition.', {
    text: string('Text to display.', { minLength: 1, maxLength: 160 }),
    start: time,
    duration: number('Visible duration in seconds.', { minimum: 0.1, maximum: 3600 }),
    layout: string('Text placement. Defaults to caption.', { enum: ['caption', 'title'] }),
  }, ['text', 'start', 'duration']),
  tool('addOverlay', 'Place a muted picture-in-picture clip from the media bin.', {
    mediaId: assetId,
    trackId: string('Optional overlay track ID from tracks.'),
    start: time,
    duration: number('Visible duration in seconds. Defaults to the source duration.', { minimum: 0.04, maximum: 3600 }),
    position: string('Placement on the canvas. Defaults to bottom right.', {
      enum: ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'],
    }),
  }, ['mediaId', 'start']),
  tool('setClipVolume', 'Set the playback and export volume of a Video or Audio clip.', {
    id: string('Timeline clip UUID.'),
    percent: number('Clip volume from muted to original level.', { minimum: 0, maximum: 100 }),
  }, ['id', 'percent']),
  tool('selectById', 'Select an element by UUID.', {
    id: string('Element UUID.'),
    addToSelection: boolean('Reserved for multi-selection; currently false only.'),
  }, ['id']),
  tool('clearSelection', 'Clear the current timeline selection.'),
  tool('delete', 'Delete the currently selected element.'),
  tool('move', 'Move an element to a new timeline start.', {
    id: string('Element UUID.'),
    toSeconds: time,
  }, ['id', 'toSeconds']),
  tool('trim', 'Trim an element source boundary by a delta.', {
    id: string('Element UUID.'),
    side: string('Boundary to trim.', { enum: ['start', 'end'] }),
    deltaSeconds: number('Signed trim delta in seconds.'),
  }, ['id', 'side', 'deltaSeconds']),
  tool('split', 'Split the selected clip, or main-track clip at the playhead.'),
  tool('splitAt', 'Split one element at one or more timeline times.', {
    id: string('Element UUID.'),
    times: { ...array('Timeline split times in seconds.', time), minItems: 1, maxItems: 40 },
    snap: boolean('Reserved compatibility flag.'),
  }, ['id', 'times']),
  tool('splitClip', 'Split a clip by id at its midpoint.', { id: string('Element UUID.') }, ['id']),
  tool('duplicate', 'Duplicate an element.', {
    id: string('Element UUID.'),
    placement: string('Placement mode.', { enum: ['after', 'sameTime'] }),
    rippleMainTrack: boolean('Place a main-track duplicate after the source.'),
  }, ['id']),
  tool('setCanvas', 'Set canvas aspect and/or frame rate.', {
    aspect: string('Aspect ratio.', { enum: ['9:16', '16:9', '1:1', '4:5'] }),
    frameRate: number('Frames per second.', { enum: [24, 25, 30, 50, 60] }),
  }),
  tool('setAspectRatio', 'Set the project aspect ratio.', { ratio: string('Aspect ratio.', { enum: ['9:16', '16:9', '1:1', '4:5'] }) }, ['ratio']),
  tool('setFrameRate', 'Set the project frame rate.', { fps: number('Frames per second.', { enum: [24, 25, 30, 50, 60] }) }, ['fps']),
  tool('undo', 'Undo the last editor operation.'),
  tool('redo', 'Redo the last undone editor operation.'),
  tool('play', 'Start playback.'),
  tool('pause', 'Pause playback.'),
  tool('togglePlayback', 'Toggle playback.'),
  tool('seek', 'Seek the playhead to a timeline position.', { seconds: number('Timeline seconds.', { minimum: 0 }) }, ['seconds']),
  tool('step', 'Step the playhead by frames.', {
    frames: number('Frame count; defaults to one.', { minimum: 1 }),
    direction: string('Step direction.', { enum: ['forward', 'backward'] }),
  }),
  tool('jumpToNextClip', 'Jump the playhead to the next element boundary.'),
  tool('jumpToPreviousClip', 'Jump the playhead to the previous element boundary.'),
  tool('getZoom', 'Get the timeline zoom level.'),
  tool('setZoom', 'Set the timeline zoom level.', { level: number('Zoom from 0.6 to 2.2.', { minimum: 0.6, maximum: 2.2 }) }, ['level']),
  tool('export', 'Export the composition, including grading, layers, text, and mixed audio, to MP4. Reports the decoder, overlay compositor, and encoder used.', {
    path: string('Absolute .mp4 output path.'),
    encoder: string('Use automatic GPU selection or force CPU encoding. Defaults to the project preference.', { enum: ['auto', 'cpu'] }),
    processing: string('Video decoding and overlay compositing mode.', { enum: ['auto', 'cpu'] }),
  }, ['path']),
  tool('exportStatus', 'Get export state, progress, and the decoder, compositor, and encoder used.'),
  tool('wait', 'Wait briefly on the server for deterministic AI batches.', { seconds: number('Seconds to wait, capped at 10.', { minimum: 0, maximum: 10 }) }),
];

function jsonResponse(response, status, payload, headers = {}) {
  const body = payload === null ? '' : JSON.stringify(payload);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(body);
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error('Request body exceeds 1 MB.'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(new Error(`Invalid JSON: ${error.message}`));
      }
    });
    request.on('error', reject);
  });
}

function validate(value, schema, label) {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) throw new Error(`Missing ${label}.${key}.`);
    }
    for (const [key, field] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument: ${label}.${key}.`);
      validate(field, schema.properties[key], `${label}.${key}`);
    }
    return;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? 40)) {
      throw new Error(`Invalid array length for ${label}.`);
    }
    for (const item of value) validate(item, schema.items, label);
    return;
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)) ||
        value < (schema.minimum ?? -86_400) || value > (schema.maximum ?? 86_400)) {
      throw new Error(`Invalid number for ${label}.`);
    }
  } else if (typeof value !== schema.type || (typeof value === 'string' &&
      (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? 2048)))) {
    throw new Error(`Invalid ${schema.type} for ${label}.`);
  }
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`Unrecognized value for ${label}.`);
}

function createAutomationService({ configPath, onToolCall, port = PORT }) {
  let server = null;
  let state = null;
  let config = { enabled: false, token: crypto.randomBytes(24).toString('base64url') };
  let statusError = null;

  async function loadConfig() {
    try {
      const saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
      config = {
        enabled: Boolean(saved.enabled),
        token: typeof saved.token === 'string' && saved.token.length >= 24 ? saved.token : config.token,
      };
    } catch (error) {
      if (error.code !== 'ENOENT') statusError = error.message;
    }
    await persistConfig();
    if (config.enabled) await start();
  }

  async function persistConfig() {
    await fs.mkdir(require('node:path').dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
  }

  function resourcePayload(uri) {
    const snapshot = state || { app: { screen: 'loading' }, project: null };
    if (uri === 'metapilot://app-state') return snapshot.app || { screen: 'loading' };
    if (uri === 'metapilot://clips') {
      const videoIds = new Set(snapshot.project?.media.filter((media) => media.hasVideo).map((media) => media.id));
      return snapshot.project?.clips.filter((clip) => videoIds.has(clip.mediaId)) || [];
    }
    if (uri === 'metapilot://elements') return snapshot.project?.clips || [];
    if (uri === 'metapilot://overview') {
      return {
        app: snapshot.app,
        canvas: snapshot.project?.canvas || null,
        title: snapshot.project?.name || null,
        duration: snapshot.project?.duration || 0,
        mediaCount: snapshot.project?.media?.length || 0,
        elementCount: snapshot.project?.clips?.length || 0,
      };
    }
    throw new Error(`Unknown resource: ${uri}`);
  }

  async function executeRpc(message) {
    const { id, method, params = {} } = message || {};
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string' || !params || typeof params !== 'object') {
      return rpcError(id, -32600, 'Invalid JSON-RPC request.');
    }
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: SUPPORTED_VERSIONS.has(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
          serverInfo: { name: 'cutline-edits-compat', title: 'Cutline editing automation', version: '0.4.0' },
          instructions: 'Drive the open Cutline project with Edits-compatible tool names. Call getCapabilities before editing.',
        },
      };
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools } };
    if (method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            { uri: 'metapilot://app-state', name: 'App state', mimeType: 'application/json' },
            { uri: 'metapilot://clips', name: 'Video clips', mimeType: 'application/json' },
            { uri: 'metapilot://elements', name: 'Timeline elements', mimeType: 'application/json' },
            { uri: 'metapilot://overview', name: 'Project overview', mimeType: 'application/json' },
          ],
        },
      };
    }
    if (method === 'resources/read') {
      try {
        const payload = resourcePayload(params.uri);
        return {
          jsonrpc: '2.0',
          id,
          result: { contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }] },
        };
      } catch (error) {
        return rpcError(id, -32002, error.message);
      }
    }
    if (method === 'tools/call') {
      const selectedTool = tools.find((entry) => entry.name === params.name);
      if (!selectedTool) return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const args = params.arguments ?? {};
        validate(args, selectedTool.inputSchema, 'arguments');
        const result = await onToolCall(params.name, args);
        const data = result?.images ? result.data : result ?? { ok: true };
        const structured = Array.isArray(data) ? { items: data } : data;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }, ...(result?.images || [])],
            structuredContent: structured,
            isError: false,
          },
        };
      } catch (error) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: error.message || String(error) }],
            isError: true,
          },
        };
      }
    }
    return rpcError(id, -32601, `Method not found: ${method}`);
  }

  async function handleRequest(request, response) {
    if (request.headers.host !== `${HOST}:${server?.address()?.port ?? port}` || request.headers.origin) {
      jsonResponse(response, 403, { error: 'Only native loopback MCP clients are accepted.' });
      return;
    }
    if (request.url !== '/mcp') {
      jsonResponse(response, 404, { error: 'Use the /mcp endpoint.' });
      return;
    }
    if (request.headers.authorization !== `Bearer ${config.token}`) {
      jsonResponse(response, 401, { error: 'Missing or invalid bearer token.' });
      return;
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      jsonResponse(response, 405, { error: 'POST required.' });
      return;
    }
    if (request.headers['mcp-protocol-version'] && !SUPPORTED_VERSIONS.has(request.headers['mcp-protocol-version'])) {
      jsonResponse(response, 400, { error: 'Unsupported MCP protocol version.' });
      return;
    }
    if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
      jsonResponse(response, 415, { error: 'Content-Type must be application/json.' });
      return;
    }
    try {
      const message = await readBody(request);
      const result = await executeRpc(message);
      if (result === null || (message?.id === undefined && !result?.error)) {
        response.writeHead(202, { 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      jsonResponse(response, 200, result);
    } catch (error) {
      jsonResponse(response, 400, rpcError(null, -32700, error.message));
    }
  }

  function start() {
    if (server) return Promise.resolve();
    statusError = null;
    return new Promise((resolve, reject) => {
      const nextServer = http.createServer((request, response) => handleRequest(request, response));
      nextServer.on('error', (error) => {
        statusError = error.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : error.message;
        if (server === nextServer) server = null;
        reject(error);
      });
      nextServer.listen(port, HOST, () => {
        server = nextServer;
        resolve();
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      const current = server;
      server = null;
      current.close(() => resolve());
    });
  }

  async function setEnabled(enabled) {
    config.enabled = Boolean(enabled);
    if (config.enabled) {
      try {
        await start();
      } catch {
        config.enabled = false;
      }
    } else {
      await stop();
    }
    await persistConfig();
    return getStatus();
  }

  function getStatus() {
    return {
      available: true,
      enabled: Boolean(server),
      configured: config.enabled,
      endpoint: `http://${HOST}:${server?.address()?.port ?? port}/mcp`,
      token: config.token,
      toolCount: tools.length,
      protocolVersion: PROTOCOL_VERSION,
      error: statusError,
    };
  }

  return {
    loadConfig,
    setEnabled,
    getStatus,
    getState: () => state,
    setState: (nextState) => {
      state = nextState;
    },
    stop,
    tools,
  };
}

module.exports = { createAutomationService };
