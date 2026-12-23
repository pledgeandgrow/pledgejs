import { describe, expect, it } from 'vitest';
import * as seo from './index';

const address = { street: '1 rue A', city: 'Paris', country: 'FR' };
const examples = {
  organization: seo.organizationSchema({ name: 'Acme', url: 'https://acme.test' }),
  article: seo.articleSchema({ headline: 'H', author: { name: 'Ada' }, datePublished: '2026-01-02', publisher: { name: 'Acme', url: 'https://acme.test', logo: 'https://acme.test/l.png' } }),
  software: seo.softwareSchema({ name: 'App', category: 'BusinessApplication', offer: { price: 0, currency: 'EUR' }, rating: { value: 4.5, count: 10 } }),
  event: seo.eventSchema({ name: 'Meetup', startDate: '2026-02-01T18:00', place: { name: 'Hall', address } }),
  course: seo.courseSchema({ name: 'TS', description: 'Learn', provider: 'Acme' }),
  video: seo.videoSchema({ name: 'Demo', thumbnail: 'https://acme.test/t.png', uploadDate: '2026-01-01', durationSeconds: 90 }),
  job: seo.jobPostingSchema({ title: 'Dev', description: 'Work', datePosted: '2026-01-01', company: 'Acme', location: { remoteIn: 'FR' }, salary: { min: 40000, currency: 'EUR', per: 'YEAR' } }),
  business: seo.localBusinessSchema({ name: 'Café', address, type: 'Restaurant', hours: [{ days: ['Monday'], opens: '08:00', closes: '18:00' }] }),
  review: seo.reviewSchema({ of: { type: 'Product', name: 'Lamp' }, author: 'Ada', rating: 4 }),
  howTo: seo.howToSchema({ name: 'Tie', steps: [{ name: 'One', text: 'Cross' }] }),
  dataset: seo.datasetSchema({ name: 'Rain', description: 'By day', files: [{ url: 'https://acme.test/r.csv', format: 'text/csv' }] }),
};

describe('structured data helpers', () => {
  it.each(Object.entries(examples))('%s has everything search engines need, and no empty fields', (_, schema) => {
    expect(seo.checkStructuredData(schema)).toEqual([]);
    expect(JSON.stringify(schema)).not.toMatch(/null|undefined/);
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
  });

  it('writes the details in the form schema.org defines', () => {
    expect(examples.article).toMatchObject({ author: { '@type': 'Person', name: 'Ada' }, publisher: { logo: { url: 'https://acme.test/l.png' } } });
    expect(examples.video.duration).toBe('PT90S');
    expect(examples.event).toMatchObject({ eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode', location: { address: { addressCountry: 'FR' } } });
    expect(examples.job).toMatchObject({ jobLocationType: 'TELECOMMUTE', baseSalary: { value: { unitText: 'YEAR' } } });
    expect(examples.business['@type']).toBe('Restaurant');
  });

  it('names what is missing or not a date', () => {
    expect(seo.checkStructuredData({ '@type': 'Product', name: 'Lamp' })).toEqual(['Product: "offers" or "review" or "aggregateRating" is missing']);
    expect(seo.checkStructuredData({ '@graph': [{ '@type': 'Event', name: 'x', startDate: 'soon', location: 'y' }, {}] })).toEqual([
      'Event: "startDate" is not a date: soon',
      'structured data has no "@type"',
    ]);
  });
});
