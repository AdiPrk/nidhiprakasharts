/* The String
 *
 * A soft pencil line draws itself down the empty page margin as you scroll, and small ink
 * tangles grow off it beside each section, like the pencil "string" and inked tangles of
 * a Zentangle tile. It starts and ends with a pencil dot, the way a tile does.
 *
 * - It's on every page; `string: false` in a page's front matter leaves it out (see
 *   build.py). Pages too short for it (thank-you, 404) get none.
 * - The line and its tangles live in the margin beside the content. Where a photo strip
 *   reaches into the margin, the line slips under it. Where the margin is too narrow
 *   (phones, small laptops) nothing is drawn at all.
 * - It follows the scroll both ways: scroll back up and the pen rubs the line out again,
 *   and the tangles un-ink in reverse.
 * - A few moments along the way: between sections the line makes a little cursive loop,
 *   and at the very end it finishes in a small inked flower. Some moments reach out onto
 *   the page itself (see EFFECTS), always into space that's clear of text and pictures.
 * - Everything is worked out from the page as it is, so it needs no upkeep when sections
 *   change or a post is added. Long sections are split up so no stretch is left bare.
 * - Shapes come from a seed made from the page address: the same page always gets the
 *   same drawing.
 * - With reduced motion asked for, the finished drawing is shown at once.
 * - Colours and line weights live in site.css ("The String").
 */
(function () {
  'use strict';

  var main = document.querySelector('main[data-np-string]');
  if (!main || !('ResizeObserver' in window) || !document.createElementNS) return;

  var NS = 'http://www.w3.org/2000/svg';
  var LANE_MIN = 72;      // narrowest margin lane worth drawing in (px)
  var LANE_MAX = 150;     // widest lane used, however big the screen
  var EDGE = 14;          // space kept from the window edge
  var CONTENT_GAP = 26;   // space kept from the content
  var CLEAR = 14;         // space kept around anything that reaches into the margin
  var PEN = 0.72;         // the pen follows a point this far down the screen
  var PEN_SPEED = 1400;   // fastest the pen travels (px per second)
  var INK_SPEED = 230;    // how fast tangle strokes are inked (px per second)
  var BLOCKERS = 'img,video,iframe,canvas,figure,picture,button,input,select,textarea,' +
    'h1,h2,h3,h4,h5,h6,p,li,dt,dd,blockquote,table,.slider';
  var TEXT = /^(H[1-6]|P|LI|DT|DD|BLOCKQUOTE)$/;

  // Moments where the drawing reaches out onto the page as the pen passes. Each is only
  // drawn where it has clear space, so not every section gets each. Set any of these to
  // false to leave it out.
  var EFFECTS = {
    frames: true,      // corner dots and a pencil border sketched round a section's main photo
    flourishes: true,  // a small inked flourish under a section's heading
    breaks: true,      // a fine pencil line branching off across a section break
    tendrils: true     // a short tendril from the line to a section's heading, if it's close
  };

  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  var seed = hash(location.pathname);
  var svg = null;
  var geo = null;          // the current drawing: string, tangles, lookup tables
  var layout = '';         // the page layout it was drawn for
  var drawnY = -Infinity;  // how far down the page the pen has drawn (main's coordinates)
  var target = -Infinity;
  var frame = 0;
  var lastTime = 0;
  var started = false;

  /* ---------- small helpers ---------- */

  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  // Small, fast seeded random numbers (mulberry32).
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

  // A smooth curve through points (Catmull-Rom turned into cubic Béziers).
  function smooth(pts) {
    var d = 'M' + n1(pts[0][0]) + ' ' + n1(pts[0][1]);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += 'C' + n1(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + n1(p1[1] + (p2[1] - p0[1]) / 6) + ' ' +
        n1(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + n1(p2[1] - (p3[1] - p1[1]) / 6) + ' ' +
        n1(p2[0]) + ' ' + n1(p2[1]);
    }
    return d;
  }

  // Points every `gap` px along smooth(pts), as {len, x, y}. Worked out from the curve here
  // because asking the browser (getPointAtLength) walks the path from its start every time,
  // which froze long pages for seconds.
  function walk(pts, gap) {
    var out = [{ len: 0, x: pts[0][0], y: pts[0][1] }], len = 0, next = gap, px = pts[0][0], py = pts[0][1];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      var c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      var c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      var n = Math.max(4, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2));
      for (var k = 1; k <= n; k++) {
        var q = bezier(p1, c1, c2, p2, k / n), d = Math.hypot(q[0] - px, q[1] - py);
        while (d && len + d >= next) {
          var f = (next - len) / d;
          out.push({ len: next, x: px + (q[0] - px) * f, y: py + (q[1] - py) * f });
          next += gap;
        }
        len += d; px = q[0]; py = q[1];
      }
    }
    if (len > out[out.length - 1].len) out.push({ len: len, x: px, y: py });
    return out;
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* ---------- hand-drawn marks ---------- */

  // A circle drawn the way a pen draws one: starts anywhere, wobbles a touch, and
  // overshoots its starting point slightly.
  function penCircle(cx, cy, r, rand) {
    var a0 = rand() * Math.PI * 2;
    var turn = Math.PI * 2 + 0.18 + rand() * 0.22;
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

  // A spiral from the centre outwards that closes in an outer ring (Printemp).
  function penSpiral(cx, cy, R, dir, rand) {
    var a0 = rand() * Math.PI * 2;
    var turns = 1.7 + R / 7;
    var T = turns * Math.PI * 2;
    var pts = [];
    for (var th = 0; th <= T + Math.PI * 2 + 0.2; th += 0.16) {
      var r = th < T ? R * Math.pow(th / T, 0.9) : R * (1 + 0.025 * Math.sin(th * 3));
      var a = a0 + dir * th;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return polyline(pts);
  }

  // A loose pencil line from a to b, the way a hand rules one: a slight bow, a little
  // waver, and usually running a touch past each end (not past a if fromA is set).
  function sketchLine(a, b, rand, fromA) {
    var dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    var o0 = fromA ? 0 : 1.5 + rand() * 2.5, o1 = 1.5 + rand() * 2.5, bow = (rand() - 0.5) * Math.min(3, L / 60);
    var n = Math.max(2, Math.round(L / 36)), pts = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n, u = -o0 + (L + o0 + o1) * t;
      var v = bow * Math.sin(Math.PI * t) + (i && i < n ? (rand() - 0.5) * 0.7 : 0);
      pts.push([a[0] + ux * u + nx * v, a[1] + uy * u + ny * v]);
    }
    return smooth(pts);
  }

  // Carry a stroke on into a curl at its end. turn = -1 curls to the left of the way it's
  // going, +1 to the right.
  function curlOn(pts, r, turn) {
    var p = pts[pts.length - 1], q = pts[pts.length - 2];
    var dx = p[0] - q[0], dy = p[1] - q[1], d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    var cx = p[0] + (turn > 0 ? -dy : dy) * r, cy = p[1] + (turn > 0 ? dx : -dx) * r;
    var a0 = Math.atan2(p[1] - cy, p[0] - cx);
    for (var t = 0.1; t <= 1.001; t += 0.1) {
      var a = a0 + turn * t * Math.PI * 1.45, rr = r * (1 - 0.4 * t);
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    return [cx, cy];
  }

  // One arm of a flourish: a gentle S from (x, y) for length L in direction dir (+1 right,
  // -1 left), ending in a curl that turns upwards.
  function flourishArm(x, y, L, dir, rand) {
    var p0 = [x, y], p1 = [x + dir * L * 0.3, y + 3.5 + rand()], p2 = [x + dir * L * 0.68, y - 3.2 - rand()], p3 = [x + dir * L, y - 0.6];
    var pts = [];
    for (var t = 0; t <= 1.0001; t += 1 / 18) pts.push(bezier(p0, p1, p2, p3, t));
    var c = curlOn(pts, 3.6, -dir);
    return { d: polyline(pts), centre: c };
  }

  /* ---------- tangles ----------
   * Each one gets the drawing context c:
   *   c.y, c.h    top of the tangle and the height it may use
   *   c.side      -1 to grow to the left (towards the window edge), +1 to the right
   *   c.room      how far it may reach from the string on that side
   *   c.s         size scale for this screen
   *   c.at(y)     the string's point at height y: {x, y, tx, ty} with tangent (tx, ty)
   *   c.rand      seeded random numbers
   * and returns marks in drawing order: {d} for an inked stroke, {dot: [x, y, r]} for an
   * inked dot. */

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
      if (c.side * (x - c.at(y).x) < r + 2.6) continue;  // stay off (and on our side of) the string
      if (x - r < c.left || x + r > c.right) continue;
      var ok = true;
      for (var j = 0; j < found.length && ok; j++) {
        var q = found[j], dx = q[0] - x, dy = q[1] - y;
        if (dx * dx + dy * dy < (q[2] + r + 1.4) * (q[2] + r + 1.4)) ok = false;
      }
      if (ok) found.push([x, y, r]);
    }
    // Ink them outwards from the string, the way a hand would fill the space.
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
        var ang = Math.PI * (0.15 + rand() * 0.7);             // mostly downwards
        var x = from[0] + Math.cos(ang) * (from[2] + R + 1.6) * (rand() < 0.5 ? 1 : -1);
        var yy = from[1] + Math.sin(ang) * (from[2] + R + 1.6);
        if (c.side * (x - c.at(yy).x) < R + 2.6 || x - R < c.left || x + R > c.right || yy + R > c.y + c.h) continue;
        var ok = placed.every(function (q) { return Math.hypot(q[0] - x, q[1] - yy) >= q[2] + R + 1.2; });
        if (ok) best = [x, yy, R];
      }
      if (best) placed.push(best);
    }
    placed.forEach(function (q, i) { marks.push({ d: penSpiral(q[0], q[1], q[2], i % 2 ? -1 : 1, rand) }); });
    // A few tipple circles tucked into the gaps.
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

  function bezier(p0, p1, p2, p3, t) {
    var u = 1 - t;
    return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]];
  }

  // Fronds that arch up and out of the string and curl over around a seed (Fescu).
  function fescu(c) {
    var rand = c.rand, s = c.s, marks = [], sizes = [1, 0.84, 0.68];
    for (var i = 0; i < sizes.length; i++) {
      var b = c.at(c.y + c.h * (0.42 + 0.24 * i) + (rand() - 0.5) * 6);
      var L = Math.min(c.room - 12, (46 + rand() * 10) * s) * sizes[i];
      var p0 = [b.x, b.y];
      var p1 = [b.x + c.side * L * (0.12 + rand() * 0.06), b.y - L * 0.55];
      var p2 = [b.x + c.side * L * 0.82, b.y - L * (0.86 + rand() * 0.1)];
      var p3 = [b.x + c.side * L, b.y - L * 0.42];
      var pts = [];
      for (var t = 0; t <= 1.0001; t += 0.05) pts.push(bezier(p0, p1, p2, p3, t));
      // Curl inwards, carrying on the way the frond was turning.
      var dx = p3[0] - p2[0], dy = p3[1] - p2[1], d = Math.hypot(dx, dy);
      dx /= d; dy /= d;
      var cr = (4.2 + rand() * 0.8) * s;
      var cc = [p3[0] - c.side * dy * cr, p3[1] + c.side * dx * cr];
      var a0 = Math.atan2(p3[1] - cc[1], p3[0] - cc[0]);
      for (t = 0.1; t <= 1.001; t += 0.1) {
        var a = a0 + c.side * t * Math.PI * 1.45, rr = cr * (1 - 0.38 * t);
        pts.push([cc[0] + Math.cos(a) * rr, cc[1] + Math.sin(a) * rr]);
      }
      marks.push({ d: polyline(pts) });
      marks.push({ dot: [cc[0], cc[1], 1.7 * s] });
      // A few short hairs on the outside of the arch.
      for (var h = 0; h < 3; h++) {
        var ht = 0.5 + h * 0.15;
        var q = bezier(p0, p1, p2, p3, ht), q2 = bezier(p0, p1, p2, p3, ht + 0.02);
        var tx = q2[0] - q[0], ty = q2[1] - q[1], tl = Math.hypot(tx, ty) || 1;
        var ox = c.side * ty / tl, oy = -c.side * tx / tl;   // away from the inside of the arch
        var hl = (5 + rand() * 2.5) * s * sizes[i];
        marks.push({ d: polyline([[q[0] + ox * 1.2, q[1] + oy * 1.2], [q[0] + ox * hl + tx / tl * hl * 0.35, q[1] + oy * hl + ty / tl * hl * 0.35]]) });
      }
    }
    return marks;
  }

  // A leaf (or petal) outline from (x, y) along the direction (dx, dy). u0..u1 is the part
  // of its length to draw and wScale its width, for the smaller line inside it.
  function leafShape(x, y, dx, dy, L, W, bend, u0, u1, wScale) {
    var nx = -dy, ny = dx, pts = [], t, k;
    for (k = 1; k >= -1; k -= 2) {
      for (t = 0; t <= 1.0001; t += 0.06) {
        var tt = k > 0 ? t : 1 - t;
        var u = L * (u0 + (u1 - u0) * tt);
        var v = k * W * wScale * Math.pow(Math.sin(Math.PI * tt), 0.85) * (1 - 0.22 * tt) * (k > 0 ? 1.04 : 0.94) +
          bend * Math.sin(Math.PI * tt);
        pts.push([x + dx * u + nx * v, y + dy * u + ny * v]);
      }
    }
    return polyline(pts);
  }

  // Leaves on short stalks, each with an inner line and a vein.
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
        var u = L * t, v = bend * Math.sin(Math.PI * t);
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

  // The small flower the line ends in: a centre ring around the end dot and five petals,
  // with a gap left where the line comes in, and a dot between each pair of petals.
  function flower(c) {
    var rand = c.rand, s = c.s, marks = [{ d: penCircle(c.x, c.y, c.r0, rand) }];
    for (var k = 0; k < 5; k++) {
      var i = k % 2 ? 4 - (k >> 1) : k >> 1;          // work round from both sides of the gap
      var a = c.gap + Math.PI / 5 + i * Math.PI * 2 / 5 + (rand() - 0.5) * 0.08;
      var dx = Math.cos(a), dy = Math.sin(a), L = c.L * (0.94 + rand() * 0.08);
      var bx = c.x + dx * (c.r0 + 1.3), by = c.y + dy * (c.r0 + 1.3);
      var W = L * 0.34, bend = (rand() - 0.5) * 0.08 * L;
      marks.push({ d: leafShape(bx, by, dx, dy, L, W, bend, 0, 1, 1) });
      marks.push({ d: leafShape(bx, by, dx, dy, L, W, bend, 0.2, 0.8, 0.45) });
    }
    for (k = 1; k < 5; k++) {
      var b = c.gap + k * Math.PI * 2 / 5, rr = c.r0 + c.L * 0.62;
      marks.push({ dot: [c.x + Math.cos(b) * rr, c.y + Math.sin(b) * rr, 1.05 * s] });
    }
    return marks;
  }

  // Each tangle: how tall it is, where the string sits across the lane beside it (0 = window
  // side, 1 = content side), and which way it grows.
  var TANGLES = [
    { draw: tipple, h: 124, at: 0.78, side: -1 },
    { draw: printemp, h: 104, at: 0.78, side: -1 },
    { draw: fescu, h: 112, at: 0.84, side: -1 },
    { draw: leaves, h: 118, at: 0.8, side: -1 },
    { draw: beadlines, h: 124, at: 0.5, side: -1 }
  ];

  /* ---------- reading the page ---------- */

  function measure() {
    var box = main.getBoundingClientRect();
    var i, q, items = [];
    var els = main.querySelectorAll(BLOCKERS), range = document.createRange();
    for (i = 0; i < els.length; i++) {
      if (svg && svg.contains(els[i])) continue;
      q = els[i].getBoundingClientRect();
      // For text, go by where the text itself is: a centred heading's box can run the
      // full width of the page while its words sit in the middle.
      if (TEXT.test(els[i].tagName)) {
        range.selectNodeContents(els[i]);
        var tq = range.getBoundingClientRect();
        if (tq.width && tq.height) q = tq;
      }
      if (q.width < 3 || q.height < 3) continue;
      items.push({ el: els[i], left: q.left - box.left, right: q.right - box.left, top: q.top - box.top, bottom: q.bottom - box.top });
    }

    // The lane ends a little short of the leftmost content: the page's containers, or any
    // text or picture that sits further left than them. Things that start right at the
    // window edge (full-width photo strips) don't count; the line slips under those.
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

    // Free stretches of the lane, top to bottom, around anything that reaches into it.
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

    // The page in parts. Each section (or a blog post's article) is one; a long one is split
    // at its sub-headings, and a long stretch with none is split evenly, so that the string
    // has something happening every screen or so on any page. Only a section's own start
    // is a real break (sec.section); the rest are quieter (tangles and loops, no page-wide
    // effects bar a tendril).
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
        // Even split of a long stretch with no sub-headings.
        var n = Math.round((end - st.top) / 700);
        for (var f = 1; f < n; f++) {
          sections[sections.length - 1].bottom = st.top + (end - st.top) * f / n;
          sections.push({ top: st.top + (end - st.top) * f / n, bottom: end, pad: 0, heading: null, photos: [] });
        }
      });
    }
    return {
      width: box.width, height: box.height, left: left, right: right, free: free, sections: sections,
      items: items, contentRight: contentRight
    };
  }

  // A heading, line by line, as its text sits on the page: the first one in `within` that
  // matches `sel` (or `within` itself) and is at least minSize px. Headings that are links
  // or buttons (an FAQ question, a post title in a list) don't count.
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

  // A section's photos that stand on their own (not in a slider or a link to another page,
  // like a class card), biggest first, each taken with the frame it sits in, if any, and
  // any tilt it's set at.
  function photosOf(sec, box) {
    var imgs = sec.querySelectorAll('img'), found = [];
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i], link = img.closest('a');
      if (img.closest('.slider, .slider-section, .np-videos')) continue;
      if (link && !/\.(jpe?g|png|webp|gif)([?#]|$)/i.test(link.getAttribute('href') || '')) continue;
      var el = img;
      for (var up = img.parentElement; up && up !== sec && !tilt(el); up = up.parentElement) {
        // A figure is taken whole, caption and all; any other wrapper only if it holds
        // nothing but the picture.
        if (up.querySelectorAll('img').length !== 1 || (up.tagName !== 'FIGURE' && up.textContent.trim())) break;
        if (up.offsetWidth * up.offsetHeight > el.offsetWidth * el.offsetHeight * 1.6) break;
        if (up.offsetWidth > img.offsetWidth + 60) break;   // a full-width paragraph, say, not a mount
        el = up;
      }
      var w = el.offsetWidth, h = el.offsetHeight;
      if (w < 200 || h < 150) continue;
      var angle = 0;
      for (var n = el; n && n !== sec; n = n.parentElement) angle += tilt(n);
      var q = el.getBoundingClientRect();
      found.push({ el: el, w: w, h: h, angle: angle, top: q.top - box.top, left: q.left - box.left, cx: (q.left + q.right) / 2 - box.left, cy: (q.top + q.bottom) / 2 - box.top });
    }
    // A picture that's lined up with another (a gallery, a grid of cards, the steps in a
    // blog post) doesn't stand on its own; framing it would single one out for no reason.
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

  /* ---------- building the drawing ---------- */

  function build() {
    var m = measure();
    if (!m) { teardown(); return; }
    // Nothing has moved since the last drawing (pictures loading into space already kept for
    // them, say): keep it.
    var now = [m.width, m.height, m.left, m.right, m.contentRight].concat(m.items.map(function (it) {
      return [it.left, it.right, it.top, it.bottom].map(Math.round);
    })).join();
    if (geo && now === layout) return;
    layout = now;
    var rand = randomFrom(seed);
    var laneW = m.right - m.left;
    var s = clamp(laneW / 84, 0.95, 1.3);

    // Where the string starts and ends: the first and last roomy free stretches. The end
    // wants room for the flower if it can have it.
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

    // One tangle beside each section, in the first free spot near its top.
    var order = (seed >>> 3) % TANGLES.length, anchors = [], lastBottom = startY + 30;
    m.sections.forEach(function (sec) {
      var kind = TANGLES[(order + anchors.length) % TANGLES.length];
      var h = kind.h * s;
      var want = Math.max(sec.top + clamp(sec.pad * 0.5, 22, 60), lastBottom + 150);
      for (var i = 0; i < m.free.length; i++) {
        var f = m.free[i], y = Math.max(f[0] + 10, want);
        if (y + h > Math.min(f[1] - 10, sec.bottom - 20, endY - 40 - endClear)) continue;
        anchors.push({ kind: kind, y: y, h: h, x: m.left + laneW * 0.5 + Math.min(laneW * (kind.at - 0.5), 34 * s), mid: y + h / 2, reach: h * 0.85 + 60 });
        lastBottom = y + h;
        return;
      }
    });

    // The string: a gentle meander down the lane, drawn towards the right spot beside
    // each tangle.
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

    // A cursive loop a little above each section break, where there's a clear spot for one.
    var la = 1.65 * s, lb = 11 * s, loopH = Math.PI * 2 * la, loops = [];
    function clearOf(y0, y1) {
      if (y0 < startY + 120 || y1 > endY - 140 - endClear) return false;
      if (!m.free.some(function (f) { return f[0] + 14 <= y0 && y1 <= f[1] - 14; })) return false;
      if (loops.length && y0 < loops[loops.length - 1].y + 260) return false;
      return anchors.every(function (a) { return y1 < a.y - 50 || y0 > a.y + a.h + 50; });
    }
    m.sections.forEach(function (sec, k) {
      if (!k) return;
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
        // The loop: a stretched cycloid, so the pen swings out, back over itself, and on.
        for (var k = 0; k <= 20; k++) {
          var th = k / 20 * Math.PI * 2, yl = lp.y + la * th;
          pts.push([xAt(yl) + lp.dir * lb * (1 - Math.cos(th)), yl + lb * Math.sin(th), true]);
        }
        y = lp.y + loopH + 30;
        li++;
      }
      pts.push([xAt(y), y]);
    }
    pts.push([xAt(endY), endY]);
    var grain = [], gx = 0, gy = 0;
    pts.forEach(function (p, i) {
      if (!p[2]) { gx = (rand() - 0.5) * 1.4; gy = i && i < pts.length - 1 ? (rand() - 0.5) * 3 : 0; }
      grain.push([p[0] + gx, p[1] + gy]);     // a loop keeps one offset all the way round
    });

    // Put it on the page.
    if (!svg) {
      svg = node('svg', { 'class': 'np-string', 'aria-hidden': 'true', focusable: 'false' });
      main.appendChild(svg);
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    var W = Math.ceil(m.width);
    svg.setAttribute('width', W);
    svg.setAttribute('height', Math.ceil(m.height));
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + Math.ceil(m.height));

    var defs = node('defs', {}, svg);
    var clip = node('clipPath', { id: 'np-string-clip' }, defs);
    m.free.forEach(function (f) { node('rect', { x: 0, y: n1(f[0]), width: W, height: n1(f[1] - f[0]) }, clip); });
    var layer = node('g', { 'clip-path': 'url(#np-string-clip)' }, svg);

    var pencil = node('path', { 'class': 'np-string-pencil', d: smooth(pts) }, layer);
    var pencil2 = node('path', { 'class': 'np-string-pencil np-string-grain', d: smooth(grain) }, layer);
    var startDot = node('circle', { 'class': 'np-string-dot', cx: n1(pts[0][0]), cy: n1(pts[0][1]), r: 1.9 }, layer);
    var last = pts[pts.length - 1];
    var endDot = node('circle', { 'class': 'np-string-dot', cx: n1(last[0]), cy: n1(last[1]), r: 1.9 }, layer);

    // Lookup tables: how much of the line is above any height, and where it is there.
    var total = pencil.getTotalLength(), total2 = pencil2.getTotalLength();
    var L = [], X = [], Y = [], M = [], top = -Infinity;
    var steps = walk(pts, 3), fit = total / steps[steps.length - 1].len;
    steps.forEach(function (pt) {
      top = Math.max(top, pt.y);
      L.push(pt.len * fit); X.push(pt.x); Y.push(pt.y); M.push(top);
    });
    // In a loop the line doubles back, so spread the loop evenly over its height; otherwise
    // the part that comes back up would appear all at once.
    loops.forEach(function (lp) {
      var a = 0, b;
      while (a < M.length - 1 && M[a] < lp.y) a++;
      for (b = a; b < M.length - 1 && M[b] < lp.y + loopH; b++);
      var from = a ? Math.max(M[a - 1], lp.y) : lp.y;
      for (var k = a; k <= b; k++) M[k] = from + (lp.y + loopH - from) * (k - a) / Math.max(1, b - a);
    });
    function index(y) {   // last sample whose running top is at or above y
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

    // Everything that's inked as the pen passes: the tangles, a dot in each loop, and the
    // flower at the end. Strokes are timed one after another, like a hand drawing them.
    // A mark with pencil: true is drawn in pencil rather than ink; after: adds a pause.
    function inked(y, marks, parent) {
      var group = node('g', { 'class': 'np-string-tangle' }, parent || layer);
      var items = [], clock = 0, end = 0;
      marks.forEach(function (mk) {
        if (mk.dot) {
          var dot = node('circle', { 'class': mk.pencil ? 'np-string-pencil-dot' : 'np-string-ink-dot', cx: n1(mk.dot[0]), cy: n1(mk.dot[1]), r: n1(mk.dot[2]) }, group);
          items.push({ el: dot, dot: true, delay: clock, dur: 0.3 });
          end = Math.max(end, clock + 0.3);
          clock += 0.05 + (mk.after || 0);
        } else {
          var p = node('path', { 'class': mk.pencil ? 'np-string-pencil np-string-sketch' : 'np-string-ink', d: mk.d }, group);
          var plen = p.getTotalLength(), dur = clamp(plen / INK_SPEED, 0.12, 0.75);
          p.style.strokeDasharray = n1(plen + 1) + ' ' + n1(plen + 2);
          p.style.strokeDashoffset = n1(plen + 1);
          items.push({ el: p, len: plen, dur: dur, delay: clock });
          end = Math.max(end, clock + dur);
          clock += dur * 0.62 + (mk.after || 0);
        }
      });
      return { y: y, items: items, end: end, on: false };
    }

    var tangles = anchors.map(function (a, k) {
      var c = {
        y: a.y, h: a.h, side: a.kind.side, s: s, at: at, rand: randomFrom(seed + 7919 * (k + 1)),
        left: m.left - 6, right: m.right + 4,
        room: a.kind.side < 0 ? a.x - (m.left - 6) : (m.right + 4) - a.x
      };
      return inked(a.y - 6, a.kind.draw(c));
    });
    // Off each loop, a little trail of tipple bubbles floats up and away.
    loops.forEach(function (lp, k) {
      var r2 = randomFrom(seed + 31337 * (k + 1)), marks = [];
      var x = lp.x + lp.dir * lb * 1.55, y = lp.y - lb * 0.55;
      [3.1, 2.2, 1.4].forEach(function (r, i) {
        x += lp.dir * (r + 2.2) * s * (0.55 + r2() * 0.3);
        y -= (r + 2.6) * s * (0.95 + r2() * 0.3);
        marks.push(i < 2 ? { d: penCircle(x, y, r * s, r2) } : { dot: [x, y, r * s * 0.7] });
      });
      tangles.push(inked(lp.y + loopH, marks));
    });
    if (bloom) {
      var room = Math.min(last[0] - (m.left - 6), m.right + 10 - last[0]) - r0 - 4;
      if (room >= 9) {
        var inFrom = at(endY - 16);
        tangles.push(inked(endY - 2, flower({
          x: last[0], y: last[1], r0: r0, L: Math.min(petal, room), s: s,
          gap: Math.atan2(inFrom.y - last[1], inFrom.x - last[0]), rand: randomFrom(seed + 104729)
        })));
      }
    }

    // Out on the page (see EFFECTS). Each only goes where it's clear of text and pictures.
    var page = node('g', {}, svg);
    function clear(x0, y0, x1, y1, own) {
      return m.items.every(function (it) {
        return (own && own.contains(it.el)) || it.right < x0 || it.left > x1 || it.bottom < y0 || it.top > y1;
      });
    }
    function onString(y) { return y > startY + 20 && y < endY - 20 && m.free.some(function (f) { return f[0] + 8 <= y && y <= f[1] - 8; }); }
    // Whether the margin drawing (a tangle, a loop and its bubbles, the flower) is anywhere
    // between y0 and y1, for things that start from the string.
    function marginBusy(y0, y1) {
      return anchors.some(function (a) { return y1 > a.y - 14 && y0 < a.y + a.h + 14; }) ||
        loops.some(function (lp) { return y1 > lp.y - lb * 2.2 - 14 && y0 < lp.y + loopH + lb + 14; }) ||
        (bloom && y1 > endY - bloomR - 14);
    }
    m.sections.forEach(function (sec, k) {
      var r = randomFrom(seed + 7001 * (k + 1)), hd = sec.heading, y, sx, ex;

      // Corner dots, then a pencil border, round the biggest photo with room for them: how
      // a tile starts.
      if (EFFECTS.frames) sec.photos.some(function (ph) {
        var o = 10, hw = ph.w / 2 + o, hh = ph.h / 2 + o, ca = Math.cos(ph.angle), sa = Math.sin(ph.angle);
        var cs = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(function (p) {
          return [ph.cx + p[0] * ca - p[1] * sa, ph.cy + p[0] * sa + p[1] * ca];
        });
        var xs = cs.map(function (c) { return c[0]; }), ys = cs.map(function (c) { return c[1]; });
        if (!clear(Math.min.apply(null, xs) - 6, Math.min.apply(null, ys) - 6, Math.max.apply(null, xs) + 6, Math.max.apply(null, ys) + 6, ph.el)) return false;
        var fm = cs.map(function (c, i) { return { dot: [c[0], c[1], 1.7], pencil: true, after: i < 3 ? 0.12 : 0.3 }; });
        for (var i = 0; i < 4; i++) fm.push({ d: sketchLine(cs[i], cs[(i + 1) % 4], r), pencil: true });
        tangles.push(inked(ph.top + 60, fm, page));
        return true;
      });

      // A flourish under the heading: centred headings get a symmetrical one.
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
          tangles.push(inked(ln.bottom, fl, page));
        }
      }

      // A fine pencil line off across the section break.
      if (EFFECTS.breaks && k && sec.section && onString(sec.top)) {
        y = sec.top; sx = at(y).x; ex = m.contentRight;
        if (ex - sx > 200 && clear(sx + 6, y - 9, ex + 10, y + 9)) {
          tangles.push(inked(y, [{ d: sketchLine([sx, y], [ex, y + (r() - 0.5) * 3], r, true), pencil: true }, { dot: [ex + 8, y, 1.5], pencil: true }], page));
        }
      }

      // A tendril from the line to the heading, ending in a curl with a leaf on the way.
      if (EFFECTS.tendrils && hd) {
        var l0 = hd.lines[0];
        y = (l0.top + l0.bottom) / 2;
        if (onString(y - 16) && !marginBusy(y - 24, y + 14)) {
          var from = at(y - 16), tx = l0.left - 18, L = tx - from.x;
          if (L > 50 && L < 170 && clear(from.x + 4, y - 14, tx + 4, y + 12, hd.el)) {
            var p0 = [from.x, from.y], p1 = [from.x + L * 0.14, y + 5], p2 = [from.x + L * 0.6, y + 6], p3 = [tx - 6, y - 1];
            var tp = [];
            for (var tt = 0; tt <= 1.0001; tt += 1 / 24) tp.push(bezier(p0, p1, p2, p3, tt));
            var cc = curlOn(tp, 4.6, -1);
            var lb0 = bezier(p0, p1, p2, p3, 0.5), la0 = -1.05 + (r() - 0.5) * 0.2;
            var ldx = Math.cos(la0), ldy = Math.sin(la0), LL = 13;
            tangles.push(inked(y - 16, [
              { d: polyline(tp) },
              { d: leafShape(lb0[0], lb0[1], ldx, ldy, LL, LL * 0.32, 0, 0, 1, 1) },
              { d: leafShape(lb0[0], lb0[1], ldx, ldy, LL, LL * 0.32, 0, 0.2, 0.8, 0.45) },
              { dot: [cc[0], cc[1], 1.1] }
            ], page));
          }
        }
      }
    });

    pencil.style.strokeDasharray = n1(total + 1) + ' ' + n1(total + 2);
    pencil2.style.strokeDasharray = n1(total2 + 1) + ' ' + n1(total2 + 2);
    geo = {
      mainTop: main.getBoundingClientRect().top + window.scrollY,
      pageHeight: document.documentElement.scrollHeight,
      pencil: pencil, pencil2: pencil2, total: total, total2: total2, startDot: startDot, endDot: endDot,
      startY: startY, endY: endY, tangles: tangles, L: L, index: index, shown: -1
    };
    paint(false);
  }

  function teardown() {
    if (svg) svg.remove();
    svg = null;
    geo = null;
  }

  /* ---------- drawing as you scroll ---------- */

  // Ink a tangle (on) or rub it out (off). Rubbing out runs the strokes in reverse, quicker.
  function setInk(t, on, animate) {
    t.on = on;
    if (animate && t.items.length) t.items[0].el.getBoundingClientRect();   // start from where it is now
    var quick = 0.4;
    t.items.forEach(function (it) {
      var delay = on ? it.delay : (t.end - it.delay - it.dur) * quick;
      if (!animate) it.el.style.transition = 'none';
      else if (it.dot) it.el.style.transition = 'opacity ' + (on ? '.3s' : '.15s') + ' ease ' + delay.toFixed(2) + 's';
      else it.el.style.transition = 'stroke-dashoffset ' + (it.dur * (on ? 1 : quick)).toFixed(2) + 's cubic-bezier(.45,.05,.4,1) ' + delay.toFixed(2) + 's';
      if (it.dot) it.el.style.opacity = on ? 1 : 0;
      else it.el.style.strokeDashoffset = on ? 0 : n1(it.len + 1);
    });
  }

  function paint(animate) {
    if (!geo) return;
    var i = geo.index(drawnY);
    var len = i < 0 ? 0 : (drawnY >= geo.endY ? geo.total + 1 : geo.L[i]);
    if (Math.abs(len - geo.shown) > 0.25) {
      geo.shown = len;
      geo.pencil.style.strokeDashoffset = n1(geo.total + 1 - len);
      geo.pencil2.style.strokeDashoffset = n1(geo.total2 + 1 - len * geo.total2 / geo.total);
    }
    geo.startDot.classList.toggle('is-on', drawnY >= geo.startY);
    geo.endDot.classList.toggle('is-on', drawnY >= geo.endY);
    // Only what's near the pen is animated; anything further off just appears or goes.
    var near = window.innerHeight * 0.5;
    geo.tangles.forEach(function (t) {
      if (!t.on && drawnY >= t.y) setInk(t, true, animate && Math.abs(t.y - drawnY) < near);
      else if (t.on && drawnY < t.y - 4) setInk(t, false, animate && Math.abs(t.y - drawnY) < near);
    });
  }

  function penTarget() {
    var vh = window.innerHeight, y = window.scrollY;
    var pen = y + vh * PEN - geo.mainTop;
    // Over the last half screen of scrolling the pen catches up with the end of the line,
    // so it's finished at the very bottom of the page, wherever the line ends.
    var k = clamp((y - (geo.pageHeight - vh * 1.5)) / (vh * 0.5 - 6), 0, 1);
    k = k * k * (3 - 2 * k);
    return clamp(pen + Math.max(0, geo.endY + 1 - pen) * k, geo.startY - 1, geo.endY + 1);
  }

  function step(now) {
    frame = 0;
    var dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
    lastTime = now;
    var gap = target - drawnY, size = Math.abs(gap);
    if (size <= 0.3) return;
    var move = Math.min(size, Math.max(size * (1 - Math.exp(-dt * 5)), 90 * dt), PEN_SPEED * dt);
    drawnY += gap > 0 ? move : -move;
    paint(true);
    frame = requestAnimationFrame(step);
  }

  function follow() {
    if (!geo || !started) return;
    target = penTarget();
    // After a long jump (a link to the bottom, say, or back to the top), do the part far
    // from the screen at once and animate only the last stretch.
    var far = window.innerHeight * 1.3;
    if (Math.abs(target - drawnY) > far) {
      drawnY = target + (target > drawnY ? -1 : 1) * window.innerHeight * 0.6;
      paint(false);
    }
    if (!frame && Math.abs(target - drawnY) > 0.3) {
      lastTime = performance.now();
      frame = requestAnimationFrame(step);
    }
  }

  function showAll() {
    drawnY = target = Infinity;
    paint(false);
  }

  /* ---------- start-up ---------- */

  var pending = 0;
  function rebuild() {
    clearTimeout(pending);
    pending = setTimeout(function () {
      build();
      if (still.matches) showAll();
      else { paint(false); follow(); }
    }, 180);
  }

  build();
  if (still.matches) {
    showAll();
  } else {
    if (geo) drawnY = geo.startY - 1;
    // A short pause on arrival, so the pen visibly starts its line.
    setTimeout(function () { started = true; follow(); }, 450);
    window.addEventListener('scroll', follow, { passive: true });
  }
  new ResizeObserver(rebuild).observe(main);
  // Things outside main (the header and footer settling as they load) move where main
  // starts and how far the page scrolls, without changing main itself.
  new ResizeObserver(function () {
    if (!geo) return;
    geo.mainTop = main.getBoundingClientRect().top + window.scrollY;
    geo.pageHeight = document.documentElement.scrollHeight;
    follow();
  }).observe(document.body);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(rebuild);
  if (still.addEventListener) still.addEventListener('change', rebuild);
})();
