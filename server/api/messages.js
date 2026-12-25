import { ring } from '../lib/bell.js';
import { append, chatId, listAfter, readIndex } from '../lib/chats.js';
import { fileLabel } from '../lib/files.js';
import { afterFrom, HttpError, readJson, route } from '../lib/http.js';
import { pushToPhone } from '../lib/push.js';

export const GET = route(['claude'], async (request) => {
  const query = new URL(request.url).searchParams;
  return { messages: await listAfter(chatId(query.get('chat')), afterFrom(query)) };
});

export const POST = route(['claude', 'phone'], async (request, role) => {
  const body = await readJson(request);
  const chat = chatId(body.chat);
  const known = (await readIndex()).find((c) => c.id === chat);
  if (!known) throw new HttpError(404, 'This chat does not exist');
  const { message, duplicate } = await append(chat, role, body);
  if (role === 'phone') {
    await ring('pc');
    return { message };
  }
  const [push] = await Promise.all([
    duplicate ? 'duplicate' : pushToPhone({ chat, title: known.title, ...message, text: message.text || fileLabel(message.file) }), ring('phone'),
  ]);
  return { message, push };
});
