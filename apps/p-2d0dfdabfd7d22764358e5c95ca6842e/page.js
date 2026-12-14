'use strict';
module.exports = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Party Room</title>
<style>
body{font:1rem system-ui;color:#1f2342;background:#f6f5ff;margin:0}
main{max-width:26rem;margin:auto;padding:1.25rem} label,input,button{display:block}
input,button{box-sizing:border-box;margin:.5rem 0;min-height:48px;width:100%;font:inherit;padding:.5rem;border-radius:.5rem}
button{background:#33268a;color:white;border:0} :focus-visible{outline:3px solid #ad4e06;outline-offset:2px}
</style>
<main><h1>Party Room</h1><p>Test lobby only. Use a nickname, not your real name.</p>
<form><label for="nickname">Nickname</label><input id="nickname" required maxlength="48" autocomplete="off">
<button>Join room</button></form><p role="status" id="status"></p>
<section hidden><h2>Players</h2><ul aria-label="Players"></ul></section>
</main><script defer src="/client.js"></script></html>`;
