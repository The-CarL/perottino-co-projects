'use strict';
const fs = require('node:fs');
const { join } = require('node:path');
const read = path => fs.readFileSync(path,'utf8');
const assets = {'/':['text/html',read('index.html')],'/style.css':['text/css',read('style.css')],'/client.js':['text/javascript',read('client.js')]};
const model = read('room.cjs').replace(/^module\.exports.*$/m,'').replaceAll("require('./round.cjs')", "loadAuth('./round.cjs')");
const edge = read('edge.cjs').replace(/^'use strict';\n/,'');
const modules = ['round.cjs', 'auth-flow.cjs', 'auth-token.cjs', 'auth-session.cjs', 'auth-store.cjs']
  .map(name => `${JSON.stringify('./'+name)}: (module, require) => {\n${read(name)}\n}`).join(',\n');
const code = model + '\nconst assets = '+JSON.stringify(assets)+';\n' + `
const authModules = {${modules}};
const authCache = new Map();
function loadAuth(name) {
  if (!Object.hasOwn(authModules, name)) return require(name);
  if (!authCache.has(name)) {
    const module = { exports: {} };
    authModules[name](module, loadAuth);
    authCache.set(name, module.exports);
  }
  return authCache.get(name);
}
` + edge;
// Opt in explicitly; do not turn on candidate routes for the existing preview.
const customerAuth = process.env.DEPLOY_HOST_AUTH === 'true' ? process.env.PEROTTINO_PROJECT_CUSTOMER_AUTH : null;
if (process.env.DEPLOY_HOST_AUTH === 'true') {
  require('./auth-flow.cjs').readAuthConfig(JSON.parse(customerAuth));
}
const base = JSON.parse(process.env.PEROTTINO_PROJECT_AWS_TAGS || '{}');
const source = process.env.BUILD;
const run = process.env.DEPLOY_RUN;
const author = process.env.DEPLOY_AUTHOR;
const branch = process.env.DEPLOY_BRANCH;
const expires = process.env.DEPLOY_EXPIRES;
if (!base['factory:s'] || !/^[a-f0-9]{40}$/.test(source) || !run || !author || !branch || !expires) throw new Error('Missing deployment provenance');
const tags = Object.entries({...base,'factory:source-commit':source,'factory:source-author':author,'factory:source-branch':branch,
  'factory:created-at':new Date().toISOString(),'factory:creation-run-id':run,'factory:created-by':author,'factory:last-source-commit':source,'factory:last-source-author':author,
  'factory:last-source-branch':branch,'factory:last-run-id':run,'factory:expires-at':expires}).map(([Key,Value])=>({Key,Value}));
const ref = Ref => ({ Ref });
const attr = (name,attr) => ({ 'Fn::GetAtt':[name,attr] });
const resource = (type, Properties, extras = {}) => ({Type:type, Properties, ...extras});
const fn = ref('FunctionName');
const template = { AWSTemplateFormatVersion:'2010-09-09', Description:'Signal Stack room preview',
  Parameters: {FunctionName:{Type:'String'}, TableName:{Type:'String'}, RoleArn:{Type:'String'}},
  Resources:{
    Rooms:resource('AWS::DynamoDB::Table',{ TableName:ref('TableName'), BillingMode:'PAY_PER_REQUEST',
      AttributeDefinitions:[{AttributeName:'pk',AttributeType:'S'}], KeySchema:[{AttributeName:'pk',KeyType:'HASH'}],
      TimeToLiveSpecification:{AttributeName:'expires',Enabled:true}, Tags:tags }),
    Logs:resource('AWS::Logs::LogGroup',{LogGroupName:{'Fn::Sub':'/aws/lambda/${FunctionName}'},RetentionInDays:7,Tags:tags}),
    App:resource('AWS::Lambda::Function',{FunctionName:fn,Runtime:'nodejs22.x',Handler:'index.handler',Role:ref('RoleArn'),
      Timeout:6, MemorySize:128, Code:{ZipFile:code}, Environment:{Variables:{TABLE:ref('Rooms'),BUILD:source,...(customerAuth ? {CUSTOMER_AUTH: customerAuth} : {})}}, Tags:tags}, {DependsOn:'Logs'}),
    Origin:resource('AWS::Lambda::Url',{AuthType:'NONE',TargetFunctionArn:attr('App','Arn')}),
    UrlPermission:resource('AWS::Lambda::Permission',{FunctionName:ref('App'),Principal:'*',Action:'lambda:InvokeFunctionUrl',FunctionUrlAuthType:'NONE'},{DependsOn:'Origin'}),
    ViaUrlPermission:resource('AWS::Lambda::Permission',{FunctionName:ref('App'),Principal:'*',Action:'lambda:InvokeFunction',InvokedViaFunctionUrl:true},{DependsOn:'Origin'})
  },Outputs:{Url:{Value:attr('Origin','FunctionUrl')},Table:{Value:ref('Rooms')}}};
const outputDir = process.env.DEPLOY_OUTPUT_DIR || '/tmp';
fs.writeFileSync(join(outputDir,'signal-stack-template.json'),JSON.stringify(template));
fs.writeFileSync(join(outputDir,'signal-stack-tags.json'),JSON.stringify(tags));
