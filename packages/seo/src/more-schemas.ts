/**
 * Structured data for what a site offers besides articles and products. Each
 * type requires what search engines require (see `checkStructuredData`), so a
 * forgotten field is a type error. Put the result in
 * `metadata.structuredData`.
 */
import type { JsonLdSchema } from './jsonld';

export interface Address {
  street?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  /** Two letters, e.g. `FR`. */
  country: string;
}

export interface Rating { value: number; count: number; best?: number }
export interface Price { price: string | number; currency: string; url?: string; availability?: 'InStock' | 'OutOfStock' | 'PreOrder' | 'SoldOut' }

const address = (a: Address) => clean({
  '@type': 'PostalAddress', streetAddress: a.street, addressLocality: a.city, addressRegion: a.region, postalCode: a.postalCode, addressCountry: a.country,
});
const rating = (r: Rating | undefined) => r && clean({ '@type': 'AggregateRating', ratingValue: r.value, ratingCount: r.count, bestRating: r.best });
const offer = (o: Price | undefined) => o && clean({
  '@type': 'Offer', price: String(o.price), priceCurrency: o.currency, url: o.url, availability: o.availability && `https://schema.org/${o.availability}`,
});
const organization = (name: string, url?: string) => clean({ '@type': 'Organization', name, sameAs: url });

function clean<T extends Record<string, unknown>>(schema: T): T {
  return Object.fromEntries(Object.entries(schema).filter(([, v]) => v !== undefined)) as T;
}

export function softwareSchema(s: { name: string; category: string; os?: string; offer: Price; rating?: Rating; description?: string }): JsonLdSchema {
  return clean({
    '@type': 'SoftwareApplication', name: s.name, description: s.description, applicationCategory: s.category, operatingSystem: s.os, offers: offer(s.offer), aggregateRating: rating(s.rating),
  });
}

export function eventSchema(e: {
  name: string; startDate: string; endDate?: string; description?: string; image?: string; offer?: Price; organizer?: string;
  /** Where it happens: a place, a web address, or both. */
  place?: { name: string; address: Address }; url?: string;
  status?: 'EventScheduled' | 'EventCancelled' | 'EventPostponed' | 'EventRescheduled';
} & ({ place: { name: string; address: Address } } | { url: string })): JsonLdSchema {
  const places = [
    ...(e.place ? [{ '@type': 'Place', name: e.place.name, address: address(e.place.address) }] : []),
    ...(e.url ? [{ '@type': 'VirtualLocation', url: e.url }] : []),
  ];
  const mode = places.length === 2 ? 'Mixed' : e.url ? 'Online' : 'Offline';
  return clean({
    '@type': 'Event', name: e.name, description: e.description, image: e.image, startDate: e.startDate, endDate: e.endDate,
    eventStatus: `https://schema.org/${e.status ?? 'EventScheduled'}`, eventAttendanceMode: `https://schema.org/${mode}EventAttendanceMode`,
    location: places.length === 1 ? places[0] : places, offers: offer(e.offer), organizer: e.organizer === undefined ? undefined : organization(e.organizer),
  });
}

export function courseSchema(c: { name: string; description: string; provider: string; providerUrl?: string; url?: string }): JsonLdSchema {
  return clean({ '@type': 'Course', name: c.name, description: c.description, url: c.url, provider: organization(c.provider, c.providerUrl) });
}

export function videoSchema(v: { name: string; thumbnail: string; uploadDate: string; description?: string; contentUrl?: string; embedUrl?: string; durationSeconds?: number }): JsonLdSchema {
  return clean({
    '@type': 'VideoObject', name: v.name, description: v.description, thumbnailUrl: v.thumbnail, uploadDate: v.uploadDate, contentUrl: v.contentUrl, embedUrl: v.embedUrl,
    duration: v.durationSeconds === undefined ? undefined : `PT${Math.round(v.durationSeconds)}S`,
  });
}

export function jobPostingSchema(j: {
  title: string; description: string; datePosted: string; validThrough?: string; company: string; companyUrl?: string;
  employmentType?: 'FULL_TIME' | 'PART_TIME' | 'CONTRACTOR' | 'TEMPORARY' | 'INTERN' | 'VOLUNTEER' | 'PER_DIEM' | 'OTHER';
  /** The workplace, or the country applicants of a remote job must live in. */
  location: Address | { remoteIn: string };
  salary?: { min: number; max?: number; currency: string; per: 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | 'YEAR' };
}): JsonLdSchema {
  return clean({
    '@type': 'JobPosting', title: j.title, description: j.description, datePosted: j.datePosted, validThrough: j.validThrough, employmentType: j.employmentType,
    hiringOrganization: organization(j.company, j.companyUrl),
    ...('remoteIn' in j.location
      ? { jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: { '@type': 'Country', name: j.location.remoteIn } }
      : { jobLocation: { '@type': 'Place', address: address(j.location) } }),
    baseSalary: j.salary && {
      '@type': 'MonetaryAmount', currency: j.salary.currency,
      value: clean({ '@type': 'QuantitativeValue', minValue: j.salary.min, maxValue: j.salary.max ?? j.salary.min, unitText: j.salary.per }),
    },
  });
}

export function localBusinessSchema(b: {
  name: string; address: Address; phone?: string; url?: string; image?: string; priceRange?: string; geo?: { lat: number; lng: number }; rating?: Rating;
  /** A schema.org type such as `Restaurant`; default `LocalBusiness`. */
  type?: string;
  hours?: Array<{ days: Array<'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday'>; opens: string; closes: string }>;
}): JsonLdSchema {
  return clean({
    '@type': b.type ?? 'LocalBusiness', name: b.name, image: b.image, url: b.url, telephone: b.phone, priceRange: b.priceRange, address: address(b.address),
    geo: b.geo && { '@type': 'GeoCoordinates', latitude: b.geo.lat, longitude: b.geo.lng },
    openingHoursSpecification: b.hours?.map((h) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: h.days, opens: h.opens, closes: h.closes })),
    aggregateRating: rating(b.rating),
  });
}

export function reviewSchema(r: { of: { type: string; name: string }; author: string; rating: number; best?: number; text?: string; date?: string }): JsonLdSchema {
  return clean({
    '@type': 'Review', itemReviewed: { '@type': r.of.type, name: r.of.name }, author: { '@type': 'Person', name: r.author },
    reviewRating: clean({ '@type': 'Rating', ratingValue: r.rating, bestRating: r.best }), reviewBody: r.text, datePublished: r.date,
  });
}

export function howToSchema(h: { name: string; description?: string; totalMinutes?: number; steps: Array<{ name: string; text: string; image?: string }> }): JsonLdSchema {
  return clean({
    '@type': 'HowTo', name: h.name, description: h.description, totalTime: h.totalMinutes === undefined ? undefined : `PT${Math.round(h.totalMinutes)}M`,
    step: h.steps.map((s, i) => clean({ '@type': 'HowToStep', position: i + 1, name: s.name, text: s.text, image: s.image })),
  });
}

export function datasetSchema(d: { name: string; description: string; license?: string; creator?: string; url?: string; files?: Array<{ url: string; format: string }> }): JsonLdSchema {
  return clean({
    '@type': 'Dataset', name: d.name, description: d.description, license: d.license, url: d.url, creator: d.creator === undefined ? undefined : organization(d.creator),
    distribution: d.files?.map((f) => ({ '@type': 'DataDownload', contentUrl: f.url, encodingFormat: f.format })),
  });
}
