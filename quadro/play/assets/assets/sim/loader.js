// Loads the simulator scripts in order, tagged with the build's asset version (?v=...) so a new
// release never runs against stale cached JS. Standalone debugging works without ?v.
// (A file of its own, not inline: the page's Content-Security-Policy allows no inline script.)
(function () {
  // Until main.js installs its own error reporting, a script that fails to load (a dropped
  // connection) or throws while starting is reported to the app here; otherwise the app would
  // wait for its load timeout and then blame the graphics.
  var reported = false;
  function report(msg) {
    if (reported) return;
    reported = true;
    var s = JSON.stringify({ t: 'error', msg: msg });
    if (window.FlutterBridge) window.FlutterBridge.postMessage(s);
    else if (window.parent !== window) window.parent.postMessage(s, location.origin);
  }
  // capture phase: a script's load error doesn't bubble, but the window sees it on the way down
  window.addEventListener('error', function (e) {
    var el = e.target;
    if (el && el.tagName === 'SCRIPT') {
      if (el.dataset && el.dataset.optional) return; // (ground-tex.js: the sim goes on without it)
      var file = (el.getAttribute('src') || '').split('?')[0];
      // the language: i18n.js (loaded first) takes it from the page's ?lang=; English without it
      report(window.QI18n ? window.QI18n.t('loadScript', { file: file }) : 'Could not load the simulator (' + file + '). Check your connection, then reload.');
    } else if (!window.onerror) {
      report(window.QI18n ? window.QI18n.t('startFailed', { err: e.message }) : 'The simulator failed to start: ' + e.message);
    }
  }, true);
  var v = new URLSearchParams(location.search).get('v');
  var files = ['i18n.js', 'three.min.js', 'noise.js', 'terrain.js', 'world.js', 'structures.js', 'drone.js', 'models.js', 'lessons.js', 'missions.js', 'replay.js', 'coach.js', 'tricks.js', 'audio.js', 'minimap.js', 'post.js', 'feed.js', 'main.js'];
  // document.write from this parser-blocking script: the files run in order, before the page ends
  for (var i = 0; i < files.length; i++) {
    document.write('<script src="' + files[i] + (v ? '?v=' + encodeURIComponent(v) : '') + '"><\/script>');
  }
})();
