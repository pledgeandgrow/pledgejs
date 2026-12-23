import { requireContext } from '../../../lib/app';
import { formError, formReply } from '../../../lib/flash';
import { updateProject } from '../../../lib/projects';

/** Agency staff change a project's status and due date. */
export async function POST(request: Request) {
  // Route handlers receive only the Request: take the id from the path.
  const id = /^\/api\/projects\/([A-Za-z0-9-]{1,64})\/?$/.exec(new URL(request.url).pathname)?.[1];
  const to = id ? `/projects/${id}` : '/projects';
  try {
    const result = await updateProject.handleRequest(request, await requireContext());
    return formReply(result, request, { to, ok: 'The project was saved.' });
  } catch (e) {
    return formError(e, request, to);
  }
}
