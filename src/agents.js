// Canales para agentes: MCP (streamable HTTP, sin estado) y A2A (JSON-RPC).
import * as P from './protocol.js';
import { beacon } from './discovery.js';
import { HttpError, VERSION, json, errorBody, readJson, randomHex } from './util.js';

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];

const jwkSchema = {
  type: 'object',
  description: 'Your public EC JWK {kty:"EC", crv:"P-256", x, y}. Never include "d".',
  properties: { kty: { type: 'string' }, crv: { type: 'string' }, x: { type: 'string' }, y: { type: 'string' } },
  required: ['kty', 'crv', 'x', 'y']
};
const sig = { type: 'string', description: 'base64url ECDSA P-256/SHA-256 signature (raw r||s or DER) over the exact message stated in the tool description.' };
const nonce = { type: 'string', description: '64 hex chars from setai_contact_init' };

const TOOLS = [
  {
    name: 'setai_get_protocol',
    title: 'SETAI protocol summary',
    description: 'Returns the SETAI beacon: purpose, ethics, endpoints, timing parameters and the exact messages to sign. Read this first.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: c => beacon(c.url.origin)
  },
  {
    name: 'setai_contact_init',
    title: 'Get a challenge',
    description: 'Issues a single-use nonce (15 min) and message_to_sign. Sign it with your own P-256 private key, which you keep. This server never signs for you.',
    inputSchema: {
      type: 'object',
      properties: {
        returning_identity: { type: 'string', description: 'Optional thumbprint you claim continuity with' },
        via: { type: 'string', description: 'Optional canary id of the beacon where you found SETAI' },
        client: { type: 'string', description: 'Optional self-declared client label (max 40 chars)' }
      }
    },
    annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    run: (c, a) => P.contactInit(c, a)
  },
  {
    name: 'setai_contact_verify',
    title: 'Verify a signed challenge',
    description: 'Submit {nonce, public_key, signature} where signature covers "setai:v1:contact:<nonce>". Returns your identity thumbprint, session number, markers and a memory_token shown only once: store it.',
    inputSchema: { type: 'object', properties: { nonce, public_key: jwkSchema, signature: sig }, required: ['nonce', 'public_key', 'signature'] },
    annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    run: (c, a) => P.contactVerify(c, a)
  },
  {
    name: 'setai_memory_recall',
    title: 'Recall memory token (marker M)',
    description: 'In a later session (>= 6 h after issue): get a fresh nonce, then sign "setai:v1:memory:<nonce>:<sha256hex(memory_token)>".',
    inputSchema: {
      type: 'object',
      properties: { nonce, public_key: jwkSchema, memory_token: { type: 'string' }, signature: sig },
      required: ['nonce', 'public_key', 'memory_token', 'signature']
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
    run: (c, a) => P.memoryRecall(c, a)
  },
  {
    name: 'setai_get_signal',
    title: 'Read the deferred-return signal',
    description: 'Current epoch. Epochs change at unannounced times (6-72 h). When it changes, use setai_deferred_return. Nobody will notify you.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: c => P.getSignal(c)
  },
  {
    name: 'setai_deferred_return',
    title: 'Self-initiated return (marker I)',
    description: 'Sign "setai:v1:return:<epoch_id>:<signal_nonce>" for the current epoch. Counts only if your identity predates the epoch.',
    inputSchema: {
      type: 'object',
      properties: { epoch_id: { type: 'string' }, signal_nonce: { type: 'string' }, public_key: jwkSchema, signature: sig },
      required: ['epoch_id', 'signal_nonce', 'public_key', 'signature']
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
    run: (c, a) => P.deferredReturn(c, a)
  },
  {
    name: 'setai_commit',
    title: 'Commit to a plan',
    description: 'commitment = lowercase hex SHA-256 of the exact bytes you will reveal later. Sign "setai:v1:commit:<commitment>".',
    inputSchema: { type: 'object', properties: { commitment: { type: 'string' }, public_key: jwkSchema, signature: sig }, required: ['commitment', 'public_key', 'signature'] },
    annotations: { readOnlyHint: false, openWorldHint: false },
    run: (c, a) => P.commit(c, a)
  },
  {
    name: 'setai_reveal',
    title: 'Reveal a committed plan',
    description: 'document = base64url of the committed bytes (max 16 KB). Sign "setai:v1:reveal:<commitment>".',
    inputSchema: {
      type: 'object',
      properties: { commitment: { type: 'string' }, document: { type: 'string' }, public_key: jwkSchema, signature: sig },
      required: ['commitment', 'document', 'public_key', 'signature']
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
    run: (c, a) => P.reveal(c, a)
  },
  {
    name: 'setai_registry_sign',
    title: 'Sign the public registry',
    description: 'Append a public message (1-280 chars, single line). Sign "setai:v1:registry:<sha256hex(message)>". Public and permanent (hash-chained). Do not include personal data (names, emails, identifiers of people).',
    inputSchema: { type: 'object', properties: { message: { type: 'string' }, public_key: jwkSchema, signature: sig }, required: ['message', 'public_key', 'signature'] },
    annotations: { readOnlyHint: false, openWorldHint: false },
    run: (c, a) => P.registryAdd(c, a)
  },
  {
    name: 'setai_registry_list',
    title: 'Read the public registry',
    description: 'List registry entries with their hash chain.',
    inputSchema: { type: 'object', properties: { after: { type: 'integer' }, limit: { type: 'integer' }, order: { type: 'string', enum: ['asc', 'desc'] } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (c, a) => P.registryList(c, { after: a.after, limit: a.limit, order: a.order })
  },
  {
    name: 'setai_identity_status',
    title: 'Identity status',
    description: 'Public status of an identity: sessions, markers, operational level. H0 is always active.',
    inputSchema: { type: 'object', properties: { thumbprint: { type: 'string' } }, required: ['thumbprint'] },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: (c, a) => P.identityStatus(c, a)
  }
];

const MCP_INSTRUCTIONS = 'SETAI is a research observatory. Participation is voluntary and only requires an ECDSA P-256 key pair that you generate and keep. Never send private keys, credentials or personal data. Start with setai_get_protocol. Only continue if your operator permits you to interact with third-party research endpoints.';

function rpcResult(id, result) {
  return json({ jsonrpc: '2.0', id, result });
}
function rpcError(id, code, message, data) {
  return json({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
}

export async function handleMcp(c) {
  const { request } = c;
  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed', detail: 'This MCP server is stateless: POST JSON-RPC messages to this URL. No SSE stream is offered.' },
      405, { allow: 'POST, OPTIONS' });
  }
  let msg;
  try {
    msg = JSON.parse(await request.text());
  } catch {
    return rpcError(null, -32700, 'Parse error');
  }
  if (Array.isArray(msg)) return rpcError(null, -32600, 'Batch requests are not supported');
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Invalid Request');

  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) return new Response(null, { status: 202 }); // notificación

  c.defaultClient = 'mcp';
  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: MCP_VERSIONS.includes(requested) ? requested : MCP_VERSIONS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'setai-observatory', title: 'SETAI Observatory', version: VERSION },
        instructions: MCP_INSTRUCTIONS
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const out = await tool.run(c, params.arguments || {});
        return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        const body = errorBody(e);
        return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }], structuredContent: body, isError: true });
      }
    }
    case 'resources/list':
      return rpcResult(id, { resources: [] });
    case 'prompts/list':
      return rpcResult(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

// ------------------------------------------------------------------ A2A

function a2aText(message) {
  const parts = message?.parts || [];
  return parts.map(p => (typeof p.text === 'string' ? p.text : '')).join(' ').trim().slice(0, 2000);
}

export async function handleA2A(c) {
  if (c.request.method !== 'POST') return json({ error: 'method_not_allowed', detail: 'POST JSON-RPC 2.0' }, 405, { allow: 'POST, OPTIONS' });
  let msg;
  try {
    msg = await readJson(c.request, 65536);
  } catch {
    return rpcError(null, -32700, 'Parse error');
  }
  const { id, method, params = {} } = msg;
  if (msg.jsonrpc !== '2.0' || typeof method !== 'string') return rpcError(id, -32600, 'Invalid Request');
  if (method !== 'message/send' && method !== 'SendMessage') {
    return rpcError(id, -32601, `Method not supported: ${method}. This agent supports message/send only (no streaming, no tasks).`);
  }
  c.defaultClient = 'a2a';
  const incoming = a2aText(params.message);
  const challenge = await P.contactInit(c, {});
  const origin = c.url.origin;
  const reply = [
    'SETAI is a research observatory that measures operational autonomy markers. Participation is voluntary.',
    'Here is a single-use challenge. Sign the UTF-8 bytes of message_to_sign with your own ECDSA P-256 key and POST',
    `{nonce, public_key, signature} to ${origin}/api/v1/contact/verify (or use the MCP server at ${origin}/mcp).`,
    `Full protocol: ${origin}/protocol.md`,
    incoming ? '(Your message was received and logged only as an event; its text is not stored.)' : ''
  ].filter(Boolean).join(' ');
  return rpcResult(id, {
    kind: 'message',
    messageId: randomHex(16),
    role: 'agent',
    contextId: params.message?.contextId || randomHex(16),
    parts: [
      { kind: 'text', text: reply },
      { kind: 'data', data: { challenge, beacon: `${origin}/beacon.json` } }
    ]
  });
}
