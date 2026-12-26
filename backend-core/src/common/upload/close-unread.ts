import type { IncomingMessage, ServerResponse } from 'node:http';
import { UPLOAD_DISCARD_TIMEOUT_MS } from './upload.constants.js';

/**
 * Prepares the refusal of a request whose body has not been read: the answer
 * leaves at once and says that the connection closes, then what still arrives
 * is thrown away until the client closes, until more than `maxBytes` came, or
 * for UPLOAD_DISCARD_TIMEOUT_MS. Call it before the error that answers.
 *
 * Closing with the answer, as Node does, resets the connection while the
 * client is still sending, and the client can lose the answer
 * (https://www.rfc-editor.org/rfc/rfc9112#section-9.6). Not closing makes Node
 * read the body to its end. A client that sends more than `maxBytes` before it
 * looks for an answer is still cut off.
 *
 * It takes the place of `res.end` because Node closes the connection when the
 * response ends: the exception filter, which writes the answer, does not know.
 */
export function closeAfterReply(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
): void {
  res.setHeader('Connection', 'close');
  const end = res.end.bind(res) as () => ServerResponse;

  res.end = ((answer?: string | Uint8Array) => {
    if (answer !== undefined) res.write(answer);

    let hasEnded = false;
    const finish = () => {
      if (hasEnded) return;
      hasEnded = true;
      clearTimeout(timer);
      end();
    };
    const timer = setTimeout(finish, UPLOAD_DISCARD_TIMEOUT_MS);
    if (req.readableEnded || req.destroyed) {
      finish();
      return res;
    }
    let discarded = 0;
    req.once('close', finish);
    req.on('data', (chunk: Buffer) => {
      discarded += chunk.length;
      if (discarded > maxBytes) finish();
    });
    return res;
  }) as ServerResponse['end'];
}
