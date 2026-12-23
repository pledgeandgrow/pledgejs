import { createProject } from '../../lib/projects';
import { requireContext } from '../../lib/app';
import { formError, formReply } from '../../lib/flash';

/** Agency staff create a project for the organisation they are looking at. */
export async function POST(request: Request) {
  try {
    const result = await createProject.handleRequest(request, await requireContext());
    return formReply(result, request, { to: '/projects', ok: 'The project was created.' });
  } catch (e) {
    return formError(e, request, '/projects');
  }
}
