import { DeleteCommand, GetCommand, PutCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const normalizeProfile = fields => fields ? { displayName: fields.displayName ?? null, appearance: fields.appearance ?? null,
  lifetimeLightBanked: fields.lifetimeLightBanked ?? 0 } : null;
const conditionalFailure = error => error?.name === 'ConditionalCheckFailedException';
const expirySeconds = ms => Math.ceil(ms / 1000);

// These fixed transaction fields contain only strings and numbers.
function attributeValues(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => {
    if (typeof value === 'string') return [key, { S: value }];
    if (typeof value === 'number') return [key, { N: String(value) }];
    throw new Error('invalid_deposit_attribute');
  }));
}

export function createDynamoAccountStore({ client, tableName }) {
  if (!client || typeof client.send !== 'function' || typeof tableName !== 'string' || !/^[A-Za-z0-9_.-]{3,255}$/.test(tableName)) {
    throw new Error('invalid_account_store_config');
  }
  const address = (type, id) => ({ pk: `${type}#${id}` });
  const get = async (type, id) => (await client.send(new GetCommand({ TableName: tableName, Key: address(type, id),
    ConsistentRead: true }))).Item ?? null;
  const put = (type, id, fields) => client.send(new PutCommand({ TableName: tableName,
    Item: { ...address(type, id), ...fields }, ConditionExpression: 'attribute_not_exists(pk)' }));

  async function putFlow(key, { state, nonce, verifier, expiresAt }) {
    await put('FLOW', key, { state, nonce, verifier, expiresAt, ttl: expirySeconds(expiresAt) });
  }

  async function takeFlow(key, now) {
    let result;
    try {
      result = await client.send(new DeleteCommand({ TableName: tableName, Key: address('FLOW', key),
        ConditionExpression: '#exp > :now', ExpressionAttributeNames: { '#exp': 'expiresAt' },
        ExpressionAttributeValues: { ':now': now }, ReturnValues: 'ALL_OLD' }));
    } catch (error) {
      if (conditionalFailure(error)) return null;
      throw error;
    }
    if (!result.Attributes) return null;
    const { state, nonce, verifier, expiresAt } = result.Attributes;
    return { state, nonce, verifier, expiresAt };
  }

  async function putSession(key, { issuer, subject, expiresAt }) {
    await put('SESSION', key, { issuer, subject, expiresAt, ttl: expirySeconds(expiresAt) });
  }

  async function getSession(key) {
    const record = await get('SESSION', key);
    if (!record) return null;
    const { issuer, subject, expiresAt } = record;
    return { issuer, subject, expiresAt };
  }

  async function deleteSession(key) {
    await client.send(new DeleteCommand({ TableName: tableName, Key: address('SESSION', key) }));
  }

  const getProfile = async owner => normalizeProfile(await get('PLAYER', owner));

  async function updateProfile(owner, { displayName, appearance }) {
    const result = await client.send(new UpdateCommand({ TableName: tableName, Key: address('PLAYER', owner),
      UpdateExpression: 'SET #name = :name, #look = :look', ExpressionAttributeNames: { '#name': 'displayName', '#look': 'appearance' },
      ExpressionAttributeValues: { ':name': displayName, ':look': appearance }, ReturnValues: 'ALL_NEW' }));
    if (!result.Attributes) throw new Error('profile_update_unconfirmed');
    return normalizeProfile(result.Attributes);
  }

  function depositDocumentItems({ depositId, ownerKey, amount }) {
    if (typeof depositId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(depositId) ||
        typeof ownerKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ownerKey) || (amount !== 1 && amount !== 2)) {
      throw new Error('invalid_deposit');
    }
    return [
      { Put: { TableName: tableName, Item: { ...address('DEPOSIT', depositId), ownerKey, amount },
        ConditionExpression: 'attribute_not_exists(pk)' } },
      { Update: { TableName: tableName, Key: address('PLAYER', ownerKey), UpdateExpression: 'ADD #total :amount',
        ExpressionAttributeNames: { '#total': 'lifetimeLightBanked' }, ExpressionAttributeValues: { ':amount': amount } } },
    ];
  }

  // The world store already uses the low-level DynamoDB client. Return fresh
  // native transaction items, without making any request or committing a bank.
  function buildDepositTransactionItems(deposit) {
    const [{ Put }, { Update }] = depositDocumentItems(deposit);
    return [
      { Put: { ...Put, Item: attributeValues(Put.Item) } },
      { Update: { ...Update, Key: attributeValues(Update.Key),
        ExpressionAttributeValues: attributeValues(Update.ExpressionAttributeValues) } },
    ];
  }

  function buildSessionCondition({ sessionKey, issuer, subject, expiresAt, now }) {
    if (typeof sessionKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(sessionKey) ||
        typeof issuer !== 'string' || !issuer || typeof subject !== 'string' || !subject ||
        !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || expiresAt <= now) {
      throw new Error('invalid_session_condition');
    }
    // DeleteItem on logout races this check on the same item. No writes
    // in that transaction can commit if the verified session has changed.
    return { ConditionCheck: {
      TableName: tableName, Key: attributeValues(address('SESSION', sessionKey)),
      ConditionExpression: '#issuer = :issuer AND #subject = :subject AND #exp = :expiresAt AND #exp > :now',
      ExpressionAttributeNames: { '#issuer': 'issuer', '#subject': 'subject', '#exp': 'expiresAt' },
      ExpressionAttributeValues: attributeValues({ ':issuer': issuer, ':subject': subject, ':expiresAt': expiresAt, ':now': now }),
    } };
  }

  async function recordDeposit(deposit) {
    const items = depositDocumentItems(deposit);
    const { depositId, ownerKey, amount } = deposit;
    try {
      await client.send(new TransactWriteCommand({ TransactItems: items }));
      return 'applied';
    } catch {
      // Even a transport error may follow a committed write. A strong matching receipt is proof;
      // otherwise the caller must keep the original committed world outbox record and retry.
      const receipt = await get('DEPOSIT', depositId).catch(() => { throw new Error('deposit_unconfirmed'); });
      if (!receipt) throw new Error('deposit_unconfirmed');
      if (receipt.ownerKey === ownerKey && receipt.amount === amount) return 'duplicate';
      throw new Error('conflicting_deposit');
    }
  }

  return Object.freeze({ putFlow, takeFlow, putSession, getSession, deleteSession, getProfile, updateProfile,
    buildDepositTransactionItems, buildSessionCondition, recordDeposit });
}
