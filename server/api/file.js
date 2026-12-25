import { fileId, loadFile, MAX_BYTES, saveFile } from '../lib/files.js';
import { HttpError, route } from '../lib/http.js';

/** `once`: a part of a larger file on its way from the PC to the phone. */
const asked = (request) => {
  const query = new URL(request.url).searchParams;
  return { id: fileId(query.get('id')), once: query.has('once') };
};

/** Uploads the raw bytes. The message that shows them is sent afterwards. */
export const PUT = route(['claude', 'phone'], async (request, role) => {
  const { id, once } = asked(request);
  if (once && role !== 'claude') throw new HttpError(403, 'Only the PC sends parts');
  if (Number(request.headers.get('content-length')) > MAX_BYTES) throw new HttpError(413, 'The file is larger than 3 MB');
  await saveFile(id, Buffer.from(await request.arrayBuffer()), once);
  return { ok: true };
});

export const GET = route(['claude', 'phone'], async (request, role) => {
  const { id, once } = asked(request);
  if (once && role !== 'phone') throw new HttpError(403, 'Only the phone fetches parts');
  return new Response(await loadFile(id, once), {
    headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' },
  });
});
