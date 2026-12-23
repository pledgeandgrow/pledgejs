import { requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { deleteFile } from '../../../lib/projects';

/** Removes a file: its row and its stored bytes. */
export async function POST(request: Request) {
  try {
    const result = await deleteFile.handleRequest(request, await requireContext());
    const to = result.ok ? `/projects/${(result.data as { project_id: string }).project_id}` : '/projects';
    return formReply(result, request, { to, ok: 'The file was deleted.' });
  } catch (e) {
    return formError(e, request, '/projects');
  }
}
