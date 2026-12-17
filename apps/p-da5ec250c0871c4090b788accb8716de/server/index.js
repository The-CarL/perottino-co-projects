import {resolve} from 'node:path';
import {createIdentity} from './identity/index.js';
import {createService} from './service.js';
const production = process.env.NODE_ENV==='production';
const port = Number(process.env.PORT || 8080);
const version = process.env.RELEASE_SHA || 'local';
async function main() {
  const identity = await createIdentity();
  const service = await createService({identity,production,version,folder:resolve(process.argv[1], '../public')});
  service.server.listen(port, production?'0.0.0.0':'127.0.0.1',()=>console.log(JSON.stringify({event:'ready',port,version})));
  const drain = async () => {
    const timer = setTimeout(()=>process.exit(1),9500); timer.unref();
    await service.shutdown(); process.exit(0);
  };
  process.once('SIGTERM',drain); process.once('SIGINT',drain);
}
main().catch(err=>{ console.error(JSON.stringify({event:'startup_failed',kind:err.name})); process.exit(1); });
