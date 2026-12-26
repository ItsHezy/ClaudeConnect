import { answerAsk } from '../lib/asks.js';
import { ring } from '../lib/bell.js';
import { chatId, readIndex } from '../lib/chats.js';
import { readJson, route } from '../lib/http.js';

/** Allows or denies one permission prompt, or answers a question with `answers`. Only the phone may do this, never the PC's own token. */
export const POST = route(['phone'], async (request) => {
  const body = await readJson(request);
  const chat = chatId(body.chat);
  const known = (await readIndex()).find((c) => c.id === chat);
  const answer = await answerAsk(known, body.id, body.allow, body.answers, body.always);
  await ring('pc');
  return { answer };
});
