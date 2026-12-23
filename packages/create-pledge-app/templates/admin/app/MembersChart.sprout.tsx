import { sprout } from 'pledgestack/client';
import { Chart } from 'pledgestack/kit/chart';

/** The only client JS on the overview: series toggles and a hover read-out. */
export default sprout('MembersChart', Chart);
