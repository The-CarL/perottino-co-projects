import {readdirSync,readFileSync} from 'node:fs';
import {join,extname} from 'node:path';
import {gzipSync,brotliCompressSync} from 'node:zlib';
const types = {'.txt':'text/plain; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2','.woff':'font/woff','.json':'application/json','.jpg':'image/jpeg','.avif':'image/avif'};
export function assets(folder) {
  const cache = new Map();
  for (const file of readdirSync(folder,{ recursive:true })) {
    const ext = extname(file); if (!types[ext]) continue;
    const bytes = readFileSync(join(folder,file));
    const versions = {identity:bytes};
    if (bytes.length>700 && ['.js','.css','.html','.svg','.json'].includes(ext)) {
      versions.gzip = gzipSync(bytes); versions.br = brotliCompressSync(bytes,{params:{1:5}});
    }
    cache.set('/'+file,{versions,type:types[ext]});
  }
  return (req,res,path) => {
    const asset = cache.get(path==='/'?'/index.html':path);
    if (!asset || !['GET','HEAD'].includes(req.method)) return false;
    const accept = req.headers['accept-encoding'] || '';
    const encoding = asset.versions.br && /\bbr\b/.test(accept)?'br':asset.versions.gzip && /\bgzip\b/.test(accept)?'gzip':'identity';
    const content = asset.versions[encoding];
    res.setHeader('Content-Type',asset.type);
    res.setHeader('Cache-Control',path.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache');
    res.setHeader('Vary','Accept-Encoding');
    if(encoding!=='identity') res.setHeader('Content-Encoding',encoding);
    res.setHeader('Content-Length',content.length);
    res.end(req.method==='HEAD'?undefined:content);
    return true;
  };
}
