/** i18n for apps (ROADMAP-2 goal 175): missing keys and parameters do not compile. */
import { createI18n, defineMessages, type Translation } from '@pledgestack/kit';

const en = defineMessages({
  'cart.items': { one: '{count} item', other: '{count} items' },
  greeting: 'Hello, {name}!',
  title: 'Orders',
});

// @ts-expect-error -- a translation missing the "title" key is rejected
export const frMissing: Translation<typeof en> = {
  'cart.items': { one: '{count} article', other: '{count} articles' },
  greeting: 'Bonjour, {name} !',
};

export const deWrongShape: Translation<typeof en> = {
  // @ts-expect-error -- a plural message must stay a plural object
  'cart.items': '{count} Artikel',
  greeting: 'Hallo, {name}!',
  title: 'Bestellungen',
};

const fr: Translation<typeof en> = {
  'cart.items': { one: '{count} article', other: '{count} articles' },
  greeting: 'Bonjour, {name} !',
  title: 'Commandes',
};

const i18n = createI18n(en, { source: 'en', messages: { en, fr } });
const t = i18n.translator('fr');

export const ok = [t('title'), t('greeting', { name: 'Ada' }), t('cart.items', { count: 2 })];

// @ts-expect-error -- unknown message key
t('titel');
// @ts-expect-error -- "greeting" needs { name }
t('greeting');
// @ts-expect-error -- wrong parameter name
t('greeting', { nom: 'Ada' });
// @ts-expect-error -- plurals need a numeric count
t('cart.items', { count: '2' });

// @ts-expect-error -- a locale map without the source's keys is rejected
createI18n(en, { source: 'en', messages: { en, fr: { title: 'Commandes' } } });
