/**
 * Builds the sandbox document that runs a generated app.
 *
 * The generated markup is kept as-is; we only inject the React 18 runtime,
 * the JSX compiler and a small bridge that provides `useAppState` (persisted in
 * the project database) plus frame-level error reporting.
 */

export interface FrameOptions {
  code: string;
  projectId: number;
  /** Thumbnails skip network state so lists stay cheap. */
  persist: boolean;
}

const RUNTIME_FLAG = '__AGENT_RUNTIME__';

function bridgeScript({ projectId, persist, origin }: { projectId: number; persist: boolean; origin: string }): string {
  return `
(function () {
  window.${RUNTIME_FLAG} = true;
  var PROJECT_ID = ${JSON.stringify(String(projectId))};
  var PERSIST = ${persist ? 'true' : 'false'};
  // Absolute URL: the sandboxed document has an opaque origin, so relative
  // requests would resolve against an unusable base.
  var API = ${JSON.stringify(`${origin}/api/v1/app-builder/state/`)} + PROJECT_ID + '?key=main';
  var store = {};
  var subs = [];
  var ready = false;

  function notify() {
    for (var i = 0; i < subs.length; i++) {
      try { subs[i](); } catch (e) { /* ignore listener errors */ }
    }
  }

  function reportError(message) {
    try {
      var box = document.getElementById('__agent_error__');
      if (!box) {
        box = document.createElement('div');
        box.id = '__agent_error__';
        box.setAttribute('style', 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483647;background:#fff1f1;border:1px solid #f3b4b4;color:#8a1c1c;border-radius:12px;padding:12px 14px;font:13px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.14)');
        document.body.appendChild(box);
      }
      box.textContent = '应用运行出错：' + message;
    } catch (e) { /* body may not exist yet */ }
    try { parent.postMessage({ source: 'agent-app', type: 'error', message: message }, '*'); } catch (e) {}
  }

  coreSetup();
  function coreSetup() {
    window.addEventListener('error', function (event) {
      var msg = (event && event.message) || '未知错误';
      reportError(msg);
    });
    window.addEventListener('unhandledrejection', function (event) {
      var reason = event && event.reason;
      reportError(reason && reason.message ? reason.message : String(reason || '未处理的异步错误'));
    });
  }

  function load() {
    if (!PERSIST) { ready = true; notify(); return; }
    fetch(API, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (json) {
        if (json && typeof json.data === 'string') {
          try { store.main = JSON.parse(json.data); } catch (e) {}
        }
      })
      .catch(function () {})
      .then(function () { ready = true; notify(); });
  }

  var queued;
  var saving = false;
  function flush() {
    if (!PERSIST) return;
    if (saving || queued === undefined) return;
    var value = queued;
    queued = undefined;
    saving = true;
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: JSON.stringify(value) })
    })
      .catch(function () { queued = value; })
      .then(function () { saving = false; if (queued !== undefined) flush(); });
  }

  window.useAppState = function (defaults) {
    var initial = store.main !== undefined ? store.main : defaults;
    var statePair = React.useState(initial);
    var local = statePair[0];
    var setLocal = statePair[1];
    var readyPair = React.useState(ready);
    var isReady = readyPair[0];
    var setReady = readyPair[1];
    var ref = React.useRef(local);
    ref.current = local;

    React.useEffect(function () {
      var listener = function () {
        if (ready) setReady(true);
        if (store.main !== undefined) setLocal(store.main);
      };
      subs.push(listener);
      if (ready) listener();
      return function () {
        var index = subs.indexOf(listener);
        if (index >= 0) subs.splice(index, 1);
      };
    }, []);

    var update = React.useCallback(function (next) {
      var value = typeof next === 'function' ? next(ref.current) : next;
      ref.current = value;
      store.main = value;
      setLocal(value);
      notify();
      queued = value;
      flush();
    }, []);

    return [local, update, isReady];
  };

  load();

  // Watchdog: generated JSX can fail to compile, leaving an empty root.
  setTimeout(function () {
    var root = document.getElementById('root');
    if (root && root.children.length === 0) {
      reportError('应用没有渲染出内容，可能是代码编译失败');
    }
  }, 3500);
})();
`;
}

export function buildFrameDocument({ code, projectId, persist }: FrameOptions): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const runtime = [
    `<script src="${origin}/vendor/react.production.min.js"></script>`,
    `<script src="${origin}/vendor/react-dom.production.min.js"></script>`,
    `<script src="${origin}/vendor/babel.min.js"></script>`,
    `<script>${bridgeScript({ projectId, persist, origin })}</script>`,
  ].join('\n');

  const head = code.match(/<head[^>]*>/i);
  if (head) {
    return code.replace(head[0], `${head[0]}\n${runtime}`);
  }
  if (/<html[^>]*>/i.test(code)) {
    return code.replace(/<html[^>]*>/i, (tag) => `${tag}\n<head>${runtime}</head>`);
  }
  return `<!DOCTYPE html><html><head>${runtime}</head><body>${code}</body></html>`;
}
