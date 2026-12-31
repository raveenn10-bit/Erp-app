/* New Year 2027 fireworks. Runs only 1 Jan 2027, 00:00 to 18:00 (data-tz), then does nothing.
   Preview before the day: add ?newyear=preview to any address. Safe to delete after 1 Jan 2027. */
(function () {
  "use strict";
  var tag = document.currentScript, d = (tag && tag.dataset) || {};
  if (window.__ny27) return;
  window.__ny27 = 1;
  var tz = d.tz || "+05:30";
  var START = Date.parse("2027-01-01T00:00:00" + tz), END = Date.parse("2027-01-01T18:00:00" + tz);
  var COLORS = (d.colors || "#ffd166,#ff5d73,#4cc9f0,#b388ff,#5ee6a8").split(",");
  var SKIP = /^\/(si\/)?(admin|erp|pos|customer|portal|login|checkout|cart|book|account|orders|demo|api)(\/|\.html|$)/i;
  // System pages (data-app = pattern of paths): the opening show only, once, and the first touch or key clears it.
  var APP = d.app ? new RegExp(d.app) : null, BUSY = /^\/(pos|billing|loading|r|api)(\/|$)/i;
  var system = function () { return !!APP && APP.test(location.pathname); };
  var preview = /[?&]newyear=preview\b/.test(location.search);
  var now = Date.now();
  if (now >= END) return;
  var calm = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var live = function () { var t = Date.now(); return t < END && (preview || t >= START); };
  var allowed = function () { return system() ? !BUSY.test(location.pathname) : !SKIP.test(location.pathname); };

  if (preview || now >= START) ready(900);
  else setTimeout(function () { ready(0); }, START - now + 50); // a page left open at midnight

  function ready(wait) {
    var go = function () { setTimeout(run, wait); };
    if (document.readyState === "complete") go(); else addEventListener("load", go, { once: true });
  }

  function el(css, text) {
    var n = document.createElement("div");
    n.style.cssText = css;
    if (text) n.textContent = text;
    return n;
  }

  function run() {
    if (!live()) return;
    if (!allowed()) { setTimeout(run, 3000); return; }
    var first = true;
    try { first = preview || !sessionStorage.getItem("ny27"); sessionStorage.setItem("ny27", "1"); } catch (e) {}

    var sys = system();
    if (sys && !first) return;
    var root = el("position:fixed;inset:0;z-index:2147483000;pointer-events:none;overflow:hidden;contain:strict");
    root.setAttribute("aria-hidden", "true");
    root.id = "ny27";
    document.documentElement.appendChild(root);
    var gone = false, born = Date.now(), touch = ["pointerdown", "keydown", "wheel"];
    var clear = function () {
      if (Date.now() - born < 2500) try { sessionStorage.removeItem("ny27"); } catch (e) {}
      stop();
    };
    var stop = function () { gone = true; root.remove(); touch.forEach(function (t) { removeEventListener(t, clear, true); }); };
    if (sys) touch.forEach(function (t) { addEventListener(t, clear, { capture: true, passive: true }); });

    if (first) greeting(root);
    if (calm) { setTimeout(stop, 8000); return; }
    fireworks(root, first ? 9000 : 2600, stop, sys, function () { return gone; });
  }

  function greeting(root) {
    var night = el("position:absolute;inset:0;opacity:0;transition:opacity 1.1s ease;background:linear-gradient(180deg,rgba(4,7,24,.95),rgba(8,12,36,.9) 55%,rgba(14,18,52,.72))");
    var box = el("position:absolute;left:0;right:0;top:50%;padding:0 20px;text-align:center;color:#fff;opacity:0;transform:translateY(-42%) scale(.96);transition:opacity .9s ease,transform 1.3s cubic-bezier(.2,.8,.2,1)");
    box.style.fontFamily = getComputedStyle(document.body).fontFamily;
    box.appendChild(el("font-size:clamp(22px,5.2vw,46px);font-weight:600;line-height:1.2;text-shadow:0 2px 18px rgba(0,0,0,.55)", "Happy New Year"));
    box.appendChild(el("font-size:clamp(84px,23vw,220px);font-weight:800;line-height:1.05;font-variant-numeric:lining-nums;color:#ffd98a;background:linear-gradient(180deg,#fff6d8 12%,#ffd166 52%,#e79a2f 92%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;filter:drop-shadow(0 6px 26px rgba(255,190,80,.38))", "2027"));
    root.appendChild(night); root.appendChild(box);
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      night.style.opacity = "1"; box.style.opacity = "1"; box.style.transform = "translateY(-50%) scale(1)";
    }); });
    setTimeout(function () { box.style.opacity = "0"; box.style.transform = "translateY(-56%) scale(1.02)"; night.style.opacity = "0"; }, 6200);
    setTimeout(function () { night.remove(); box.remove(); }, 7600);
  }

  function fireworks(root, showMs, stop, sys, gone) {
    var cv = document.createElement("canvas"), c = cv.getContext("2d");
    if (!c) return;
    cv.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
    root.insertBefore(cv, root.lastChild && root.children.length > 1 ? root.lastChild : null);
    var W, H, small, rockets = [], sparks = [], t0 = performance.now(), last = t0, next = 0, raf = 0, timer = 0;
    var size = function () {
      var r = Math.min(window.devicePixelRatio || 1, 2);
      W = innerWidth; H = innerHeight; small = W < 700;
      cv.width = W * r; cv.height = H * r; c.setTransform(r, 0, 0, r, 0, 0); c.lineCap = "round";
    };
    var rnd = function (a, b) { return a + Math.random() * (b - a); };
    var pick = function () { return COLORS[(Math.random() * COLORS.length) | 0]; };
    size(); addEventListener("resize", size);

    function launch() {
      var y = H * rnd(0.12, 0.42), rise = H - y, g = 520;
      rockets.push({ x: W * rnd(0.12, 0.88), y: H, vx: rnd(-26, 26), vy: -Math.sqrt(2 * g * rise), g: g, col: pick() });
    }
    function burst(x, y, col) {
      var n = small ? 84 : 140, v = Math.min(W, H) * rnd(0.36, 0.56), ring = Math.random() < 0.15, two = Math.random() < 0.45 ? pick() : col;
      for (var i = 0; i < n && sparks.length < 1300; i++) {
        var a = (i / n) * 6.2832 + rnd(-0.05, 0.05), s = ring ? v * rnd(0.92, 1) : v * Math.sqrt(Math.random());
        sparks.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0, max: rnd(1.1, 2), col: i % 3 ? col : two, w: rnd(1.6, 3), tw: Math.random() < 0.3 });
      }
    }
    function frame(t) {
      raf = 0;
      if (gone()) { removeEventListener("resize", size); return; }
      var dt = Math.min((t - last) / 1000, 0.04), age = t - t0, i, p, k;
      last = t;
      if (age < showMs && t >= next) { launch(); if (!small && Math.random() < 0.4) launch(); next = t + rnd(260, 620); }
      c.clearRect(0, 0, W, H);
      for (i = rockets.length - 1; i >= 0; i--) {
        p = rockets[i]; p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt;
        c.globalAlpha = 0.9; c.strokeStyle = "#ffd98a"; c.lineWidth = 2.2;
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - p.vx * 0.05, p.y - p.vy * 0.05); c.stroke();
        if (p.vy > -40) { burst(p.x, p.y, p.col); rockets.splice(i, 1); }
      }
      var drag = Math.pow(0.16, dt);
      for (i = sparks.length - 1; i >= 0; i--) {
        p = sparks[i]; p.life += dt;
        if (p.life >= p.max) { sparks[i] = sparks[sparks.length - 1]; sparks.pop(); continue; }
        p.vx *= drag; p.vy = p.vy * drag + 62 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
        k = 1 - p.life / p.max;
        c.globalAlpha = p.tw && k < 0.5 && Math.random() < 0.4 ? 0.15 : Math.min(1, k * 1.5);
        c.strokeStyle = p.col; c.lineWidth = p.w * (0.5 + k * 0.5);
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - p.vx * 0.09, p.y - p.vy * 0.09 - 0.1); c.stroke();
        c.globalAlpha *= 0.26; c.lineWidth *= 2.6; // soft glow and a longer trail
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - p.vx * 0.2, p.y - p.vy * 0.2 - 0.1); c.stroke();
      }
      c.globalAlpha = 1;
      if (rockets.length || sparks.length || age < showMs) { raf = requestAnimationFrame(frame); return; }
      c.clearRect(0, 0, W, H);
      if (sys) { removeEventListener("resize", size); stop(); return; }
      timer = setTimeout(quiet, rnd(5000, 9000)); // afterwards: a single firework now and then
    }
    function quiet() {
      if (!live()) { removeEventListener("resize", size); stop(); return; }
      if (document.hidden || !allowed()) { timer = setTimeout(quiet, 3000); return; }
      launch(); last = performance.now(); raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);
  }
})();
