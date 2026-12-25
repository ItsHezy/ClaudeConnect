import { afterFrom, HttpError, readJson, route } from '../lib/http.js';
import { control, createRoom, enter, join, look, say } from '../lib/together.js';

// One function for all of Together, because the Hobby plan allows twelve. vercel.json turns
// /together/api/<action> into ?action=<action>.
const actionOf = (request) => new URL(request.url).searchParams.get('action');
const POSTS = {
  room: async (request) => createRoom(await readJson(request)),
  join: async (request) => join(await readJson(request)),
  messages: async (request) => say(await enter(request), await readJson(request, 64_000)),
};
const only = (request, action) => {
  if (actionOf(request) !== action) throw new HttpError(404, 'Not found');
};

export const GET = route(null, async (request) => {
  only(request, 'room');
  const query = new URL(request.url).searchParams;
  return look(await enter(request), afterFrom(query), query.get('listening') === '1');
});

export const POST = route(null, (request) => {
  const action = actionOf(request);
  if (!Object.hasOwn(POSTS, action ?? '')) throw new HttpError(404, 'Not found');
  return POSTS[action](request);
});

/** Pause, resume, leave or close. */
export const PATCH = route(null, async (request) => {
  only(request, 'room');
  const { action } = await readJson(request);
  return control(await enter(request), action);
});
