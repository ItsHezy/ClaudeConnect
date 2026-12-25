// Tools for chats the keeper opens: the list of steps and the browser of the desktop app. The app gives Claude such tools in its own chats,
// Claude Code alone does not. The keeper answers the calls itself, so this needs no process of its own. The phone draws the list from the
// transcript, see followPlan. The browser is in browser.mjs.
import * as browser from './browser.mjs';

export const SERVER = 'pocket';
export const TOOL = `mcp__${SERVER}__update_plan`;
export const LOOK = `mcp__${SERVER}__${browser.LOOK}`;
export const BROWSER = `mcp__${SERVER}__${browser.USE}`;
export const CONFIG = JSON.stringify({ mcpServers: { [SERVER]: { type: 'sdk', name: SERVER } } });

const step = {
  type: 'object', required: ['content', 'status'],
  properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } },
};
const UPDATE_PLAN = {
  name: 'update_plan',
  description: `The list of steps the user sees under your latest message. They follow your work on it from their phone, so keep one for every request that edits files or runs more than one command.
- Never spend a message on this tool alone: call it together with the tool call that does the work.
- First call, with the very first tool call of the turn: {"intro": one short sentence saying what you are about to do, "items": the whole plan in order}. Short imperative phrases of at most 7 words in the user's language, the step you start with "in_progress", the rest "pending".
- Next step: {"advance": true}. It completes the step in progress and starts the next one. Start the last step before you write your final answer and leave it in progress, the app checks it off when your turn ends.
- Out of order: {"done": [2], "start": 4}, counted from 1. New plan: {"items": [...]} again.
Do not write the plan in your message as well.`,
  inputSchema: {
    type: 'object',
    properties: {
      intro: { type: 'string' }, items: { type: 'array', items: step, minItems: 1, maxItems: 12 }, advance: { type: 'boolean' },
      done: { type: 'array', items: { type: 'number' } }, start: { type: 'number' },
    },
  },
  annotations: { readOnlyHint: true },
  _meta: { 'anthropic/alwaysLoad': true },
};

/** Answers one message of the MCP protocol. */
export async function reply({ id = 0, method, params }, chat = '') {
  const result = await {
    initialize: () => ({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '1.0.0' } }),
    'tools/list': () => ({ tools: [UPDATE_PLAN, ...browser.TOOLS] }),
    'tools/call': () => (params.name === UPDATE_PLAN.name ? { content: [{ type: 'text', text: 'Shown.' }] } : browser.call(chat, params.name, params.arguments)),
  }[method]?.() ?? {};
  return { jsonrpc: '2.0', id, result };
}
