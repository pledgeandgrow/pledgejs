/** Fields search engines need before they show a rich result; `a|b` means either. */
const REQUIRED: Record<string, readonly string[]> = {
  Article: ['headline'],
  NewsArticle: ['headline'],
  BlogPosting: ['headline'],
  BreadcrumbList: ['itemListElement'],
  Course: ['name', 'description'],
  Dataset: ['name', 'description'],
  Event: ['name', 'startDate', 'location'],
  FAQPage: ['mainEntity'],
  HowTo: ['name', 'step'],
  JobPosting: ['title', 'description', 'datePosted', 'hiringOrganization', 'jobLocation|jobLocationType'],
  LocalBusiness: ['name', 'address'],
  Organization: ['name'],
  Product: ['name', 'offers|review|aggregateRating'],
  Review: ['itemReviewed', 'author', 'reviewRating'],
  SoftwareApplication: ['name', 'offers'],
  VideoObject: ['name', 'thumbnailUrl', 'uploadDate'],
  WebSite: ['name', 'url'],
};

const DATE_FIELDS = ['datePublished', 'dateModified', 'startDate', 'endDate', 'datePosted', 'validThrough', 'uploadDate'];
const missing = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

/** What is wrong with a JSON-LD object, one line per problem; empty when nothing is. */
export function checkStructuredData(data: unknown): string[] {
  if (Array.isArray(data)) return data.flatMap(checkStructuredData);
  if (typeof data !== 'object' || data === null) return ['structured data must be an object'];
  const item = data as Record<string, unknown>;
  if (Array.isArray(item['@graph'])) return item['@graph'].flatMap(checkStructuredData);
  const type = [item['@type']].flat()[0];
  if (typeof type !== 'string' || !type) return ['structured data has no "@type"'];
  const problems = (REQUIRED[type] ?? [])
    .filter((field) => field.split('|').every((name) => missing(item[name])))
    .map((field) => `${type}: "${field.replaceAll('|', '" or "')}" is missing`);
  for (const field of DATE_FIELDS) {
    const value = item[field];
    if (typeof value === 'string' && value && Number.isNaN(Date.parse(value))) problems.push(`${type}: "${field}" is not a date: ${value}`);
  }
  return problems;
}
