import { downloadHandler } from '@pledgestack/kit';
import { downloadSecret, storage } from '../../lib/app';

/** Serves only URLs signed by signDownloadUrl (expiring HMAC); sandboxed, nosniff, no-store. */
export async function GET(request: Request) {
  return downloadHandler(storage, { secret: downloadSecret() })(request);
}
