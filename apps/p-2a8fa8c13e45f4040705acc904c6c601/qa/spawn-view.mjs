import { requireCheck, until } from './support.mjs';

// Loopback-only observation of actual Three render calls. No source response,
// input, WebSocket data, placement, visibility or camera properties are changed.
export async function observeRenderedCamera(context) {
  await context.addInitScript(() => {
    const inspector = new EventTarget();
    const view = {};
    globalThis.__THREE_DEVTOOLS__ = inspector;
    globalThis.__ironQaRenderedView = view;
    inspector.addEventListener('observe', ({ detail }) => {
      if (!detail?.isWebGLRenderer) return;
      const render = detail.render;
      detail.render = function (scene, camera) {
        const result = render.call(this, scene, camera);
        if (scene?.isScene && camera?.isOrthographicCamera) {
          view.frame = this.info.render.frame;
          view.calls = this.info.render.calls;
          view.scene = scene;
          view.camera = camera;
          view.at = performance.now();
        }
        return result;
      };
    });
  });
}

export async function inspectSpawnView(viewer, peer) {
  await viewer.page.bringToFront();
  await viewer.page.waitForFunction(() => {
    const view = globalThis.__ironQaRenderedView;
    return view?.frame > 0 && performance.now() - view.at < 1_000;
  }, undefined, { timeout: 20_000 });
  const peerId = peer.trace.welcome.id;
  const findPeer = () => viewer.trace.latest?.players.find(({ id }) => id === peerId);
  const initial = await until('living peer in viewer state before any input', () => {
    const p = findPeer();
    return p?.alive && p.bot === false && p;
  }, 10_000);
  const result = await viewer.page.evaluate(async ({ x, y }) => {
    const { Vector3, Vector2, Raycaster } = await import('/vendor/three.module.js');
    const view = globalThis.__ironQaRenderedView;
    const { camera, scene, frame, calls, at } = view ?? {};
    if (!camera || !scene || !(frame > 0) || !(calls > 0)) return { renderObserved: false };
    const renderAgeMs = Math.round(performance.now() - at);
    const candidates = scene.children.filter((node) => node.visible &&
      Math.hypot(node.position.x - x, node.position.z - y) < 1.05 &&
      node.children.some((child) => child.visible && child.name.startsWith('iron-meridian/')));
    if (candidates.length !== 1) return { renderObserved: true, modelMatch: false, candidates: candidates.length };
    const [model] = candidates;
    const side = [-0.45, 0, 0.45];
    const points = side.flatMap((dx) => [0.7, 1.1, 1.48].map((height) =>
      model.getWorldPosition(new Vector3()).add(new Vector3(dx, height, 0)).project(camera)));
    // Skip the extreme edges and points covered by visible foreground UI.
    const canvas = document.querySelector('#world canvas').getBoundingClientRect();
    const overlays = [...document.querySelectorAll('.match-score, .unit, .radar, .field-message, #move-stick, #aim-stick, .connection, .arena-tag')]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
      .map((el) => el.getBoundingClientRect());
    const projected = points.filter((p) => Math.abs(p.x) < 0.94 && Math.abs(p.y) < 0.94 && Math.abs(p.z) < 1);
    const accessible = projected.filter((p) => {
      const pageX = canvas.left + (1 + p.x) * canvas.width / 2;
      const pageY = canvas.top + (1 - p.y) * canvas.height / 2;
      return pageX >= 0 && pageX < innerWidth && pageY >= 0 && pageY < innerHeight &&
        !overlays.some((box) => pageX >= box.left && pageX <= box.right && pageY >= box.top && pageY <= box.bottom);
    });
    const ray = new Raycaster();
    const belongsToModel = (object) => {
      for (let node = object; node; node = node.parent) if (node === model) return true;
      return false;
    };
    const isMeshBlocker = ({ object, face }) => {
      for (let node = object; node; node = node.parent) if (!node.visible) return false;
      const mat = Array.isArray(object.material) ? object.material[face?.materialIndex ?? 0] : object.material;
      return object.isMesh && mat?.visible !== false && mat?.depthWrite !== false && (!mat?.transparent || mat.opacity >= 0.8);
    };
    let unobstructedRays = 0;
    for (const p of accessible) {
      ray.setFromCamera(new Vector2(p.x, p.y), camera);
      const firstHit = ray.intersectObjects(scene.children, true).find(isMeshBlocker);
      if (firstHit && belongsToModel(firstHit.object)) unobstructedRays++;
    }
    return { renderObserved: true, modelMatch: true, renderAgeMs,
      inFrustumSamples: projected.length, clearOfHUDSamples: accessible.length, unobstructedRays };
  }, { x: initial.x, y: initial.y });
  requireCheck(findPeer()?.alive && Math.hypot(findPeer().x - initial.x, findPeer().y - initial.y) < 0.6,
    'Peer moved or respawned during the pre-input view sample; use a dedicated zero-bot fixture');
  return result;
}
