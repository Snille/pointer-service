import { InputError } from './validation.js';

// MCP over streamable HTTP (JSON answers, no server-sent events). Same core logic as the REST API.
const definitions = [
  ['list_targets', 'List targets', 'List the places the pointers know, with their aims. Optional query filters by name or title.',
    { query: { type: 'string' } }, []],
  ['list_pointers', 'List pointers', 'List the laser pointers and whether each is online.', {}, []],
  ['point_at', 'Point at target', 'Point a laser at a known target. A target is a Storage System location_id (for example IVAR-A-H3-P2) or a free name. Uses the first online pointer in the preferred order; all=true lights every pointer that can reach it. Give targets (a list) instead of target to show several places in turn: each for seconds, the list rounds times, then back to the first.',
    { target: { type: 'string' }, targets: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 }, seconds: { type: 'number', minimum: 0.5, maximum: 60 }, rounds: { type: 'integer', minimum: 0, maximum: 10 }, all: { type: 'boolean' } }, []],
  ['point_raw', 'Point at angles', 'Move one pointer to pan and tilt angles (degrees 0-180, steps of 0.1) and switch its laser on. Park is 90/90.',
    { pointer: { type: 'string' }, pan: { type: 'number', minimum: 0, maximum: 180 }, tilt: { type: 'number', minimum: 0, maximum: 180 } }, ['pointer', 'pan', 'tilt']],
  ['laser_off', 'Laser off', 'Switch the laser off on one pointer, or on all pointers when pointer is left out.',
    { pointer: { type: 'string' } }, []]
];
const tools = definitions.map(([name, title, description, properties, required]) => ({
  name, title, description, inputSchema: { type: 'object', properties, required }
}));
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const result = payload => ({ content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], structuredContent: payload });
const toolError = message => ({ content: [{ type: 'text', text: message }], isError: true });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

export async function handleMcp(message, service, version) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return failure(null, -32600, 'Invalid JSON-RPC message.');
  if (message.id === undefined || typeof message.method !== 'string') return null; // A notification: no answer.
  const { id, method } = message;
  const success = value => ({ jsonrpc: '2.0', id, result: value });
  if (method === 'initialize') return success({
    protocolVersion: versions.includes(message.params?.protocolVersion) ? message.params.protocolVersion : versions[0],
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'pointer-service', title: 'Pointer Service', version },
    instructions: 'Laser pointers that show where things are in the workshop. Use point_at with a target name; call list_targets when you do not know the name. A Storage System location_id is a valid target name. You cannot see the dot: ask the person whether it landed right. The laser switches itself off after its timeout; call laser_off when done.'
  });
  if (method === 'ping') return success({});
  if (method === 'tools/list') return success({ tools });
  if (method !== 'tools/call') return failure(id, -32601, `Method not found: ${method}`);
  const name = message.params?.name;
  if (!tools.some(t => t.name === name)) return failure(id, -32602, 'Unknown tool.');
  const args = message.params?.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) return success(toolError('arguments must be an object.'));
  try {
    if (name === 'list_targets') {
      const targets = service.listTargets(args.query);
      return success(result({ count: targets.length, targets }));
    }
    if (name === 'list_pointers') {
      const pointers = await service.listPointers();
      return success(result({ count: pointers.length, pointers }));
    }
    if (name === 'point_at') return success(result(args.targets !== undefined
      ? await service.pointAtTargets(args.targets, { all: args.all === true, seconds: args.seconds, rounds: args.rounds })
      : await service.pointAt(args.target, { all: args.all === true })));
    if (name === 'point_raw') return success(result(await service.pointRaw(args.pointer, args.pan, args.tilt)));
    return success(result(await service.laserOff(args.pointer)));
  } catch (error) {
    if (!(error instanceof InputError)) console.error('MCP tool failed:', error);
    const detail = error.details ? `\n${JSON.stringify(error.details, null, 2)}` : '';
    return success(toolError(error instanceof InputError ? error.message + detail : 'The tool failed.'));
  }
}
