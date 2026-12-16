/** Form/action wire constants shared by the server (`action()`) and `<Form>`. */
/** CSRF cookie on plain-HTTP development servers. */
export const CSRF_COOKIE = '__pledge_csrf';
/** CSRF cookie whenever it is Secure (https, or production): see `csrfCookieName` in pledgestack-shared. */
export const CSRF_HOST_COOKIE = '__Host-pledge_csrf';
export const CSRF_FIELD = '_csrf';
export const CSRF_HEADER = 'x-pledge-csrf';
export const SUBMISSION_FIELD = '_submission';
/** Signed form token of a guarded form (`action({ protect })`, `<Form guard>`). */
export const GUARD_FIELD = '_guard';
/** Proof-of-work solution of a guarded form. */
export const POW_FIELD = '_pow';
/** Typed confirmation phrase for destructive actions (`action({ confirm })`, `<ConfirmAction>`). */
export const CONFIRM_FIELD = '_confirm';
/** Header `<Form>` sets on enhanced (fetch) submissions to get JSON back. */
export const FORM_FETCH_HEADER = 'x-pledge-form';
