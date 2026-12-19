import { createHmac } from 'node:crypto';
import { CognitoIdentityProviderClient, SignUpCommand, ConfirmSignUpCommand, ResendConfirmationCodeCommand, InitiateAuthCommand, ForgotPasswordCommand, ConfirmForgotPasswordCommand, RevokeTokenCommand } from '@aws-sdk/client-cognito-identity-provider';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { CognitoJwtVerifier } from 'aws-jwt-verify';

const conditional = (err) => err.name === 'ConditionalCheckFailedException';
const dynamoOperations = new Map([[GetCommand, 'GetItem'], [PutCommand, 'PutItem'], [UpdateCommand, 'UpdateItem'], [DeleteCommand, 'DeleteItem']]);

async function sendAt(client, Command, params, operation) {
  try {
    return await client.send(new Command(params));
  } catch (err) {
    if (err?.name === 'AccessDeniedException' || err?.name === 'AccessDenied' || err?.name === 'UnauthorizedOperation') {
      // Fixed operation names only. AWS errors and requests can contain sensitive data.
      console.warn(`[identity] workload access denied: ${operation}`);
    }
    throw err;
  }
}

/** Owned table, one partition key and no customer-query/filter endpoints. */
export function createDynamoStore(table, options = {}) {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 3, requestHandler: { requestTimeout: 3500 }, ...options }));
  const additiveWrites = DynamoDBDocumentClient.from(new DynamoDBClient({ requestHandler: { requestTimeout: 3500 }, ...options, maxAttempts: 1 }));
  const query = (Command, params, writer = client) => sendAt(writer, Command, { TableName: table, ...params }, `dynamodb:${dynamoOperations.get(Command)}`);
  async function get(pk) { return (await query(GetCommand, { Key: { pk }, ConsistentRead: true })).Item; }
  async function insert(pk, row) {
    try { await query(PutCommand, { Item: { ...row, pk }, ConditionExpression: 'attribute_not_exists(pk)' }); return true; }
    catch (err) { if (conditional(err)) return false; throw err; }
  }
  return {
    get,
    insert,
    async remove(pk) { await query(DeleteCommand, { Key: { pk } }); },
    async rate(pk, limit, ttl) {
      try {
        await query(UpdateCommand, { Key: { pk }, UpdateExpression: 'SET #ttl = :ttl ADD #n :one',
          ConditionExpression: 'attribute_not_exists(#n) OR #n < :limit', ExpressionAttributeNames: { '#n': 'n', '#ttl': 'ttl' },
          ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': ttl } });
        return true;
      } catch (err) { if (conditional(err)) return false; throw err; }
    },
    async beginRecovery(pk, attemptId, now) {
      try {
        const { Attributes: old } = await query(UpdateCommand, { Key: { pk },
          UpdateExpression: 'SET recoveryId=:id, recoveryUntil=:until', ConditionExpression: 'attribute_not_exists(recoveryId) OR recoveryUntil < :now',
          ExpressionAttributeValues: { ':id': attemptId, ':now': now, ':until': now + 30 }, ReturnValues: 'ALL_OLD' });
        return { inherited: !!old?.recoveryId };
      } catch (err) { if (conditional(err)) return null; throw err; }
    },
    async endRecovery(pk, attemptId, changed) {
      if (!changed) {
        try {
          await query(DeleteCommand, { Key: { pk }, ConditionExpression: 'recoveryId = :id AND attribute_not_exists(#epoch)',
            ExpressionAttributeNames: { '#epoch': 'epoch' }, ExpressionAttributeValues: { ':id': attemptId } });
          return true;
        } catch (err) { if (!conditional(err)) throw err; }
      }
      const inputs = changed ? {
        UpdateExpression: 'SET completedRecoveryId=:id REMOVE recoveryId, recoveryUntil ADD #epoch :one',
        ExpressionAttributeNames: { '#epoch': 'epoch' },
        ExpressionAttributeValues: { ':id': attemptId, ':one': 1 },
      } : {
        UpdateExpression: 'REMOVE recoveryId, recoveryUntil',
        ExpressionAttributeValues: { ':id': attemptId },
      };
      try {
        await query(UpdateCommand, { Key: { pk }, ConditionExpression: 'recoveryId = :id', ...inputs });
        return true;
      } catch (err) {
        if (!conditional(err)) throw err;
        const current = await get(pk);
        return changed ? current?.completedRecoveryId === attemptId : !current?.recoveryId;
      }
    },
    async setProfile(pk, { name, skin, preferences }) {
      return (await query(UpdateCommand, { Key: { pk }, UpdateExpression: 'SET #name=:name, skin=:skin, preferences=:preferences',
        ConditionExpression: 'attribute_exists(pk)', ExpressionAttributeNames: { '#name': 'name' },
        ExpressionAttributeValues: { ':name': name, ':skin': skin, ':preferences': preferences }, ReturnValues: 'ALL_NEW' })).Attributes;
    },
    async stats(pk, deltas) {
      const names = {}, values = {}, adds = [];
      for (const [key, delta] of Object.entries(deltas)) {
        names[`#${key}`] = `stat_${key}`;
        values[`:${key}`] = delta;
        adds.push(`#${key} :${key}`);
      }
      // Never blindly replay an additive write whose result was lost after DynamoDB committed it.
      await query(UpdateCommand, { Key: { pk }, UpdateExpression: `ADD ${adds.join(', ')}`, ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeNames: names, ExpressionAttributeValues: values }, additiveWrites);
    },
    async writeConfig(pk, revision, config) {
      const now = new Date().toISOString();
      if (revision === 0) return insert(pk, { revision: 1, config, updatedAt: now });
      try {
        await query(UpdateCommand, { Key: { pk }, UpdateExpression: 'SET #revision = :next, #config = :config, updatedAt = :at',
          ConditionExpression: '#revision = :expected', ExpressionAttributeNames: { '#config': 'config', '#revision': 'revision' },
          ExpressionAttributeValues: { ':expected': revision, ':next': revision + 1, ':config': config, ':at': now } });
        return true;
      } catch (err) { if (conditional(err)) return false; throw err; }
    },
  };
}

export function createCognito({ pool, clientId, secretArn }) {
  const region = pool.split('_')[0];
  const options = { region, maxAttempts: 2, requestHandler: { requestTimeout: 4000 } };
  // Never replay a consumed confirmation/recovery code after an ambiguous provider timeout.
  const cognito = new CognitoIdentityProviderClient({ ...options, maxAttempts: 1 });
  const secrets = new SecretsManagerClient(options);
  const verify = CognitoJwtVerifier.create({ userPoolId: pool, tokenUse: 'id', clientId });
  let pendingSecret;
  function secret() {
    if (!pendingSecret) pendingSecret = sendAt(secrets, GetSecretValueCommand, { SecretId: secretArn }, 'secretsmanager:GetSecretValue').then(({ SecretString }) => {
      if (typeof SecretString !== 'string' || SecretString.length < 16) throw Error('Invalid provider credential');
      return SecretString;
    }).catch((error) => { pendingSecret = undefined; throw error; });
    return pendingSecret;
  }
  async function common(email) {
    return { ClientId: clientId, Username: email, SecretHash: createHmac('sha256', await secret()).update(email + clientId).digest('base64') };
  }
  const call = (Command, params) => cognito.send(new Command(params));
  return {
    emailKey: async (email) => createHmac('sha256', await secret()).update('session-epoch\0' + email).digest('hex'),
    async signup(email, password) {
      return (await call(SignUpCommand, { ...await common(email), Password: password, UserAttributes: [{ Name: 'email', Value: email }] })).UserSub;
    },
    async confirm(email, code) {
      await call(ConfirmSignUpCommand, { ...await common(email), ConfirmationCode: code, ForceAliasCreation: false });
    },
    async resend(email) { await call(ResendConfirmationCodeCommand, await common(email)); },
    async forgot(email) { await call(ForgotPasswordCommand, await common(email)); },
    async reset(email, code, password) { await call(ConfirmForgotPasswordCommand, { ...await common(email), ConfirmationCode: code, Password: password }); },
    async login(email, password) {
      const { SecretHash } = await common(email);
      const { AuthenticationResult: auth } = await call(InitiateAuthCommand, { AuthFlow: 'USER_PASSWORD_AUTH', ClientId: clientId,
        AuthParameters: { USERNAME: email, PASSWORD: password, SECRET_HASH: SecretHash } });
      if (!auth?.IdToken || !auth?.RefreshToken) return null; // Unknown/unsupported provider challenge fails closed.
      // Never hand bearer or refresh credentials to the browser or persist them in the table.
      try {
        const claims = await verify.verify(auth.IdToken);
        return { id: claims.sub, email: claims.email, verified: claims.email_verified === true };
      } finally {
        await call(RevokeTokenCommand, { Token: auth.RefreshToken, ClientId: clientId, ClientSecret: await secret() });
      }
    },
  };
}
