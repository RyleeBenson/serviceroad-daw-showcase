import { AzureCliCredential, ManagedIdentityCredential } from '@azure/identity';
import { config } from './config.mjs';

export function createAzureCredential(settings = config, implementations = { AzureCliCredential, ManagedIdentityCredential }) {
  if (!settings.production) return new implementations.AzureCliCredential();
  if (!/^[0-9a-f-]{36}$/i.test(settings.azureClientId || '')) throw new Error('An approved application managed identity client ID is required.');
  // Deliberately no DefaultAzureCredential chain or CLI fallback in production.
  return new implementations.ManagedIdentityCredential({ clientId: settings.azureClientId });
}
let credential;
export function azureCredential() { return credential ||= createAzureCredential(); }
