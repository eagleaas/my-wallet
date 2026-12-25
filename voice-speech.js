/* ============================================================================
   WalletSpeech — one way to ask for a spoken sentence, whichever engine the
   device happens to have.

     native : the Android recogniser, through @capacitor-community/speech-recognition
     web    : SpeechRecognition / webkitSpeechRecognition, in a browser

   Both engines send the audio to the phone's own speech service to be turned
   into text — that is how dictation works everywhere on Android. Nothing in
   the wallet is sent with it: only the words come back here, and the parsing
   that follows happens entirely on the device.
   ========================================================================== */
(function (root) {
  "use strict";

  var current = null;      // the recogniser that is listening right now

  function plugin() {
    var C = root.Capacitor;
    return (C && C.Plugins && C.Plugins.SpeechRecognition) || null;
  }
  function WebRecognition() {
    return root.SpeechRecognition || root.webkitSpeechRecognition || null;
  }

  /** "native", "web", or null when this device cannot listen at all. */
  function engine() {
    if (plugin()) return "native";
    if (WebRecognition()) return "web";
    return null;
  }

  function truthy(r) {
    if (r == null) return false;
    if (typeof r === "boolean") return r;
    if (typeof r === "object") return r.available !== false;
    return true;
  }

  /** Resolves true when the engine is there AND the user allows the mic. */
  async function ready() {
    var e = engine();
    if (!e) return false;
    if (e === "web") return true;                 // the browser asks on first use
    var SR = plugin();
    try {
      if (SR.available && !truthy(await SR.available())) return false;
    } catch (err) { /* older builds have no available() */ }
    try {
      var p = SR.checkPermissions ? await SR.checkPermissions() : null;
      if (!p || p.speechRecognition !== "granted") {
        if (SR.requestPermissions) p = await SR.requestPermissions();
      }
      if (p && p.speechRecognition && p.speechRecognition !== "granted") return false;
    } catch (err) { /* permission API absent — start() will ask */ }
    return true;
  }

  /**
   * listen({ lang, onPartial }) -> Promise<string>
   * Rejects with a message meant to be shown as it is.
   */
  function listen(opts) {
    opts = opts || {};
    var lang = opts.lang || "ar-EG";
    var e = engine();
    if (!e) return Promise.reject(new Error("This device has no speech recognition."));
    if (current) return Promise.reject(new Error("Already listening"));

    return e === "native" ? listenNative(lang, opts) : listenWeb(lang, opts);
  }

  async function listenNative(lang, opts) {
    var SR = plugin();
    if (!(await ready())) throw new Error("Microphone permission was not given.");
    current = { native: true };
    try {
      /* partialResults MUST stay false here. With it on, this plugin's start()
         resolves straight away and empty, and every result — the final one
         included — is delivered only as an event. Awaiting start() would then
         always see nothing and report "Nothing was heard". With it off, the
         final matches come back on the promise and an error rejects it.
         The web engine below still streams a live transcript; Android trades
         that for a result that actually arrives. */
      var res = await SR.start({
        language: lang, maxResults: 5,
        partialResults: false, popup: false, prompt: ""
      });
      if (res && res.status === "error") throw new Error(res.message || "Could not listen.");
      var text = (res && res.matches && res.matches[0]) || "";
      if (!text) throw new Error("Nothing was heard — try again.");
      return text;
    } finally {
      current = null;
    }
  }

  function listenWeb(lang, opts) {
    return new Promise(function (resolve, reject) {
      var R = WebRecognition(), r = new R();
      r.lang = lang;
      r.continuous = false;
      r.interimResults = !!opts.onPartial;
      r.maxAlternatives = 3;

      var finalText = "", settled = false;
      function done(fn, arg) { if (settled) return; settled = true; current = null; fn(arg); }

      r.onresult = function (ev) {
        var interim = "";
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          var alt = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) finalText += alt; else interim += alt;
        }
        if (opts.onPartial && interim) opts.onPartial(interim);
      };
      r.onerror = function (ev) {
        var why = ev && ev.error;
        done(reject, new Error(
          why === "not-allowed" || why === "service-not-allowed"
            ? "Microphone permission was refused."
          : why === "no-speech" ? "Nothing was heard — try again."
          : why === "network" ? "Speech recognition needs a connection."
          : "Could not listen (" + (why || "unknown") + ")."));
      };
      r.onend = function () {
        if (finalText.trim()) done(resolve, finalText.trim());
        else done(reject, new Error("Nothing was heard — try again."));
      };

      current = r;
      try { r.start(); }
      catch (err) { done(reject, new Error("Could not start the microphone.")); }
    });
  }

  function stop() {
    if (!current) return;
    try {
      if (current.native) { var SR = plugin(); if (SR && SR.stop) SR.stop(); }
      else if (current.stop) current.stop();
    } catch (err) { /* already stopped */ }
    current = null;
  }

  function listening() { return !!current; }

  /** True where the engine streams words as they are spoken. */
  function streams() { return engine() === "web"; }

  var api = { engine: engine, ready: ready, listen: listen, stop: stop,
              listening: listening, streams: streams };
  root.WalletSpeech = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
