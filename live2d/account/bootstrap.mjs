import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createAccountService } from './account.mjs';
import { createCognitoProvider, parseCustomerAuth } from './provider.mjs';
import { createDynamoAccountStore } from './store.mjs';

// Call once from the release adapter only when accounts are deliberately enabled.
export function createManagedAccount({ customerAuth, tableName, region, holdGuestForAccount }) {
  if (typeof holdGuestForAccount !== 'function') throw new TypeError('missing_guest_return_hook');
  const config = parseCustomerAuth(customerAuth);
  const bareClient = new DynamoDBClient({ region, maxAttempts: 2 });
  const client = DynamoDBDocumentClient.from(bareClient);
  return createAccountService({ config, provider: createCognitoProvider(config),
    store: createDynamoAccountStore({ client, tableName }), holdGuestForAccount });
}
