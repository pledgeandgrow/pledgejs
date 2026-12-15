import { enhanceDataTable } from '../../packages/kit/src/data-table-enhance';

for (const el of document.querySelectorAll<HTMLElement>('[data-pledge-datatable]')) enhanceDataTable(el);
