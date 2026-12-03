import { config } from './config.mjs';
import { HttpError } from './domain.mjs';

export function providerDispatchEnabled(settings = config) {
  if (Object.hasOwn(settings, 'providerDispatchEnabled')) return settings.providerDispatchEnabled === true;
  // Compatibility for local dependency-injected config fixtures. Missing production
  // consent is always false; this never supplies consent to a production process.
  return settings.production === true ? false : config.providerDispatchEnabled;
}
export function assertProviderDispatchEnabled(settings = config) {
  if (!providerDispatchEnabled(settings)) throw new HttpError(503, 'provider_dispatch_disabled',
    'Provider dispatch is disabled. Saved work is unchanged; reading and local edits remain available.');
}

/** Composer inference can be enabled independently; this never wakes renderer jobs. */
export function composerDispatchEnabled(settings = config) {
  if (Object.hasOwn(settings, 'composerDispatchEnabled')) return settings.composerDispatchEnabled === true;
  return providerDispatchEnabled(settings);
}
export function assertComposerDispatchEnabled(settings = config) {
  if (!composerDispatchEnabled(settings)) throw new HttpError(503, 'provider_dispatch_disabled',
    'Composer inference is disabled. Saved music, auditions and local edits remain available.');
}
