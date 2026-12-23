// "The String": the pencil line and tangles in the page margin.
// `string: false` in a page's front matter turns it off, ?string=1 to 6 forces a drawing.
// Styles are in site.css.
(function () {
  'use strict';

  var main = document.querySelector('main[data-np-string]');
  if (!main || !('ResizeObserver' in window) || !document.createElementNS) return;

  var NS = 'http://www.w3.org/2000/svg';
  var LANE_MIN = 72;      // px, nothing is drawn in a narrower margin
  var LANE_MAX = 150;     // px
  var EDGE = 14;          // gap to the window edge
  var CONTENT_GAP = 26;   // gap to the content
  var CLEAR = 14;         // gap to anything sticking into the margin
  var PEN = 0.72;         // pen height, fraction of the window
  var PEN_SPEED = 1400;   // px/s
  var INK_SPEED = 230;    // px/s
  var INK_TRAVEL = 90;    // px the pen moves while a tangle goes from blank to finished
  var INK_LONGEST = 4.5;  // max seconds per tangle
  var NOTE_WIDTH = 114;   // px, narrower if the margin is
  var SETS = 6;           // drawings per page
  var BLOCKERS = 'img,video,iframe,canvas,figure,picture,button,input,select,textarea,' +
    'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,table,.slider';
  var TEXT = /^(H[1-6]|P|LI|DT|DD|BLOCKQUOTE)$/;

  // Page effects. false turns one off.
  var EFFECTS = {
    frames: true,      // border round a section's main photo
    flourishes: true,  // under headings
    breaks: true,      // across section breaks
    tendrils: true     // to headings near the line
  };

  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  var asked = /[?&]string=(\d+)/.exec(location.search);
  // picked once, so a redraw keeps the same drawing
  var set = asked ? (asked[1] - 1 + SETS) % SETS : Math.floor(Math.random() * SETS);
  var seed = hash(location.pathname + (set ? '#' + set : ''));
  var svg = null;
  var notes = null;
  var geo = null;
  var drawn = null;        // what the last build measured and placed
  var drawnY = -Infinity;  // pen position, relative to main
  var target = -Infinity;
  var frame = 0;
  var lastTime = 0;
  var started = false;

  /* Helpers */

  var PI = Math.PI;

  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  // mulberry32
  function randomFrom(s) {
    return function () {
      s = s + 0x6D2B79F5 | 0;
      var t = Math.imul(s ^ s >>> 15, 1 | s);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function node(name, attrs, parent) {
    var n = document.createElementNS(NS, name);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }

  function n1(v) { return Math.round(v * 10) / 10; }

  function polyline(pts) {
    var d = '';
    for (var i = 0; i < pts.length; i++) d += (i ? 'L' : 'M') + n1(pts[i][0]) + ' ' + n1(pts[i][1]);
    return d;
  }

  function bezier(p0, p1, p2, p3, t) {
    var u = 1 - t;
    return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
  }

  function curvePts(p0, p1, p2, p3, n) {
    var pts = [];
    for (var i = 0; i <= n; i++) pts.push(bezier(p0, p1, p2, p3, i / n));
    return pts;
  }

  // Catmull-Rom control points between pts[i] and pts[i + 1]
  function controls(pts, i) {
    var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    return [[p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]];
  }

  function smooth(pts, from, to) {
    from = from || 0;
    if (to === undefined) to = pts.length - 1;
    var d = 'M' + n1(pts[from][0]) + ' ' + n1(pts[from][1]);
    for (var i = from; i < to; i++) {
      d += 'C' + controls(pts, i).concat([pts[i + 1]]).map(function (p) { return n1(p[0]) + ' ' + n1(p[1]); }).join(' ');
    }
    return d;
  }

  // Points every `gap` px along smooth(pts). getPointAtLength froze long pages.
  function pointsOf(d) {
    var n = d.match(/-?[\d.]+/g), pts = [];
    for (var i = 0; i + 1 < n.length; i += 2) pts.push([+n[i], +n[i + 1]]);
    return pts;
  }

  // Exact for straight lines, a touch long for curves. getTotalLength() makes the browser lay out the page every time.
  function lengthOf(d) {
    return pointsOf(d).reduce(function (sum, p, i, pts) {
      return i ? sum + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0;
    }, 0);
  }

  function walk(pts, gap) {
    var out = [{ len: 0, x: pts[0][0], y: pts[0][1] }], len = 0, next = gap, p = pts[0];
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1], c = controls(pts, i);
      var n = Math.max(4, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2));
      for (var k = 1; k <= n; k++) {
        var q = bezier(a, c[0], c[1], b, k / n), d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        while (d && len + d >= next) {
          var f = (next - len) / d;
          out.push({ len: next, x: p[0] + (q[0] - p[0]) * f, y: p[1] + (q[1] - p[1]) * f });
          next += gap;
        }
        len += d;
        p = q;
      }
    }
    if (len > out[out.length - 1].len) out.push({ len: len, x: p[0], y: p[1] });
    return out;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* Pen strokes */

  function penCircle(cx, cy, r, rand) {
    var a0 = rand() * PI * 2;
    var turn = PI * 2 + 0.18 + rand() * 0.22;
    var steps = Math.max(14, Math.round(r * 2.4));
    var wob = rand() * 6.28, drift = (rand() - 0.5) * 0.08;
    var pts = [];
    for (var i = 0; i <= steps; i++) {
      var t = i / steps, a = a0 + turn * t;
      var rr = r * (1 + 0.035 * Math.sin(a * 2 + wob) + drift * t);
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    return polyline(pts);
  }

  // Printemp
  function penSpiral(cx, cy, R, dir, rand) {
    var a0 = rand() * PI * 2;
    var turns = 1.7 + R / 7;
    var T = turns * PI * 2;
    var pts = [];
    for (var th = 0; th <= T + PI * 2 + 0.2; th += 0.16) {
      var r = th < T ? R * Math.pow(th / T, 0.9) : R * (1 + 0.025 * Math.sin(th * 3));
      var a = a0 + dir * th;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return polyline(pts);
  }

  // fromA: start exactly at a, no overshoot
  function sketchLine(a, b, rand, fromA) {
    var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    var o0 = fromA ? 0 : 1.5 + rand() * 2.5, o1 = 1.5 + rand() * 2.5, bow = (rand() - 0.5) * Math.min(3, L / 60);
    var n = Math.max(2, Math.round(L / 36)), pts = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n, u = -o0 + (L + o0 + o1) * t;
      var v = bow * Math.sin(PI * t) + (i && i < n ? (rand() - 0.5) * 0.7 : 0);
      pts.push([a[0] + ux * u + nx * v, a[1] + uy * u + ny * v]);
    }
    return smooth(pts);
  }

  // turn: -1 curls left, 1 right. Returns the centre of the curl.
  function curlOn(pts, r, turn) {
    var p = pts[pts.length - 1], q = pts[pts.length - 2];
    var dx = p[0] - q[0], dy = p[1] - q[1], d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    var cx = p[0] + (turn > 0 ? -dy : dy) * r, cy = p[1] + (turn > 0 ? dx : -dx) * r;
    var a0 = Math.atan2(p[1] - cy, p[0] - cx);
    for (var t = 0.1; t <= 1.001; t += 0.1) {
      var a = a0 + turn * t * PI * 1.45, rr = r * (1 - 0.4 * t);
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    return [cx, cy];
  }

  // dir: 1 right, -1 left
  function flourishArm(x, y, L, dir, rand) {
    var p0 = [x, y], p1 = [x + dir * L * 0.3, y + 3.5 + rand()], p2 = [x + dir * L * 0.68, y - 3.2 - rand()], p3 = [x + dir * L, y - 0.6];
    var pts = curvePts(p0, p1, p2, p3, 18);
    var c = curlOn(pts, 3.6, -dir);
    return { d: polyline(pts), centre: c };
  }

  /* Tangles. Each takes c and returns marks in drawing order.
   * c: y, h (top and height), side (-1 left, 1 right), room (max reach), left, right (limits),
   *    s (scale), rand, at(y) (point and tangent on the string)
   * marks: {d} stroke, {dot: [x, y, r]}, {fill: d} */

  function tipple(c) {
    var rand = c.rand, s = c.s;
    var midY = c.y + c.h * 0.5;
    var sx = c.at(midY).x;
    var rw = Math.min(c.room * 0.5 - 2, 30 * s), rh = c.h * 0.46;
    var cx = sx + c.side * (rw + 3);
    var rMax = 9.5 * s, rMin = 1.9 * s, tries = 620, found = [];
    for (var i = 0; i < tries; i++) {
      var r = rMax - (rMax - rMin) * Math.pow(i / tries, 0.55) * (0.85 + rand() * 0.15);
      var x = cx + (rand() * 2 - 1) * rw, y = midY + (rand() * 2 - 1) * rh;
      var ex = (x - cx) / Math.max(1, rw - r * 0.6), ey = (y - midY) / Math.max(1, rh - r * 0.6);
      if (ex * ex + ey * ey > 1) continue;
      if (c.side * (x - c.at(y).x) < r + 2.6) continue;  // keep off the string
      if (x - r < c.left || x + r > c.right) continue;
      var ok = true;
      for (var j = 0; j < found.length && ok; j++) {
        var q = found[j], dx = q[0] - x, dy = q[1] - y;
        if (dx * dx + dy * dy < (q[2] + r + 1.4) * (q[2] + r + 1.4)) ok = false;
      }
      if (ok) found.push([x, y, r]);
    }
    // from the string outwards
    var ax = c.at(midY).x;
    found.sort(function (a, b) {
      return (Math.abs(a[0] - ax) + Math.abs(a[1] - midY) * 0.55) - (Math.abs(b[0] - ax) + Math.abs(b[1] - midY) * 0.55);
    });
    return found.map(function (q) {
      return q[2] < 2.4 * s && rand() < 0.5 ? { dot: [q[0], q[1], q[2] * 0.7] } : { d: penCircle(q[0], q[1], q[2], rand) };
    });
  }

  function printemp(c) {
    var rand = c.rand, s = c.s, marks = [], placed = [];
    var sizes = [12.5 * s, 9.2 * s, 7 * s, 5.2 * s];
    var y = c.y + sizes[0] + 4;
    var first = [c.at(y).x + c.side * (sizes[0] + 3.5), y, sizes[0]];
    placed.push(first);
    for (var k = 1; k < sizes.length; k++) {
      var R = sizes[k], best = null;
      for (var t = 0; t < 40 && !best; t++) {
        var from = placed[Math.floor(rand() * placed.length)];
        var ang = PI * (0.15 + rand() * 0.7);  // mostly downwards
        var x = from[0] + Math.cos(ang) * (from[2] + R + 1.6) * (rand() < 0.5 ? 1 : -1);
        var yy = from[1] + Math.sin(ang) * (from[2] + R + 1.6);
        if (c.side * (x - c.at(yy).x) < R + 2.6 || x - R < c.left || x + R > c.right || yy + R > c.y + c.h) continue;
        var ok = placed.every(function (q) { return Math.hypot(q[0] - x, q[1] - yy) >= q[2] + R + 1.2; });
        if (ok) best = [x, yy, R];
      }
      if (best) placed.push(best);
    }
    placed.forEach(function (q, i) { marks.push({ d: penSpiral(q[0], q[1], q[2], i % 2 ? -1 : 1, rand) }); });
    // small circles in the gaps
    for (var n = 0, tries = 0; n < 4 && tries < 200; tries++) {
      var r = (1.6 + rand() * 1.8) * s;
      var px = placed[0][0] + (rand() * 2 - 1) * c.room * 0.5, py = c.y + rand() * c.h;
      if (c.side * (px - c.at(py).x) < r + 2.6 || px - r < c.left || px + r > c.right) continue;
      if (placed.every(function (q) { return Math.hypot(q[0] - px, q[1] - py) >= q[2] + r + 1.6; }) &&
          Math.min.apply(null, placed.map(function (q) { return Math.hypot(q[0] - px, q[1] - py) - q[2]; })) < 9 * s) {
        placed.push([px, py, r]);
        marks.push(n % 2 ? { dot: [px, py, r * 0.6] } : { d: penCircle(px, py, r, rand) });
        n++;
      }
    }
    return marks;
  }

  function fescu(c) {
    var rand = c.rand, s = c.s, marks = [], sizes = [1, 0.84, 0.68];
    for (var i = 0; i < sizes.length; i++) {
      var b = c.at(c.y + c.h * (0.42 + 0.24 * i) + (rand() - 0.5) * 6);
      var L = Math.min(c.room - 12, (46 + rand() * 10) * s) * sizes[i];
      var p0 = [b.x, b.y];
      var p1 = [b.x + c.side * L * (0.12 + rand() * 0.06), b.y - L * 0.55];
      var p2 = [b.x + c.side * L * 0.82, b.y - L * (0.86 + rand() * 0.1)];
      var p3 = [b.x + c.side * L, b.y - L * 0.42];
      var pts = curvePts(p0, p1, p2, p3, 20);
      // curl
      var dx = p3[0] - p2[0], dy = p3[1] - p2[1], d = Math.hypot(dx, dy);
      dx /= d; dy /= d;
      var cr = (4.2 + rand() * 0.8) * s;
      var cc = [p3[0] - c.side * dy * cr, p3[1] + c.side * dx * cr];
      var a0 = Math.atan2(p3[1] - cc[1], p3[0] - cc[0]);
      for (var t = 0.1; t <= 1.001; t += 0.1) {
        var a = a0 + c.side * t * PI * 1.45, rr = cr * (1 - 0.38 * t);
        pts.push([cc[0] + Math.cos(a) * rr, cc[1] + Math.sin(a) * rr]);
      }
      marks.push({ d: polyline(pts) });
      marks.push({ dot: [cc[0], cc[1], 1.7 * s] });
      // hairs
      for (var h = 0; h < 3; h++) {
        var ht = 0.5 + h * 0.15;
        var q = bezier(p0, p1, p2, p3, ht), q2 = bezier(p0, p1, p2, p3, ht + 0.02);
        var tx = q2[0] - q[0], ty = q2[1] - q[1], tl = Math.hypot(tx, ty) || 1;
        var ox = c.side * ty / tl, oy = -c.side * tx / tl;
        var hl = (5 + rand() * 2.5) * s * sizes[i];
        marks.push({ d: polyline([[q[0] + ox * 1.2, q[1] + oy * 1.2], [q[0] + ox * hl + tx / tl * hl * 0.35, q[1] + oy * hl + ty / tl * hl * 0.35]]) });
      }
    }
    return marks;
  }

  // u0..u1: part of the length to draw. wScale: width multiplier.
  function leafShape(x, y, dx, dy, L, W, bend, u0, u1, wScale) {
    var nx = -dy, ny = dx, pts = [], t, k;
    for (k = 1; k >= -1; k -= 2) {
      for (t = 0; t <= 1.0001; t += 0.06) {
        var tt = k > 0 ? t : 1 - t;
        var u = L * (u0 + (u1 - u0) * tt);
        var v = k * W * wScale * Math.pow(Math.sin(PI * tt), 0.85) * (1 - 0.22 * tt) * (k > 0 ? 1.04 : 0.94) +
          bend * Math.sin(PI * tt);
        pts.push([x + dx * u + nx * v, y + dy * u + ny * v]);
      }
    }
    return polyline(pts);
  }

  function leaves(c) {
    var rand = c.rand, s = c.s, marks = [];
    var angles = [-0.5, 0.02, 0.5], sizes = [0.86, 1, 0.8];
    for (var i = 0; i < 3; i++) {
      var b = c.at(c.y + c.h * (0.2 + 0.3 * i) + (rand() - 0.5) * 5);
      var L = Math.min(c.room - 8, (40 + rand() * 8) * s) * sizes[i];
      var ang = angles[i] + (rand() - 0.5) * 0.16;
      var dx = c.side * Math.cos(ang), dy = Math.sin(ang);
      var nx = -dy, ny = dx;
      var W = L * (0.27 + rand() * 0.04), bend = (rand() - 0.5) * 0.12 * L;
      marks.push({ d: leafShape(b.x, b.y, dx, dy, L, W, bend, 0, 1, 1) });
      marks.push({ d: leafShape(b.x, b.y, dx, dy, L, W, bend, 0.16, 0.84, 0.5) });
      var vein = [];
      for (var t = 0.05; t <= 0.72; t += 0.08) {
        var u = L * t, v = bend * Math.sin(PI * t);
        vein.push([b.x + dx * u + nx * v, b.y + dy * u + ny * v]);
      }
      marks.push({ d: polyline(vein) });
    }
    return marks;
  }

  function beadlines(c) {
    var rand = c.rand, s = c.s, marks = [];
    var y = c.y, big = true;
    while (true) {
      var r = (big ? 5.4 : 3) * s * (0.92 + rand() * 0.16);
      if (y + r * 2 > c.y + c.h) break;
      var p = c.at(y + r);
      marks.push({ d: penCircle(p.x, p.y, r, rand) });
      if (big) marks.push({ dot: [p.x, p.y, 0.95 * s] });
      y += r * 2 + 1.6 * s;
      big = !big;
    }
    return marks;
  }

  // c.gap: angle the line comes in at
  function flower(c) {
    var rand = c.rand, s = c.s, marks = [{ d: penCircle(c.x, c.y, c.r0, rand) }];
    for (var k = 0; k < 5; k++) {
      var i = k % 2 ? 4 - (k >> 1) : k >> 1;  // alternate sides
      var a = c.gap + PI / 5 + i * PI * 2 / 5 + (rand() - 0.5) * 0.08;
      var dx = Math.cos(a), dy = Math.sin(a), L = c.L * (0.94 + rand() * 0.08);
      var bx = c.x + dx * (c.r0 + 1.3), by = c.y + dy * (c.r0 + 1.3);
      var W = L * 0.34, bend = (rand() - 0.5) * 0.08 * L;
      marks.push({ d: leafShape(bx, by, dx, dy, L, W, bend, 0, 1, 1) });
      marks.push({ d: leafShape(bx, by, dx, dy, L, W, bend, 0.2, 0.8, 0.45) });
    }
    for (k = 1; k < 5; k++) {
      var b = c.gap + k * PI * 2 / 5, rr = c.r0 + c.L * 0.62;
      marks.push({ dot: [c.x + Math.cos(b) * rr, c.y + Math.sin(b) * rr, 1.05 * s] });
    }
    return marks;
  }

  // The tangles below use local [u, v] points: u out from the string, v down.
  // Angle 0 points out, PI / 2 down.

  // tilt: turn with the string
  function spot(c, y, tilt) {
    var b = c.at(y), s = c.s, tx = tilt ? b.tx : 0, ty = tilt ? b.ty : 1;
    return withMarks(c, function (p) {
      var u = p[0], v = p[1];
      if (u === 0 && !tilt) return [c.at(b.y + v * s).x, b.y + v * s];
      return [b.x + (c.side * u * ty + v * tx) * s, b.y + (v * ty - c.side * u * tx) * s];
    });
  }

  // Like spot, but bends with the string. Points are [down, out].
  function ribbon(c, x0) {
    return withMarks(c, function (p) {
      var b = c.at(c.y + p[0] * c.s), out = c.side * (x0 + p[1]) * c.s;
      return [b.x + out * b.ty, b.y - out * b.tx];
    });
  }

  function withMarks(c, P) {
    P.line = function (pts) { return { d: polyline(pts.map(P)) }; };
    P.curve = function (pts) { return { d: smooth(pts.map(P)) }; };
    P.fill = function (pts) { return { fill: polyline(pts.map(P)) + 'Z' }; };
    P.dot = function (p, r) { var q = P(p); return { dot: [q[0], q[1], r * c.s] }; };
    P.ring = function (p, r) { var q = P(p); return { d: penCircle(q[0], q[1], r * c.s, c.rand) }; };
    P.arc = function (centre, r, a0, a1) {
      return P.line(arcPts(centre, r, a0, a1, Math.max(6, Math.ceil(Math.abs(a1 - a0) * r / 2.5))));
    };
    return P;
  }

  function mid(c) { return c.y + c.h / 2; }

  function jit(c, k) { return (c.rand() - 0.5) * 2 * k; }

  function along(p, a, r) { return [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r]; }

  function between(A, B, t) { return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]; }

  // n evenly spaced angles over the half circle facing out
  function fan(n, fn) { for (var i = 0; i < n; i++) fn(-PI / 2 + PI * (i + 0.5) / n, i); }

  function arcPts(centre, r, a0, a1, n) {
    var pts = [];
    for (var i = 0; i <= n; i++) pts.push(along(centre, a0 + (a1 - a0) * i / n, r));
    return pts;
  }

  // half(t) returns [distance along, width]
  function outline(p, a, half) {
    var pts = [], n = 12, dx = Math.cos(a), dy = Math.sin(a);
    [1, -1].forEach(function (side) {
      for (var i = 0; i <= n; i++) {
        var q = half(side > 0 ? i / n : 1 - i / n), w = side * q[1];
        pts.push([p[0] + dx * q[0] - dy * w, p[1] + dy * q[0] + dx * w]);
      }
    });
    return pts;
  }

  function petalPts(p, a, L, W) {
    return outline(p, a, function (t) {
      var u = 1 - Math.pow(1 - t, 1.5);
      return [L * u, W * 2.6 * u * Math.sqrt(Math.max(0, 1 - u))];
    });
  }

  function leafPts(p, a, L, W) {
    return outline(p, a, function (t) { return [L * t, leafWidth(t, W)]; });
  }
  function leafWidth(t, W) { return W * Math.pow(Math.sin(PI * t), 0.9); }

  // p is the tip
  function heartPts(p, a, w) {
    var pts = [], dx = Math.cos(a), dy = Math.sin(a), k = w / 32;
    for (var i = 0; i <= 26; i++) {
      var t = PI + i / 26 * PI * 2, x = 16 * Math.pow(Math.sin(t), 3) * k;
      var y = (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 17) * k;
      pts.push([p[0] + dx * y - dy * x, p[1] + dy * y + dx * x]);
    }
    return pts;
  }

  // touch: angle where the stem meets the spiral. pull: how long the stem holds its direction.
  var ARM = 16;  // points in the stem
  function armPts(from, a, centre, r, dir, touch, turns, pull) {
    var end = along(centre, touch, r), k = Math.hypot(end[0] - from[0], end[1] - from[1]) * pull;
    var pts = curvePts(from, along(from, a, k), along(end, touch + dir * PI / 2, -k), end, ARM);
    var T = turns * PI * 2;
    for (var th = 0.2; th <= T; th += 0.2) pts.push(along(centre, touch + dir * th, r * (1 - 0.9 * th / T)));
    return pts;
  }

  // the other edge of an arm, w away at the start
  function taper(arm, w) {
    var out = [];
    for (var i = 0; i <= ARM; i++) {
      var a = arm[Math.max(0, i - 1)], b = arm[i + 1], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      var k = w * Math.pow(1 - i / ARM, 0.7) / d;
      out.push([arm[i][0] - (b[1] - a[1]) * k, arm[i][1] + (b[0] - a[0]) * k]);
    }
    return out;
  }

  // poly has to be convex
  function hatch(poly, a, gap) {
    var nx = -Math.sin(a), ny = Math.cos(a);
    var ds = poly.map(function (p) { return p[0] * nx + p[1] * ny; });
    var out = [], lo = Math.min.apply(null, ds), hi = Math.max.apply(null, ds);
    for (var d = lo + gap * 0.6; d < hi - gap * 0.2; d += gap) {
      var hit = [];
      for (var i = 0; i < poly.length; i++) {
        var j = (i + 1) % poly.length, A = ds[i] - d, B = ds[j] - d;
        if (A * B < 0) hit.push(between(poly[i], poly[j], A / (A - B)));
      }
      if (hit.length === 2 && Math.hypot(hit[0][0] - hit[1][0], hit[0][1] - hit[1][1]) > 2) out.push(hit);
    }
    return out;
  }

  // k: inset
  function pocket(u, v, w, h, k) {
    return [
      [u - w / 2 + k, v],
      [u - w / 2 + k * 1.05, v + h * 0.62 - k * 0.3],
      [u, v + h - k * 1.25],
      [u + w / 2 - k * 1.05, v + h * 0.62 - k * 0.3],
      [u + w / 2 - k, v]
    ];
  }

  // n: steps of about `gap` along each side
  function sides(corners, gap, fn) {
    for (var i = 0; i < corners.length - 1; i++) {
      var A = corners[i], B = corners[i + 1];
      fn(A, B, Math.round(Math.hypot(B[0] - A[0], B[1] - A[1]) / gap));
    }
  }

  /* Nidhi's tangles, from the blog step-outs */

  function zowlyn(c) {
    var P = spot(c, mid(c)), m = [];
    m.push(P.curve([[0, 24], [14, 21], [30, 22.5], [46, 21], [61, 25]]));
    m.push(P.curve([[1, 27.5], [15, 25], [30, 26.5], [45, 25.5], [61, 25]]));
    function owl(u, v, k) {  // (u, v) is the feet
      function q(p) { return [u + p[0] * k, v + p[1] * k]; }
      [-1, 1].forEach(function (d) {
        var body = [[0, -39.5], [d * 7, -41], [d * 12, -36], [d * 11.5, -29], [d * 8.6, -24.5],
          [d * 12.5, -19], [d * 14, -11], [d * 10.5, -3], [d * 4, -0.6], [0, -0.4]];
        m.push(P.curve(body.map(q)));
      });
      m.push(P.curve([[-13, -48], [-7.5, -42.5], [0, -36.5], [7.5, -42.5], [13, -48]].map(q)));  // brows
      [-1, 1].forEach(function (d) {
        var eye = q([d * 5.1, -33]);
        m.push(P.ring(eye, 4.3 * k), P.dot(eye, 1.7 * k));
      });
      m.push(P.fill([[-1.7, -29.5], [1.7, -29.5], [0, -25.5]].map(q)));  // beak
      var feathers = [[-5, -18], [0, -18.5], [5, -18], [-7.5, -12.5], [-2.5, -12.5], [2.5, -12.5],
        [7.5, -12.5], [-5, -7], [0, -7], [5, -7]];
      feathers.forEach(function (p) {
        m.push(P.line([[p[0] - 1.5, p[1] - 1.2], [p[0], p[1] + 1], [p[0] + 1.5, p[1] - 1.2]].map(q)));
      });
      [-1, 1].forEach(function (d) {  // feet
        m.push(P.curve([[d * 6.4, 0], [d * 6.2, 3.6], [d * 4.6, 4.2], [d * 3.2, 3.6], [d * 3, 0]].map(q)));
      });
    }
    owl(19, 21, 1);
    owl(46, 20.5, 0.8);
    m.push(P.line(leafPts([9, 27], 1.05, 14, 3.4)));
    m.push(P.line(leafPts([33, 27.5], 1.9, 12, 3)));
    m.push(P.line(leafPts([52, 26.5], 1.1, 12, 3)));
    return m;
  }

  function spySpring(c) {
    var P = spot(c, mid(c), true), m = [], hub = [12, 0], p = P(hub);
    m.push({ d: penSpiral(p[0], p[1], 6 * c.s, 1, c.rand) });
    for (var i = 0; i < 9; i++) {
      var a = i / 9 * PI * 2;
      m.push(P.arc(along(hub, a, 7.6), 2.7, a - 1.45, a + 1.45));
    }
    function arm(a, centre, r, dir, touch) {
      var pts = armPts(along(hub, a, 10.6), a, centre, r, dir, touch, 2.3, 0.4);
      m.push(P.line(pts), P.line(taper(pts, 3.4 * dir)));
    }
    arm(-1.25, [30, -43], 9.4, 1, 3);
    arm(-0.55, [50, -20], 9.8, 1, 3.3);
    arm(0.12, [47, 7], 7.6, -1, 2.6);
    arm(0.66, [44, 32], 9.6, -1, 3);
    arm(1.3, [18, 45], 8, -1, 3.1);
    var bubbles = [[33, -13, 2.2], [37.5, -9.5, 1.5], [33, -8, 1.3], [31, 17, 2], [27.5, 20.5, 1.4],
      [15, -31, 1.8], [18, -34.5, 1.2]];
    bubbles.forEach(function (b) { m.push(P.ring(b, b[2])); });
    return m;
  }

  function heartFlare(c) {
    var P = spot(c, mid(c), true), m = [], hub = [1, 0];
    m.push(P.fill(arcPts(hub, 5.4, -PI / 2, PI / 2, 14)));
    m.push(P.arc(hub, 8, -PI / 2, PI / 2), P.arc(hub, 11.4, -PI / 2, PI / 2));
    for (var i = 0; i < 6; i++) {
      var a0 = -PI / 2 + PI * (i * 2 + 0.5) / 12, a1 = a0 + PI / 12;
      m.push(P.fill([along(hub, a0, 8), along(hub, a0, 11.4), along(hub, a1, 11.4), along(hub, a1, 8)]));
    }
    fan(8, function (a) { m.push(P.ring(along(hub, a, 14.7), 2.6)); });
    [47, 52, 57, 60, 56, 53, 46].forEach(function (length, i) {
      var a = (-78 + 26 * i) * PI / 180, len = length + jit(c, 2), way = i % 2 ? 1 : -1, pts = [];
      function at(r) { return along(along(hub, a, r), a + PI / 2, way * 1.5 * Math.sin((r - 18) / 9)); }
      for (var r = 18.4; r <= len; r += 2) pts.push(at(r));
      m.push(P.line(pts));
      m.push(P.fill(heartPts(at(18 + (len - 18) * 0.3), a + way * 0.5, 5.6)));
      m.push(P.fill(heartPts(at(18 + (len - 18) * 0.68), a, 4.6)));
      m.push(P.dot(at(len + 1), 1.15));
    });
    return m;
  }

  function heartsUpDown(c) {
    var P = spot(c, mid(c), true), m = [], O = [0, 0], R0 = 25, R1 = 45, n = 7, i;
    [R0, R1].forEach(function (r) { m.push(P.arc(O, r, -PI / 2 + 0.02, PI / 2 - 0.02)); });
    for (i = 0; i < n; i++) {
      var a = -PI / 2 + 0.07 + (PI - 0.14) * (i + 0.5) / n, out = i % 2 === 0;
      m.push(P.line(heartPts(along(O, a, out ? R0 + 1.6 : R1 - 1.6), out ? a : a + PI, 16.4)));
      if (i === n - 1) break;
      var b = a + PI / n / 2;
      m.push(P.ring(along(O, b, R0 + 3.2), 1.7), P.dot(along(O, b, R1 - 2.6), 1.1));
    }
    fan(13, function (a, i) {
      var out = i % 2;
      m.push(P.line(heartPts(along(O, a, out ? R1 + 2.4 : R1 + 10.4), out ? a : a + PI, 7.6)));
    });
    var rim = [];
    for (i = 0; i <= 90; i++) rim.push(along(O, -PI / 2 + PI * i / 90, R1 + 13 + Math.sin(i * 1.4) * 0.8));
    m.push(P.line(rim));
    return m;
  }

  function pokett(c) {
    var P = spot(c, mid(c)), m = [];
    function corners(k) { return pocket(32, -28.6, 46, 56, k); }
    m.push(P.curve([[0, -30], [18, -32], [38, -31], [62, -33]]));
    m.push(P.curve([[0, -27.4], [18, -29.3], [38, -28.3], [61, -30]]));
    m.push(P.line(corners(0)), P.line(corners(5.5)));
    sides(corners(2.75), 5.6, function (A, B, n) {
      for (var k = 0; k < n; k++) m.push(P.line([between(A, B, (k + 0.22) / n), between(A, B, (k + 0.78) / n)]));
    });
    [0.9, -0.9].forEach(function (a) {
      hatch(corners(5.5), a, 5.4).forEach(function (h) { m.push(P.line(h)); });
    });
    sides(corners(0), 5.2, function (A, B, n) {
      var a = Math.atan2(B[1] - A[1], B[0] - A[0]), pts = [];
      for (var k = 0; k < n; k++) for (var j = 0; j <= 6; j++) {
        var on = between(A, B, (k + (1 - Math.cos(j / 6 * PI)) / 2) / n);
        pts.push(along(on, a + PI / 2, Math.sin(j / 6 * PI) * 2.7));
      }
      m.push(P.line(pts));
    });
    return m;
  }

  function pataaka(c) {
    var P = spot(c, mid(c)), m = [];
    function swag(from, to, sag, n, k) {  // n pennants, k scale
      function at(t) { var p = between(from, to, t); return [p[0], p[1] + sag * 4 * t * (1 - t)]; }
      [0, 2.8].forEach(function (drop) {
        var pts = [];
        for (var i = 0; i <= 20; i++) { var p = at(i / 20); pts.push([p[0], p[1] + drop]); }
        m.push(P.line(pts));
      });
      for (var i = 0; i < n; i++) {
        var p = at((i + 0.86) / (n + 0.42)), u = p[0], v = p[1] + 2.8, w = 9.4 * k, h = 15.5 * k;
        var inner = pocket(u, v, w, h, 2.6);
        m.push(P.line(pocket(u, v, w, h, 0)), P.line(inner));
        hatch(inner, 0.9, 2.6).forEach(function (q) { m.push(P.line(q)); });
        for (var j = 0; j < 2 + i % 2; j++) {
          var top = v + h + 2.6 + j * 5.6;
          m.push(P.line([[u, top], [u + jit(c, 0.3), top + 3.2]]));
        }
      }
    }
    swag([0, -46], [60, -50], 14, 5, 1);
    swag([0, 4], [50, 2], 11, 4, 0.94);
    m.push(P.ring([61.5, -49], 1.9), P.ring([51.6, 3.2], 1.8));
    return m;
  }

  function worthwhile(c) {
    var P = spot(c, mid(c)), m = [], T = 10, n = 6, rows = [-53, -18, 17, 52];
    function bend(i, row) { return [i * T, row + (i % 2 ? -5 : 5)]; }
    rows.forEach(function (row, j) {
      var pts = [];
      for (var i = 0; i <= n; i++) pts.push(bend(i, row));
      m.push(P.line(pts));
      if (j > 0 && j < rows.length - 1) return;
      var d = j ? 1 : -1;  // dotted border on the outer rows
      m.push(P.line(pts.map(function (p) { return [p[0], p[1] + d * 4.4]; })));
      for (i = 0; i < n; i++) m.push(P.dot([(i + 0.5) * T, row + d * 2.2], 0.9));
    });
    for (var j = 0; j < rows.length - 1; j++) for (var i = 1; i <= n; i++) {
      var d = i % 2 ? -1 : 1, p = bend(i, rows[d > 0 ? j : j + 1]);
      m.push(P.line([p, [p[0] + jit(c, 0.3), p[1] + d * 4.6]]));
      m.push(P.ring([p[0], p[1] + d * 8.8], 4.1), P.dot([p[0] - 0.4, p[1] + d * 8.4], 2));
    }
    return m;
  }

  function florile(c) {
    var P = spot(c, mid(c), true), m = [], a = 12.4, flowers = [], gaps = [];
    for (var j = -4; j <= 4; j++) for (var i = 0; i <= 3; i++) {
      var p = [(i + 1) * a - 0.4, j * a];
      if ((i + j) % 2) gaps.push(p);
      else if (p[0] / 72 + Math.abs(p[1]) / 62 < 0.98) flowers.push(p);
    }
    function order(p) { return p[0] + Math.abs(p[1]) * 0.4; }
    flowers.sort(function (p, q) { return order(p) - order(q); });
    flowers.forEach(function (f) {
      var k;
      for (k = 0; k < 4; k++) m.push(P.line(petalPts(f, k * PI / 2, a * 0.88, 3.5)));
      for (k = 0; k < 4; k++) m.push(P.line([along(f, (k + 0.5) * PI / 2, 3), along(f, (k + 0.5) * PI / 2, a * 0.66)]));
      if (f[0] < a * 1.1) m.push(P.dot([0.4, f[1]], 1));
    });
    gaps.forEach(function (g) {
      var beside = flowers.some(function (f) { return Math.abs(f[0] - g[0]) + Math.abs(f[1] - g[1]) < a * 1.1; });
      if (g[0] > a && beside) m.push(P.dot(g, 1));
    });
    return m;
  }

  function edgePts(x, len) {
    var pts = [];
    for (var a = 0; a <= len; a += 3) pts.push([a, x]);
    return pts;
  }

  function kinari1(c) {
    var P = ribbon(c, 5), m = [], W = 27, T = 27, n = 4, len = T * n, i, k;
    [-2.8, 0, W, W + 2.8].forEach(function (x) { m.push(P.line(edgePts(x, len))); });
    m.push(P.line([[0, 0], [0, W]]), P.line([[len, 0], [len, W]]));
    for (i = 0; i < n; i++) {
      var tip = (i + 0.5) * T, next = (i + 1) * T;
      m.push(P.line([[i * T, 0], [tip, W], [next, 0]]));
      [-0.62, 0.62, 0].forEach(function (d) {
        m.push(P.line(petalPts([tip + d * 1.6, 1], PI / 2 - d, d ? 13 : 19.5, d ? 2.9 : 3.4)));
      });
      m.push(P.dot([tip - 8.4, 2.6], 0.95), P.dot([tip + 8.4, 2.6], 0.95));
      if (i === n - 1) break;
      for (k = 1; k <= 3; k++) {
        var o = k * 5.8;
        m.push(P.line([[tip + o * 0.72, W], [next, o * 1.3 + 0.4], [tip + T - o * 0.72, W]]));
      }
    }
    [[0, 1], [len, -1]].forEach(function (end) {  // half a gap at each end
      for (var k = 1; k <= 2; k++) {
        var o = k * 5.4;
        m.push(P.line([[end[0], o * 1.3 + 0.4], [end[0] + end[1] * (T / 2 - o * 0.72), W]]));
      }
    });
    return m;
  }

  function kinari2(c) {
    var P = spot(c, mid(c)), m = [], U = 41, w = 14.5;
    // bracket
    m.push(P.curve([[0, -50], [20, -51.5], [40, -50.5], [54, -51]]));
    m.push(P.curve([[0, -47.4], [20, -48.8], [40, -48], [52, -48.4]]));
    m.push(P.line(armPts([54, -51], 0.1, [57.5, -45.5], 4.6, 1, -1.6, 1.4, 0.3)));
    m.push(P.line(armPts([0, -14], -0.9, [21, -39], 6.6, -1, 1.5, 1.9, 0.45)));
    m.push(P.line(armPts([0, -26], -0.2, [7.4, -38.5], 5.6, -1, 1.2, 1.8, 0.45)));
    m.push(P.ring([14.6, -43.6], 1.9), P.ring([12.2, -30.8], 1.6), P.ring([29.6, -44.6], 1.7));
    // chain and cap
    m.push(P.ring([U, -44.8], 2.5), P.ring([U, -40.4], 2.3));
    m.push(P.curve([[U - w + 2, -31], [U - 5, -33], [U, -38], [U + 5, -33], [U + w - 2, -31]]));
    function bar(v) {
      var x = w + 2.4;
      m.push(P.line([[U - x, v], [U + x, v], [U + x, v + 3.6], [U - x, v + 3.6], [U - x, v]]));
      m.push(P.line([[U - x + 2, v + 1.8], [U + x - 2, v + 1.8]]));
    }
    bar(-31);
    // sides, hourglass, petals
    [-1, 1].forEach(function (d) {
      m.push(P.line([[U + d * w, -27.4], [U + d * w, 17]]));
      [[-10.5, 1.2], [-5.2, 1.9], [0.1, 1.2]].forEach(function (b) { m.push(P.dot([U + d * w, b[0]], b[1])); });
    });
    [-1, 1].forEach(function (d) {
      m.push(P.curve([[U + d * w, -27.4], [U + d * 9, -15], [U, -6], [U - d * 9, 2.5], [U - d * w, 17]]));
    });
    [-0.62, 0.62, 0].forEach(function (d) {
      m.push(P.line(petalPts([U + d * 1.5, -8.4], -PI / 2 + d, d ? 13 : 16.5, 2.9)));
    });
    [[-1.15, 9.5], [1.15, 9.5], [-0.58, 12.5], [0.58, 12.5], [0, 14.5]].forEach(function (q) {
      m.push(P.line(petalPts([U + q[0], 16.2], -PI / 2 + q[0], q[1], 2.4)));
    });
    bar(17);
    // foot
    m.push(P.line([[U - 9, 20.6], [U - 7, 24.6], [U + 7, 24.6], [U + 9, 20.6]]));
    m.push(P.line([[U - 4.5, 24.6], [U - 3, 28], [U + 3, 28], [U + 4.5, 24.6]]));
    m.push(P.line([[U, 28], [U, 32]]), P.dot([U, 33.6], 1.7));
    return m;
  }

  function kinari3(c) {
    var P = ribbon(c, 17), m = [], T = 35, n = 3, A = 13.5, len = T * n, i;
    [1, -1].forEach(function (sg) {
      var pts = [];
      for (var a = 0; a <= len; a += 1.75) pts.push([a, sg * A * Math.sin(a / T * PI)]);
      m.push(P.line(pts));
    });
    [-A - 3.2, A + 3.2, A + 6].forEach(function (x) { m.push(P.line(edgePts(x, len))); });
    for (i = 0; i < n; i++) {
      var foot = [i * T + 5.5, 0];
      [[0, 23, 3.7], [0.4, 20, 3], [-0.4, 20, 3], [0.86, 15, 2.6], [-0.86, 15, 2.6]].forEach(function (g) {
        m.push(P.line(leafPts(foot, g[0], g[1], g[2])));
      });
      m.push(P.ring([foot[0] - 1.8, 0], 1.5), P.dot([foot[0] + 25.6, 0], 1.2));
    }
    function triangle(at, sg, w, top) {  // clipped to the ribbon's ends
      var lo = Math.max(-at, -w), hi = Math.min(len - at, w), pts = [];
      for (var t = 0; t <= 10; t++) {
        var a = lo + (hi - lo) * t / 10;
        pts.push([at + a, sg * (top + (A + 0.6 - top) * Math.pow(Math.abs(a) / w, 1.4))]);
      }
      m.push(P.line(pts));
    }
    for (i = 0; i <= n; i++) [1, -1].forEach(function (sg) {
      triangle(i * T, sg, 10, 4.6);
      triangle(i * T, sg, 5.4, 8.4);
    });
    return m;
  }

  function kinari4(c) {
    var P = spot(c, mid(c), true), m = [], O = [0, 0], R0 = 17, R1 = 29;
    m.push(P.arc(O, R0, -PI / 2, PI / 2), P.arc(O, R1, -PI / 2, PI / 2));
    fan(9, function (a, i) {
      m.push(P.line(leafPts(along(O, a, R0 + 1), a, R1 - R0 - 2, 2.6)));
      if (i < 8) m.push(P.dot(along(O, a + PI / 18, R0 + 6.6), 1));
    });
    fan(12, function (a) { m.push(P.ring(along(O, a, R0 - 2.4), 1.7)); });
    fan(21, function (a) { m.push(P.ring(along(O, a, R1 + 2.4), 1.7)); });
    fan(27, function (a, i) {
      a += jit(c, 0.02);
      var r = [58, 44, 51][i % 3] + jit(c, 3);
      m.push(P.line([along(O, a, R1 + 5.2), along(O, a, r)]), P.dot(along(O, a, r + 0.8), 0.9));
    });
    return m;
  }

  /* Zentangle classics */

  function mooka(c) {
    var P = spot(c, mid(c)), m = [];
    function frond(v, a, centre, r, touch) {
      var arm = armPts([0, v], a, centre, r, 1, touch, 1.25, 0.46), back = taper(arm, 5);
      back[0] = [0, v + 5.5];  // start on the string
      m.push(P.line(arm), P.line(back), P.ring([centre[0] - 0.4, centre[1] + 0.6], r * 0.26));
    }
    frond(24, -0.6, [38, -38], 11.5, 3.4);
    frond(2, -0.75, [14, -36], 8, 3.3);
    frond(46, -0.35, [50, 8], 10, 3.5);
    return m;
  }

  function flux(c) {
    var P = spot(c, mid(c)), m = [], p0 = [0, 52], p1 = [22, 46], p2 = [36, 8], p3 = [30, -34];
    m.push(P.line(curvePts(p0, p1, p2, p3, 20)));
    function petal(p, a, L) {
      m.push(P.line(petalPts(p, a, L, L * 0.25)));
      [[0.38, 0.7], [0.55, 0.95], [0.72, 1.2]].forEach(function (d) { m.push(P.dot(along(p, a, L * d[0]), d[1])); });
    }
    // petal lengths up the stem, [right, left], kept short beside the string
    [[0, 20], [12, 24], [15.5, 25], [19, 24], [20, 21], [16.5, 17]].forEach(function (pair, i) {
      pair.forEach(function (L, left) {
        if (!L) return;
        var t = 0.2 + i * 0.148 + left * 0.03;
        var p = bezier(p0, p1, p2, p3, t), q = bezier(p0, p1, p2, p3, t + 0.02);
        petal(p, Math.atan2(q[1] - p[1], q[0] - p[0]) + (left ? -0.98 : 0.98), L);
      });
    });
    petal(p3, -1.7, 17);
    return m;
  }

  function stem(P, v, end, a) {
    var k = Math.hypot(end[0], end[1] - v) * 0.4;
    return [-1.1, 1.1].map(function (o) {
      var pts = [];
      for (var t = 0; t < 1; t += 0.07) {
        var p = bezier([0, v], [k, v], along(end, a, -k), end, t);
        pts.push([p[0] - Math.sin(a) * o * t, p[1] + o * (1 - t) + Math.cos(a) * o * t]);
      }
      return P.line(pts);
    });
  }

  function pokeroot(c) {
    var P = spot(c, mid(c)), m = [];
    function berry(v, end, a, r) {
      var centre = along(end, a, r), dip = [];
      for (var i = 0; i <= 10; i++) {
        var t = -1 + i / 5;
        dip.push(along(centre, a + PI + t * 0.95, r * (1 - 0.42 * (1 - t * t))));
      }
      m = m.concat(stem(P, v, end, a));
      m.push(P.arc(centre, r, a + PI + 0.12, a + PI * 3 - 0.12), P.line(dip));
      m.push(P.arc(centre, r * 0.66, a - 0.9, a + 0.35), P.dot(along(centre, a + 0.72, r * 0.66), 0.7));
    }
    berry(-28, [22, -43], -1, 8.6);
    berry(-14, [45, -27], -0.35, 8.8);
    berry(6, [23, -5], -0.1, 8.4);
    berry(20, [46, 12], 0.15, 9.2);
    berry(34, [21, 35], 0.7, 8.8);
    return m;
  }

  function pokeleaf(c) {
    var P = spot(c, mid(c)), m = [];
    function leaf(v, end, a, L) {
      var W = L * 0.42;
      function q(x, y) { return along(along(end, a, x), a + PI / 2, y); }
      m = m.concat(stem(P, v, end, a));
      [1, -1].forEach(function (d) {
        m.push(P.curve([q(0, d * 1.1), q(-4.2, d * W * 0.62), q(L * 0.08, d * W * 1.02),
          q(L * 0.52, d * W * 0.86), q(L * 0.86, d * W * 0.3), q(L, 0)]));
      });
      m.push(P.line([q(0, -1.1), q(L * 0.42, 0), q(0, 1.1)]));
    }
    leaf(-24, [20, -38], -1.1, 21);
    leaf(-13, [41, -25], -0.4, 21);
    leaf(5, [20, -4], -0.05, 20);
    leaf(19, [41, 14], 0.2, 21);
    leaf(33, [19, 33], 0.8, 21);
    return m;
  }

  /* Motifs from the mandalas and artwork */

  function halfMandala(c) {
    var P = spot(c, mid(c), true), m = [], O = [0, 0];
    function arc(r) { m.push(P.arc(O, r, -PI / 2, PI / 2)); }
    arc(5.5);
    arc(8.4);
    fan(7, function (a) { m.push(P.line(petalPts(along(O, a, 8.6), a, 13, 3))); });
    arc(23.6);
    fan(14, function (a) { m.push(P.ring(along(O, a, 26), 2)); });
    arc(28.6);
    fan(7, function (a) {
      m.push(P.line(leafPts(along(O, a, 28.8), a, 21, 6)), P.line(leafPts(along(O, a, 31.3), a, 12.5, 2.8)));
    });
    for (var i = 1; i < 7; i++) {
      var a = -PI / 2 + PI * i / 7;
      m.push(P.line([along(O, a, 34), along(O, a, 45)]), P.ring(along(O, a, 47.6), 2.2));
    }
    fan(7, function (a) { m.push(P.dot(along(O, a, 53.6), 1.1)); });
    return m;
  }

  // at: string position across the lane, 0 = window side, 1 = content side. look: see deal().
  // name and post (the blog post's folder) are for the hover notes.
  var TANGLES = [
    { draw: heartFlare, h: 116, at: 0.84, side: -1, look: 'ring', name: 'Heart Flare', post: 'heart-flare-tangle' },
    { draw: heartsUpDown, h: 120, at: 0.84, side: -1, look: 'ring', name: 'Hearts Up & Down', post: 'hearts-up-and-down-tangle' },
    { draw: kinari4, h: 122, at: 0.84, side: -1, look: 'ring', name: 'Kinari-4', post: 'kinari-4-tangle' },
    { draw: halfMandala, h: 112, at: 0.84, side: -1, look: 'ring' },
    { draw: kinari1, h: 108, at: 0.84, side: -1, look: 'ribbon', name: 'Kinari-1', post: 'kinari-1-border-frame-tangle' },
    { draw: kinari3, h: 108, at: 0.84, side: -1, look: 'ribbon', name: 'Kinari-3', post: 'kinari-3-border-frame-tangle' },
    { draw: beadlines, h: 124, at: 0.5, side: -1, look: 'ribbon', name: 'Beadlines' },
    { draw: worthwhile, h: 122, at: 0.84, side: -1, look: 'block', name: 'Worthwhile', post: 'worthwhile-tangle' },
    { draw: florile, h: 118, at: 0.84, side: -1, look: 'block', name: 'Florile', post: 'florile-tangle' },
    { draw: pokett, h: 78, at: 0.84, side: -1, look: 'block', name: 'Pokett', post: 'pokett-and-patakka-1-tangles' },
    { draw: tipple, h: 124, at: 0.78, side: -1, look: 'block', name: 'Tipple' },
    { draw: spySpring, h: 112, at: 0.84, side: -1, look: 'curl', name: 'Spy-Spring', post: 'spy-spring-tangle' },
    { draw: mooka, h: 108, at: 0.84, side: -1, look: 'curl', name: 'Mooka' },
    { draw: fescu, h: 112, at: 0.84, side: -1, look: 'curl', name: 'Fescu' },
    { draw: printemp, h: 104, at: 0.78, side: -1, look: 'curl', name: 'Printemp' },
    { draw: pokeleaf, h: 112, at: 0.84, side: -1, look: 'plant', name: 'Pokeleaf' },
    { draw: pokeroot, h: 112, at: 0.84, side: -1, look: 'plant', name: 'Pokeroot' },
    { draw: flux, h: 108, at: 0.84, side: -1, look: 'plant', name: 'Flux' },
    { draw: leaves, h: 118, at: 0.8, side: -1, look: 'plant' },
    { draw: zowlyn, h: 84, at: 0.84, side: -1, look: 'figure', name: 'Zowlyn', post: 'kinari-5-zowlyn-tangle' },
    { draw: kinari2, h: 104, at: 0.84, side: -1, look: 'figure', name: 'Kinari-2 Hourglass', post: 'kinari-2-hourglass-border-frame-tangle' },
    { draw: pataaka, h: 112, at: 0.84, side: -1, look: 'figure', name: 'Patakka 1', post: 'pokett-and-patakka-1-tangles' }
  ];

  function postOf(kind) {
    return kind.post && '/blog/' + kind.post + '/';
  }

  function onOwnPost(kind) {
    return postOf(kind) === location.pathname;
  }

  // Same shuffled order for the whole page, each set starts at a different point in it.
  // A tangle's own post always starts with that tangle.
  function deal() {
    var rand = randomFrom(hash(location.pathname)), out = shuffled(rand);
    // retry if two with the same look end up together (the list wraps)
    function clash(k, i) { return k.look === out[(i + 1) % out.length].look; }
    for (var tries = 0; tries < 50 && out.some(clash); tries++) out = shuffled(rand);
    var start = Math.round(set * TANGLES.length / SETS);
    out = out.slice(start).concat(out.slice(0, start));
    return TANGLES.filter(onOwnPost).concat(out.filter(function (k) { return !onOwnPost(k); }));
  }

  function shuffled(rand) {
    var left = TANGLES.slice(), out = [];
    function fresh(back) {
      return left.filter(function (k) { return out.slice(-back).every(function (o) { return o.look !== k.look; }); });
    }
    while (left.length) {
      var from = fresh(2);
      if (!from.length) from = fresh(1);
      if (!from.length) from = left;
      // use the most common looks first or they bunch up at the end
      var count = function (k) { return left.filter(function (o) { return o.look === k.look; }).length; };
      var most = Math.max.apply(null, from.map(count));
      from = from.filter(function (k) { return count(k) >= most - 1; });
      out.push(left.splice(left.indexOf(from[Math.floor(rand() * from.length)]), 1)[0]);
    }
    return out;
  }

  /* Measuring */

  function measure() {
    var box = main.getBoundingClientRect();
    var i, q, items = [];
    var els = main.querySelectorAll(BLOCKERS), range = document.createRange();
    for (i = 0; i < els.length; i++) {
      if (svg && svg.contains(els[i])) continue;
      q = els[i].getBoundingClientRect();
      // a centred heading's box is full width, so measure the text
      if (TEXT.test(els[i].tagName)) {
        range.selectNodeContents(els[i]);
        var tq = range.getBoundingClientRect();
        if (tq.width && tq.height) q = tq;
      }
      if (q.width < 3 || q.height < 3) continue;
      items.push({ el: els[i], left: q.left - box.left, right: q.right - box.left, top: q.top - box.top, bottom: q.bottom - box.top });
    }

    // Left edge of the content. Full-width strips don't count, the line goes behind them.
    var fullBleed = EDGE + LANE_MIN + CONTENT_GAP;
    var contentLeft = Infinity, contentRight = -Infinity;
    var boxes = main.querySelectorAll('.container');
    for (i = 0; i < boxes.length; i++) {
      q = boxes[i].getBoundingClientRect();
      if (!q.width || !q.height) continue;
      var cs = getComputedStyle(boxes[i]);
      contentLeft = Math.min(contentLeft, q.left - box.left + parseFloat(cs.paddingLeft));
      contentRight = Math.max(contentRight, q.right - box.left - parseFloat(cs.paddingRight));
    }
    if (!isFinite(contentLeft)) return null;
    items.forEach(function (it) { if (it.left >= fullBleed) contentLeft = Math.min(contentLeft, it.left); });
    var right = contentLeft - CONTENT_GAP, left = Math.max(EDGE, right - LANE_MAX);
    if (right - left < LANE_MIN) return null;

    // gaps in the lane
    var blocked = [];
    items.forEach(function (it) {
      if (it.right < left - 4 || it.left > right + 4) return;
      blocked.push([it.top - CLEAR, it.bottom + CLEAR]);
    });
    blocked.sort(function (a, b) { return a[0] - b[0]; });
    var free = [], y = 0;
    blocked.forEach(function (b) {
      if (b[0] > y) free.push([y, b[0]]);
      y = Math.max(y, b[1]);
    });
    if (box.height > y) free.push([y, box.height]);

    // Split into parts so long sections don't go bare. Only parts with section: true are real sections.
    var sections = [];
    for (i = 0; i < main.children.length; i++) {
      var sec = main.children[i];
      if (sec.tagName !== 'SECTION' && sec.tagName !== 'ARTICLE') continue;
      var sr = sec.getBoundingClientRect();
      if (sr.height < 200) continue;
      var top = sr.top - box.top, bottom = sr.bottom - box.top, title = headingOf(sec, box, range, 'h1, h2', 24);
      var starts = [{ top: top, pad: parseFloat(getComputedStyle(sec).paddingTop) || 0, heading: title, photos: photosOf(sec, box), section: true }];
      var subs = sec.querySelectorAll('h2, h3');
      for (var j = 0; j < subs.length; j++) {
        var hd = title && title.el === subs[j] ? null : headingOf(subs[j], box, range, null, 18);
        if (!hd) continue;
        var ht = hd.lines[0].top - 8;
        if (ht - starts[starts.length - 1].top >= 520 && bottom - ht >= 320) starts.push({ top: ht, pad: 0, heading: hd, photos: [] });
      }
      starts.forEach(function (st, k) {
        var end = k + 1 < starts.length ? starts[k + 1].top : bottom;
        st.bottom = end;
        sections.push(st);
        // no sub-headings, split evenly
        var n = Math.round((end - st.top) / 700);
        for (var f = 1; f < n; f++) {
          sections[sections.length - 1].bottom = st.top + (end - st.top) * f / n;
          sections.push({ top: st.top + (end - st.top) * f / n, bottom: end, pad: 0, heading: null, photos: [] });
        }
      });
    }
    return {
      mainTop: box.top + window.scrollY, pageHeight: document.documentElement.scrollHeight,
      width: box.width, height: box.height, left: left, right: right, free: free, sections: sections,
      items: items, contentRight: contentRight
    };
  }

  // Skips headings that are links or buttons.
  function headingOf(within, box, range, sel, minSize) {
    var hs = sel ? within.querySelectorAll(sel) : [within];
    for (var i = 0; i < hs.length; i++) {
      if (hs[i].closest('a, button') || hs[i].querySelector('a, button')) continue;
      var cs = getComputedStyle(hs[i]);
      if (parseFloat(cs.fontSize) < minSize || hs[i].closest('.visually-hidden')) continue;
      range.selectNodeContents(hs[i]);
      var rs = range.getClientRects(), lines = [];
      for (var j = 0; j < rs.length; j++) {
        var r = rs[j], line = null;
        if (r.width < 2 || r.height < 2) continue;
        for (var k = 0; k < lines.length; k++) if (Math.abs(lines[k].bottom - (r.bottom - box.top)) < r.height * 0.4) line = lines[k];
        if (!line) lines.push(line = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
        line.left = Math.min(line.left, r.left - box.left); line.right = Math.max(line.right, r.right - box.left);
        line.top = Math.min(line.top, r.top - box.top); line.bottom = Math.max(line.bottom, r.bottom - box.top);
      }
      if (!lines.length) continue;
      lines.sort(function (a, b) { return a.top - b.top; });
      return { el: hs[i], lines: lines, centred: cs.textAlign === 'center' };
    }
    return null;
  }

  // Standalone photos, biggest first. Skips sliders and link cards.
  function photosOf(sec, box) {
    var imgs = sec.querySelectorAll('img'), found = [];
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i], link = img.closest('a');
      if (img.closest('.slider, .slider-section, .np-videos')) continue;
      if (link && !/\.(jpe?g|png|webp|gif)([?#]|$)/i.test(link.getAttribute('href') || '')) continue;
      var el = img;
      for (var up = img.parentElement; up && up !== sec && !tilt(el); up = up.parentElement) {
        // include its frame, but not a wrapper with other content
        if (up.querySelectorAll('img').length !== 1 || (up.tagName !== 'FIGURE' && up.textContent.trim())) break;
        if (up.offsetWidth * up.offsetHeight > el.offsetWidth * el.offsetHeight * 1.6) break;
        if (up.offsetWidth > img.offsetWidth + 60) break;  // full-width paragraph
        el = up;
      }
      var w = el.offsetWidth, h = el.offsetHeight;
      if (w < 200 || h < 150) continue;
      var angle = 0;
      for (var n = el; n && n !== sec; n = n.parentElement) angle += tilt(n);
      var q = el.getBoundingClientRect();
      found.push({ el: el, w: w, h: h, angle: angle, top: q.top - box.top, left: q.left - box.left, cx: (q.left + q.right) / 2 - box.left, cy: (q.top + q.bottom) / 2 - box.top });
    }
    // skip photos lined up with others (galleries, grids)
    return found.filter(function (a) {
      return !found.some(function (b) {
        return b !== a && (Math.abs(a.top - b.top) < 4 || Math.abs(a.left - b.left) < 4);
      });
    }).sort(function (a, b) { return b.w * b.h - a.w * a.h; });
  }

  function tilt(el) {
    var mt = /matrix\(([^,]+),\s*([^,]+)/.exec(getComputedStyle(el).transform);
    return mt ? Math.atan2(parseFloat(mt[2]), parseFloat(mt[1])) : 0;
  }

  /* Drawing */

  // Height of the first thing that moved since the last build, Infinity if nothing did.
  // Everything above it stays as it was drawn.
  function changedFrom(m) {
    var was = drawn && drawn.m, y = Infinity;
    if (!was || ['width', 'left', 'right', 'contentRight'].some(function (k) { return Math.abs(m[k] - was[k]) > 0.5; })) return 0;
    for (var i = 0; i < Math.max(m.items.length, was.items.length); i++) {
      var a = was.items[i], b = m.items[i];
      if (a && b && a.el === b.el && ['left', 'right', 'top', 'bottom'].every(function (k) { return Math.abs(a[k] - b[k]) < 0.6; })) continue;
      y = Math.min(y, a ? a.top : y, b ? b.top : y);
    }
    return y;
  }

  // One per section: the next tangle that fits and doesn't match the one above.
  function placeTangles(m, s, startY, endLimit, kept) {
    var anchors = kept.slice(), last = kept[kept.length - 1], laneW = m.right - m.left;
    var lastBottom = last ? last.y + last.h : startY + 30;
    var deck = deal().filter(function (kind) { return !kept.some(function (a) { return a.kind === kind; }); });
    m.sections.forEach(function (sec) {
      if (kept.some(function (a) { return a.y >= sec.top && a.y < sec.bottom; })) return;
      var above = anchors[anchors.length - 1];
      var want = Math.max(sec.top + clamp(sec.pad * 0.5, 22, 60), lastBottom + 150);
      if (!deck.length) deck = deal();
      for (var d = 0; d < deck.length; d++) {
        if (d && !anchors.length && onOwnPost(deck[0])) return;
        var kind = deck[d], h = kind.h * s;
        if (above && kind.look === above.kind.look) continue;
        for (var i = 0; i < m.free.length; i++) {
          var f = m.free[i], y = Math.max(f[0] + 10, want);
          if (y + h > Math.min(f[1] - 10, sec.bottom - 20, endLimit)) continue;
          anchors.push({
            kind: kind, y: y, h: h, mid: y + h / 2, reach: h * 0.85 + 60,
            x: m.left + laneW * 0.5 + Math.min(laneW * (kind.at - 0.5), 34 * s)
          });
          lastBottom = y + h;
          deck.splice(d, 1);
          return;
        }
      }
    });
    return anchors;
  }

  // y: pen height that starts the inking. Marks can also set pencil: true and after (a pause).
  // from: pen height where the drawing starts
  function inked(from, marks, parent) {
    var group = node('g', { 'class': 'np-string-tangle' }, parent);
    var items = [], clock = 0, end = 0;
    marks.forEach(function (mk) {
      if (mk.dot || mk.fill) {
        var look = mk.pencil ? 'np-string-pencil-dot' : 'np-string-ink-dot';
        var dot = mk.fill ? node('path', { 'class': look, d: mk.fill }, group) :
          node('circle', { 'class': look, cx: n1(mk.dot[0]), cy: n1(mk.dot[1]), r: n1(mk.dot[2]) }, group);
        items.push({ el: dot, dot: true, p: 0, delay: clock, dur: 0.3 });
        end = Math.max(end, clock + 0.3);
        clock += 0.05 + (mk.after || 0);
      } else {
        var p = node('path', { 'class': mk.pencil ? 'np-string-pencil np-string-sketch' : 'np-string-ink', d: mk.d }, group);
        var plen = lengthOf(mk.d), dur = clamp(plen / INK_SPEED, 0.12, 0.75);
        p.style.strokeDasharray = n1(plen + 1) + ' ' + n1(plen + 2);
        p.style.strokeDashoffset = n1(plen + 1);
        items.push({ el: p, len: plen, p: 0, dur: dur, delay: clock });
        end = Math.max(end, clock + dur);
        clock += dur * 0.62 + (mk.after || 0);
      }
    });
    var quicker = Math.min(1, INK_LONGEST / end);
    items.forEach(function (it) { it.delay *= quicker; it.dur *= quicker; });
    return { from: from, el: group, items: items, end: end * quicker, clock: 0 };
  }

  // Start late enough that the line has already reached every stroke that touches it.
  function startAtJoins(t, marks, at) {
    var first = null;
    marks.forEach(function (mk, k) {
      var it = t.items[k];
      (mk.dot ? [mk.dot] : pointsOf(mk.d || mk.fill)).forEach(function (p) {
        if (Math.abs(p[0] - at(p[1]).x) > 4) return;
        first = first || it;
        t.from = Math.max(t.from, p[1] - (it === first ? 0 : INK_TRAVEL * it.delay / t.end));
      });
    });
    return t;
  }

  function pageEffects(m, at, onString, marginBusy) {
    var page = node('g', {}, svg), out = [];
    function clear(x0, y0, x1, y1, own) {
      return m.items.every(function (it) {
        return (own && own.contains(it.el)) || it.right < x0 || it.left > x1 || it.bottom < y0 || it.top > y1;
      });
    }
    m.sections.forEach(function (sec, k) {
      var r = randomFrom(seed + 7001 * (k + 1)), hd = sec.heading, y, sx, ex;

      // photo border
      if (EFFECTS.frames) sec.photos.some(function (ph) {
        var o = 10, hw = ph.w / 2 + o, hh = ph.h / 2 + o, ca = Math.cos(ph.angle), sa = Math.sin(ph.angle);
        var cs = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(function (p) {
          return [ph.cx + p[0] * ca - p[1] * sa, ph.cy + p[0] * sa + p[1] * ca];
        });
        var xs = cs.map(function (c) { return c[0]; }), ys = cs.map(function (c) { return c[1]; });
        if (!clear(Math.min.apply(null, xs) - 6, Math.min.apply(null, ys) - 6, Math.max.apply(null, xs) + 6, Math.max.apply(null, ys) + 6, ph.el)) return false;
        var fm = cs.map(function (c, i) { return { dot: [c[0], c[1], 1.7], pencil: true, after: i < 3 ? 0.12 : 0.3 }; });
        for (var i = 0; i < 4; i++) fm.push({ d: sketchLine(cs[i], cs[(i + 1) % 4], r), pencil: true });
        out.push(inked(ph.top + 60, fm, page));
        return true;
      });

      // heading flourish
      if (EFFECTS.flourishes && hd && sec.section) {
        var ln = hd.lines[hd.lines.length - 1], fw = clamp((ln.right - ln.left) * 0.42, 64, 170);
        var fx = hd.centred ? (ln.left + ln.right) / 2 : ln.left + 2;
        y = ln.bottom + 9;
        if (clear(hd.centred ? fx - fw / 2 - 10 : fx - 4, ln.bottom + 1, fx + (hd.centred ? fw / 2 : fw) + 12, y + 10, hd.el)) {
          var fl = [], arm;
          if (hd.centred) {
            fl.push({ d: penCircle(fx, y, 2.4, r) });
            [1, -1].forEach(function (dir) {
              arm = flourishArm(fx + dir * 6, y, fw / 2 - 10, dir, r);
              fl.push({ d: arm.d }, { dot: [arm.centre[0], arm.centre[1], 0.9] });
            });
          } else {
            arm = flourishArm(fx, y, fw, 1, r);
            fl.push({ d: arm.d }, { dot: [arm.centre[0], arm.centre[1], 0.9] }, { dot: [fx + fw + 12, y - 1, 1.3] });
          }
          out.push(inked(ln.bottom, fl, page));
        }
      }

      // section break line
      if (EFFECTS.breaks && k && sec.section && onString(sec.top)) {
        y = sec.top; sx = at(y).x; ex = m.contentRight;
        if (ex - sx > 200 && clear(sx + 6, y - 9, ex + 10, y + 9)) {
          out.push(inked(y, [{ d: sketchLine([sx, y], [ex, y + (r() - 0.5) * 3], r, true), pencil: true }, { dot: [ex + 8, y, 1.5], pencil: true }], page));
        }
      }

      // tendril to the heading
      if (EFFECTS.tendrils && hd) {
        var l0 = hd.lines[0];
        y = (l0.top + l0.bottom) / 2;
        if (onString(y - 16) && !marginBusy(y - 24, y + 14)) {
          var from = at(y - 16), tx = l0.left - 18, L = tx - from.x;
          if (L > 50 && L < 170 && clear(from.x + 4, y - 14, tx + 4, y + 12, hd.el)) {
            var p0 = [from.x, from.y], p1 = [from.x + L * 0.14, y + 5], p2 = [from.x + L * 0.6, y + 6], p3 = [tx - 6, y - 1];
            var tp = curvePts(p0, p1, p2, p3, 24);
            var cc = curlOn(tp, 4.6, -1);
            var lb0 = bezier(p0, p1, p2, p3, 0.5), la0 = -1.05 + (r() - 0.5) * 0.2;
            var ldx = Math.cos(la0), ldy = Math.sin(la0), LL = 13;
            out.push(inked(y - 16, [
              { d: polyline(tp) },
              { d: leafShape(lb0[0], lb0[1], ldx, ldy, LL, LL * 0.32, 0, 0, 1, 1) },
              { d: leafShape(lb0[0], lb0[1], ldx, ldy, LL, LL * 0.32, 0, 0.2, 0.8, 0.45) },
              { dot: [cc[0], cc[1], 1.1] }
            ], page));
          }
        }
      }
    });
    return out;
  }

  // Hover notes. Hidden from screen readers and the tab order, the posts are linked from the blog.
  function addNotes(m, anchors, tangles) {
    function add(parent, tag, cls) {
      var el = parent.appendChild(document.createElement(tag));
      if (cls) el.className = cls;
      return el;
    }
    function place(el, box) { for (var k in box) el.style[k] = n1(box[k]) + 'px'; }
    if (notes) notes.remove();
    notes = add(main, 'div', 'np-string-notes');
    notes.setAttribute('aria-hidden', 'true');
    var width = Math.min(m.right + CONTENT_GAP - 14, NOTE_WIDTH);
    var boxes = anchors.map(function (a, k) { return tangles[k].el.getBBox(); });
    anchors.forEach(function (a, k) {
      if (!a.kind.name) return;
      var url = postOf(a.kind), linked = url && !onOwnPost(a.kind);
      var b = boxes[k];
      var area = tangles[k].area = add(notes, linked ? 'a' : 'span', 'np-string-area');
      if (linked) { area.href = url; area.tabIndex = -1; }
      place(area, { left: b.x, top: b.y, width: b.width, height: b.height + 5 });
      var note = add(area, 'span', 'np-string-note');
      var left = clamp(b.x + b.width / 2 - width / 2, 6, m.right + CONTENT_GAP - 8 - width);
      place(note, { left: left - b.x, width: width });
      add(note, 'b').textContent = a.kind.name;
      if (linked) add(note, 'u').textContent = 'See the steps';
    });
  }

  function build() {
    var m = measure();
    if (!m) { teardown(); return; }
    var changed = changedFrom(m);
    if (geo && changed === Infinity && Math.abs(m.height - drawn.m.height) < 1) return;
    var rand = randomFrom(seed);
    var laneW = m.right - m.left;
    var s = clamp(laneW / 84, 0.95, 1.3);

    // first and last gaps that are big enough, with room for the flower if possible
    var r0 = 3.4 * s, petal = 17 * s, bloomR = r0 + petal + 3;
    var startY = null, endY = null, bloom = false;
    m.free.forEach(function (f) {
      if (startY === null && f[1] - f[0] >= 160) startY = f[0] + (f[0] < 1 ? 48 : 22);
      if (f[1] - f[0] >= 90) {
        bloom = f[1] - f[0] >= 90 + bloomR;
        endY = f[1] - (bloom ? 26 + bloomR : 30);
      }
    });
    if (startY === null || endY - startY < 400) { teardown(); return; }
    var endClear = bloom ? bloomR : 0;

    var endLimit = endY - 40 - endClear;
    var anchors = placeTangles(m, s, startY, endLimit, !drawn ? [] : drawn.anchors.filter(function (a) {
      return a.y + a.h <= Math.min(changed - CLEAR - 10, endLimit);
    }));

    var f1 = 250 + rand() * 90, f2 = 105 + rand() * 40, p1 = rand() * 6.3, p2 = rand() * 6.3;
    var sway = Math.min(laneW * 0.24, 22);
    function xAt(y) {
      var x = m.left + laneW * 0.5 + sway * (0.62 * Math.sin(y / f1 + p1) + 0.38 * Math.sin(y / f2 + p2));
      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i], w = Math.exp(-Math.pow((y - a.mid) / a.reach, 2));
        x += (a.x - x) * w;
      }
      return x;
    }

    // loops above section breaks
    var la = 1.65 * s, lb = 11 * s, loopH = PI * 2 * la;
    var loops = !drawn ? [] : drawn.loops.filter(function (lp) { return lp.y + loopH + lb + 14 <= Math.min(changed, endY - 140 - endClear); });
    function clearOf(y0, y1) {
      if (y0 < startY + 120 || y1 > endY - 140 - endClear) return false;
      if (!m.free.some(function (f) { return f[0] + 14 <= y0 && y1 <= f[1] - 14; })) return false;
      if (loops.length && y0 < loops[loops.length - 1].y + 260) return false;
      return anchors.every(function (a) { return y1 < a.y - 50 || y0 > a.y + a.h + 50; });
    }
    m.sections.forEach(function (sec, k) {
      if (!k || drawn && sec.top <= changed) return;
      for (var y0 = sec.top - 70; y0 > sec.top - 320; y0 -= 12) {
        if (!clearOf(y0 - lb - 12, y0 + loopH + lb)) continue;
        var x0 = xAt(y0), roomR = m.right + 8 - x0, roomL = x0 - (m.left - 4);
        if (Math.max(roomL, roomR) < 2 * lb + 10 * s) continue;
        loops.push({ y: y0, x: x0, dir: roomR >= roomL ? 1 : -1 });
        return;
      }
    });

    var pts = [], li = 0;
    for (var y = startY; y < endY - 40; y += 64 + rand() * 46) {
      var lp = loops[li];
      if (lp && y > lp.y - 26) {
        // stretched cycloid
        for (var k = 0; k <= 20; k++) {
          var th = k / 20 * PI * 2, yl = lp.y + la * th;
          pts.push([xAt(yl) + lp.dir * lb * (1 - Math.cos(th)), yl + lb * Math.sin(th), true]);
        }
        y = lp.y + loopH + 30;
        li++;
      }
      pts.push([xAt(y), y]);
    }
    pts.push([xAt(endY), endY]);
    var grain = [], gx = 0, gy = 0, wobble = randomFrom(seed + 15485863);
    pts.forEach(function (p, i) {
      if (!p[2]) { gx = (wobble() - 0.5) * 1.4; gy = i && i < pts.length - 1 ? (wobble() - 0.5) * 3 : 0; }
      grain.push([p[0] + gx, p[1] + gy]);  // one offset for a whole loop
    });

    if (!svg) {
      svg = node('svg', { 'class': 'np-string', 'aria-hidden': 'true', focusable: 'false' });
      main.appendChild(svg);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    var before = geo ? geo.tangles : [];
    var W = Math.ceil(m.width);
    svg.setAttribute('width', W);
    svg.setAttribute('height', Math.ceil(m.height));
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + Math.ceil(m.height));

    var defs = node('defs', {}, svg);
    var clip = node('clipPath', { id: 'np-string-clip' }, defs);
    m.free.forEach(function (f) { node('rect', { x: 0, y: n1(f[0]), width: W, height: n1(f[1] - f[0]) }, clip); });
    var layer = node('g', {}, svg);

    // Short pieces, so only the one under the pen repaints. One long path made scrolling stutter.
    var line = [], total = 0;
    for (var i0 = 0, i1; i0 < pts.length - 1; i0 = i1) {
      i1 = i0 + 1;
      while (i1 < pts.length - 1 && (pts[i1][2] || pts[i1][1] - pts[i0][1] < 240)) i1++;
      var yTop = pts[i0][1] - 2, yEnd = pts[i1][1] + 2;
      var whole = m.free.some(function (f) { return f[0] <= yTop && yEnd <= f[1]; });
      var some = whole || m.free.some(function (f) { return f[0] < yEnd && yTop < f[1]; });
      var strokes = [[pts, 'np-string-pencil np-string-line'], [grain, 'np-string-pencil np-string-grain np-string-line']].map(function (g) {
        var el = node('path', { 'class': g[1], d: smooth(g[0], i0, i1) }, some ? layer : null);
        if (!whole) el.setAttribute('clip-path', 'url(#np-string-clip)');
        return { el: el };
      });
      line.push({ strokes: strokes, shown: -1 });
    }
    // read them all before changing any, so the page is only laid out once
    line.forEach(function (pc) { pc.strokes.forEach(function (st) { st.len = st.el.getTotalLength(); }); });
    line.forEach(function (pc) {
      pc.from = total;
      pc.len = pc.strokes[0].len;
      total += pc.len;
      pc.strokes.forEach(function (st) { st.el.style.strokeDasharray = n1(st.len + 1) + ' ' + n1(st.len + 2); });
    });
    var startDot = node('circle', { 'class': 'np-string-dot', cx: n1(pts[0][0]), cy: n1(pts[0][1]), r: 1.9 }, layer);
    var last = pts[pts.length - 1];
    var endDot = node('circle', { 'class': 'np-string-dot', cx: n1(last[0]), cy: n1(last[1]), r: 1.9 }, layer);

    // line length and position by height
    var L = [], X = [], Y = [], M = [], top = -Infinity;
    var steps = walk(pts, 3), fit = total / steps[steps.length - 1].len;
    steps.forEach(function (pt) {
      top = Math.max(top, pt.y);
      L.push(pt.len * fit); X.push(pt.x); Y.push(pt.y); M.push(top);
    });
    // the line doubles back in a loop, so spread it evenly over the loop's height
    loops.forEach(function (lp) {
      var a = 0, b;
      while (a < M.length - 1 && M[a] < lp.y) a++;
      for (b = a; b < M.length - 1 && M[b] < lp.y + loopH; b++);
      var from = a ? Math.max(M[a - 1], lp.y) : lp.y;
      for (var k = a; k <= b; k++) M[k] = from + (lp.y + loopH - from) * (k - a) / Math.max(1, b - a);
    });
    function index(y) {  // last sample at or above y
      var lo = 0, hi = M.length - 1;
      if (y < M[0]) return -1;
      while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (M[mid] <= y) lo = mid; else hi = mid - 1; }
      return lo;
    }
    function at(y) {
      var i = clamp(index(y), 0, X.length - 2);
      var dx = X[i + 1] - X[i], dy = Y[i + 1] - Y[i], d = Math.hypot(dx, dy) || 1;
      return { x: X[i], y: Y[i], tx: dx / d, ty: dy / d };
    }

    var tangles = anchors.map(function (a, k) {
      var c = {
        y: a.y, h: a.h, side: a.kind.side, s: s, at: at, rand: randomFrom(seed + 7919 * (k + 1)),
        left: m.left - 6, right: m.right + 4,
        room: a.kind.side < 0 ? a.x - (m.left - 6) : (m.right + 4) - a.x
      };
      var marks = a.kind.draw(c);
      return startAtJoins(inked(a.y, marks, layer), marks, at);
    });
    addNotes(m, anchors, tangles);
    // bubbles off each loop
    loops.forEach(function (lp, k) {
      var r2 = randomFrom(seed + 31337 * (k + 1)), marks = [];
      var x = lp.x + lp.dir * lb * 1.55, y = lp.y - lb * 0.55;
      [3.1, 2.2, 1.4].forEach(function (r, i) {
        x += lp.dir * (r + 2.2) * s * (0.55 + r2() * 0.3);
        y -= (r + 2.6) * s * (0.95 + r2() * 0.3);
        marks.push(i < 2 ? { d: penCircle(x, y, r * s, r2) } : { dot: [x, y, r * s * 0.7] });
      });
      tangles.push(inked(lp.y + loopH, marks, layer));
    });
    if (bloom) {
      var room = Math.min(last[0] - (m.left - 6), m.right + 10 - last[0]) - r0 - 4;
      if (room >= 9) {
        var inFrom = at(endY - 16);
        tangles.push(inked(endY, flower({
          x: last[0], y: last[1], r0: r0, L: Math.min(petal, room), s: s,
          gap: Math.atan2(inFrom.y - last[1], inFrom.x - last[0]), rand: randomFrom(seed + 104729)
        }), layer));
      }
    }

    function onString(y) {
      return y > startY + 20 && y < endY - 20 && m.free.some(function (f) { return f[0] + 8 <= y && y <= f[1] - 8; });
    }
    // tangle, loop or flower between y0 and y1
    function marginBusy(y0, y1) {
      return anchors.some(function (a) { return y1 > a.y - 14 && y0 < a.y + a.h + 14; }) ||
        loops.some(function (lp) { return y1 > lp.y - lb * 2.2 - 14 && y0 < lp.y + loopH + lb + 14; }) ||
        (bloom && y1 > endY - bloomR - 14);
    }
    tangles = tangles.concat(pageEffects(m, at, onString, marginBusy));
    anchors.forEach(function (a, k) { tangles[k].kind = a.kind; });
    drawn = { m: m, anchors: anchors, loops: loops };

    geo = {
      mainTop: m.mainTop, pageHeight: m.pageHeight,
      line: line, total: total, startDot: startDot, endDot: endDot,
      startY: startY, endY: endY, tangles: tangles, L: L, index: index,
      // past the end of the line if a drawing needs it to finish
      penEnd: 1 + tangles.reduce(function (y, t) { return Math.max(y, t.from + INK_TRAVEL); }, endY)
    };
    resume(before);
  }

  function teardown() {
    if (svg) svg.remove();
    if (notes) notes.remove();
    svg = null;
    notes = null;
    geo = null;
    drawn = null;
  }

  /* Scrolling */

  // Only touches strokes that changed, to keep scrolling smooth.
  function inkTo(t, clock) {
    t.clock = clock;
    if (t.area) t.area.classList.toggle('is-on', clock > t.end / 2);
    t.items.forEach(function (it) {
      var p = clamp((clock - it.delay) / it.dur, 0, 1);
      if (p === it.p) return;
      it.p = p;
      if (it.dot) it.el.style.opacity = p;
      else it.el.style.strokeDashoffset = n1((it.len + 1) * (1 - p * p * (3 - 2 * p)));
    });
  }

  // How much of a drawing the pen allows, so it can stop half-drawn.
  function goalOf(t) {
    return t.end * clamp((drawnY - t.from) / INK_TRAVEL, 0, 1);
  }

  // Draws towards the goal over time, but never shows more than it. Returns true if there's more to draw.
  function inkOn(dt) {
    var more = false;
    geo.tangles.forEach(function (t) {
      var goal = goalOf(t);
      if (t.clock === goal) return;
      inkTo(t, Math.min(goal, t.clock + dt));
      if (t.clock < goal) more = true;
    });
    return more;
  }

  function drawLine() {
    var i = geo.index(drawnY);
    var len = i < 0 ? 0 : (drawnY >= geo.endY ? geo.total : geo.L[i]);
    geo.line.forEach(function (pc) {
      var part = clamp((len - pc.from) / pc.len, 0, 1);
      if (part === pc.shown) return;
      pc.shown = part;
      pc.strokes.forEach(function (st) { st.el.style.strokeDashoffset = n1((st.len + 1) * (1 - part)); });
    });
    geo.startDot.classList.toggle('is-on', drawnY >= geo.startY);
    geo.endDot.classList.toggle('is-on', drawnY >= geo.endY);
  }

  // Straight to the pen, no animation.
  function snap() {
    if (!geo) return;
    drawLine();
    geo.tangles.forEach(function (t) { inkTo(t, goalOf(t)); });
  }

  // After a rebuild, carry on from where each drawing was. New ones in view get inked, not popped in.
  function resume(before) {
    snap();
    geo.tangles.forEach(function (t) {
      var old = before.filter(function (b) {
        return t.kind ? b.kind === t.kind : !b.kind && Math.abs(b.from - t.from) < 4 && b.items.length === t.items.length;
      })[0];
      if (old) inkTo(t, Math.min(goalOf(t), t.end * old.clock / old.end));
      else if (before.length && drawnY - t.from < window.innerHeight) inkTo(t, 0);
    });
  }

  function penTarget() {
    var vh = window.innerHeight, y = window.scrollY;
    var pen = y + vh * PEN - geo.mainTop;
    // catch up over the last half screen, so the line is finished at the bottom of the page
    var k = clamp((y - (geo.pageHeight - vh * 1.5)) / (vh * 0.5 - 6), 0, 1);
    k = k * k * (3 - 2 * k);
    return clamp(pen + Math.max(0, geo.penEnd - pen) * k, geo.startY - 1, geo.penEnd);
  }

  function step(now) {
    frame = 0;
    var dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
    lastTime = now;
    if (!geo) return;
    var gap = target - drawnY, size = Math.abs(gap), moving = size > 0.3;
    if (moving) {
      var move = Math.min(size, Math.max(size * (1 - Math.exp(-dt * 5)), 90 * dt), PEN_SPEED * dt);
      drawnY += gap > 0 ? move : -move;
      drawLine();
    }
    if (inkOn(dt) || moving) frame = requestAnimationFrame(step);
  }

  function follow() {
    if (!geo || !started || still.matches) return;
    target = penTarget();
    // after a long jump, only animate the last stretch
    var far = window.innerHeight * 1.3;
    if (Math.abs(target - drawnY) > far) {
      drawnY = target + (target > drawnY ? -1 : 1) * window.innerHeight * 0.6;
      snap();
    }
    var inking = geo.tangles.some(function (t) { return t.clock !== goalOf(t); });
    if (!frame && (inking || Math.abs(target - drawnY) > 0.3)) {
      lastTime = performance.now();
      frame = requestAnimationFrame(step);
    }
  }

  function showAll() {
    drawnY = target = Infinity;
    snap();
  }

  /* Start */

  var pending = 0;
  function rebuild() {
    clearTimeout(pending);
    pending = setTimeout(function () {
      build();
      if (still.matches) showAll();
      else follow();
    }, 180);
  }

  build();
  if (still.matches) {
    showAll();
  } else {
    if (geo) drawnY = geo.startY - 1;
    setTimeout(function () { started = true; follow(); }, 450);
    window.addEventListener('scroll', follow, { passive: true });
  }
  new ResizeObserver(rebuild).observe(main);
  // the header and footer loading can move main without resizing it
  new ResizeObserver(function () {
    if (!geo) return;
    geo.mainTop = main.getBoundingClientRect().top + window.scrollY;
    geo.pageHeight = document.documentElement.scrollHeight;
    follow();
  }).observe(document.body);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(rebuild);
  if (still.addEventListener) still.addEventListener('change', rebuild);
})();
