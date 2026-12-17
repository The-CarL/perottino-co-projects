const INK = '#07151b';
const TRACK = '#ffd08a';
const RIVAL = '#ecf2f1';
const SELF = '#27dffa';

function marker(ctx, x, y, size, angle) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * .75, -size * .75);
  ctx.lineTo(-size * .41, 0);
  ctx.lineTo(-size * .75, size * .75);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = SELF;
  ctx.fill();
  ctx.restore();
}

export function createRadar(canvas, map) {
  const { width: worldW, height: worldH, obstacles = [] } = map;
  const ctx = canvas.getContext('2d');
  if (!ctx || !(worldW > 0 && worldH > 0)) return { update() {}, dispose() {} };
  const terrain = canvas.ownerDocument.createElement('canvas');
  const terrainCtx = terrain.getContext('2d');
  const win = canvas.ownerDocument.defaultView;
  let frame;
  let width = 0, height = 0, scale = 1, offsetX = 0, offsetY = 0, pixelRatio = 1;
  let overlay;
  const projectX = value => offsetX + value * scale;
  const projectY = value => offsetY + value * scale;

  function layout() {
    const bounds = canvas.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    if (!(width > 0 && height > 0)) return;
    pixelRatio = Math.min(win.devicePixelRatio || 1, 2);
    canvas.width = terrain.width = Math.round(width * pixelRatio);
    canvas.height = terrain.height = Math.round(height * pixelRatio);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    terrainCtx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    const inset = width < 140 ? 5.5 : 8;
    scale = Math.min((width - inset * 2) / worldW, (height - inset * 2) / worldH);
    offsetX = (width - worldW * scale) / 2;
    offsetY = (height - worldH * scale) / 2;
    const t = terrainCtx;
    t.fillStyle = '#0c171d';
    t.fillRect(0, 0, width, height);
    const mapW = worldW * scale, mapH = worldH * scale;
    overlay = { x: offsetX, y: offsetY, w: mapW, h: mapH };
    t.fillStyle = '#18282e';
    t.fillRect(offsetX, offsetY, mapW, mapH);
    t.strokeStyle = '#304148';
    t.lineWidth = .5;
    t.beginPath();
    for (let i = 1; i < 8; i++) {
      const x = offsetX + mapW * i / 8;
      t.moveTo(x, offsetY);
      t.lineTo(x, offsetY + mapH);
    }
    for (let i = 1; i < 6; i++) {
      const y = offsetY + mapH * i / 6;
      t.moveTo(offsetX, y);
      t.lineTo(offsetX + mapW, y);
    }
    t.stroke();
    t.save();
    t.beginPath();
    t.rect(offsetX, offsetY, mapW, mapH);
    t.clip();
    for (const { x, y, w, h, type } of obstacles) {
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
      const bx = projectX(x - w / 2), by = projectY(y - h / 2), bw = w * scale, bh = h * scale;
      t.fillStyle = /rock|rim|cliff/i.test(type) ? '#5f5546' : '#43555a';
      t.fillRect(bx, by, bw, bh);
      t.strokeStyle = '#73807b';
      t.strokeRect(bx, by, bw, bh);
    }
    t.restore();
    t.strokeStyle = '#627477';
    t.lineWidth = 1;
    t.strokeRect(offsetX, offsetY, mapW, mapH);
    draw();
  }

  function draw() {
    if (!overlay) return;
    ctx.drawImage(terrain, 0, 0, width, height);
    if (!frame) return;
    const size = width < 140 ? 2 : 2.85;
    const self = frame.me ?? frame.players?.find(player => player.id === frame.id);
    const { x, y, w, h } = overlay;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 4, y - 4, w + 8, h + 8);
    ctx.clip();
    for (const item of frame.pickups ?? []) {
      if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
      const px = projectX(item.x), py = projectY(item.y);
      if ((item.kind ?? item.type) === 'repair') {
        ctx.fillStyle = '#a3e8bd';
        ctx.fillRect(px - size, py - .5, size * 2, 1);
        ctx.fillRect(px - .5, py - size, 1, size * 2);
      } else {
        ctx.strokeStyle = '#dba5ff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, size - .35, 0, 2 * Math.PI);
        ctx.stroke();
      }
    }
    for (const p of frame.players ?? []) {
      if (p.id === frame.id || p.respawn > 0 || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const px = projectX(p.x), py = projectY(p.y);
      ctx.beginPath();
      if (p.bot) {
        ctx.rect(px - size * .72, py - size * .72, size * 1.44, size * 1.44);
      } else {
        ctx.moveTo(px, py - size); ctx.lineTo(px + size, py);
        ctx.lineTo(px, py + size); ctx.lineTo(px - size, py);
        ctx.closePath();
      }
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = INK;
      ctx.stroke();
      ctx.fillStyle = p.bot ? TRACK : RIVAL;
      ctx.fill();
    }
    if (self && !(self.respawn > 0) && Number.isFinite(self.x) && Number.isFinite(self.y)) {
      marker(ctx, projectX(self.x), projectY(self.y), size * 2.05, Number.isFinite(self.aim) ? self.aim : 0);
    }
    ctx.restore();
  }

  const observer = new win.ResizeObserver(layout);
  observer.observe(canvas);
  layout();
  return {
    update(next) {
      frame = next;
      if (pixelRatio !== Math.min(win.devicePixelRatio || 1, 2)) layout();
      else draw();
    },
    dispose() { observer.disconnect(); },
  };
}
