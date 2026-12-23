(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var desktop = window.matchMedia('(min-width: 992px)');
  var canHover = window.matchMedia('(hover: hover)');
  var each = function (sel, fn, root) { Array.prototype.forEach.call((root || document).querySelectorAll(sel), fn); };

  /* Swipe rows */
  var ROWS = {
    'slider-for': { label: 'Artwork', autoplay: 3500 },
    'slider-testimonial': { label: 'Reviews from past students', buttons: true },
    'slider-instgram': { label: 'Videos', autoplay: 3500 },
    'slider-skill-based': { label: "Students' artwork", autoplay: 3500 },
    'slider-gallery': { label: 'Artwork', autoplay: 3500 }
  };

  function setupRow(row, opts, n) {
    if (!row.children.length) return;
    row.id = row.id || 'np-row-' + n;
    row.setAttribute('role', 'region');
    row.setAttribute('aria-label', opts.label);
    if (!row.querySelector('a, button, input, iframe')) row.tabIndex = 0;

    function step() {
      var gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      return row.children[0].getBoundingClientRect().width + gap;
    }
    function max() { return row.scrollWidth - row.clientWidth; }
    var queued = false, prev, next;
    function edges() {
      queued = false;
      var m = max(), x = Math.abs(row.scrollLeft);
      if (prev) { prev.disabled = x <= 2; next.disabled = x >= m - 2; }
    }
    function later() { if (!queued) { queued = true; requestAnimationFrame(edges); } }
    function go(dir, wrap) {
      var target = row.scrollLeft + dir * step();
      if (wrap && dir > 0 && row.scrollLeft >= max() - 2) target = 0;
      row.scrollTo({ left: target, behavior: reduce.matches ? 'auto' : 'smooth' });
    }
    row.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    window.addEventListener('load', later);

    // mouse dragging
    var drag = null, swallowClick = false;
    row.addEventListener('dragstart', function (e) { e.preventDefault(); });
    row.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button === 0) drag = { x: e.clientX, left: row.scrollLeft, moved: false };
    });
    window.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 6) return;
      if (!drag.moved) { drag.moved = true; row.classList.add('np-dragging'); }
      row.scrollLeft = drag.left - dx;
    });
    window.addEventListener('pointerup', function () {
      if (!drag) return;
      var moved = drag.moved;
      drag = null;
      if (!moved) return;
      swallowClick = true;
      setTimeout(function () { swallowClick = false; }, 0);
      var s = step(), left = row.scrollLeft;
      row.classList.remove('np-dragging');
      row.scrollLeft = left;
      row.scrollTo({ left: Math.round(left / s) * s, behavior: reduce.matches ? 'auto' : 'smooth' });
    });
    row.addEventListener('click', function (e) {
      if (swallowClick) { e.preventDefault(); e.stopPropagation(); swallowClick = false; }
    }, true);

    if (opts.buttons) {
      var holder = row.parentNode.querySelector('.testimonial-heading-width') || row.parentNode;
      var box = document.createElement('div');
      box.className = 'np-slide-words';
      box.innerHTML = '<button type="button" class="np-slide-word">Previous</button><button type="button" class="np-slide-word">Next</button>';
      holder.appendChild(box);
      prev = box.children[0];
      next = box.children[1];
      prev.setAttribute('aria-controls', row.id);
      next.setAttribute('aria-controls', row.id);
      prev.addEventListener('click', function () { go(-1); });
      next.addEventListener('click', function () { go(1); });
    }
    later();
    if (opts.autoplay) autoplay(row, go, opts.autoplay);
  }

  function autoplay(row, go, ms) {
    if (reduce.matches) return;
    var hold = 0, stopped = false, seen = false;
    function stop() { stopped = true; }
    row.addEventListener('pointerenter', function () { hold++; });
    row.addEventListener('pointerleave', function () { hold = Math.max(0, hold - 1); });
    row.addEventListener('focusin', function () { hold++; });
    row.addEventListener('focusout', function () { hold = Math.max(0, hold - 1); });
    row.addEventListener('pointerdown', stop);
    row.addEventListener('touchstart', stop, { passive: true });
    row.addEventListener('wheel', function (e) { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) stop(); }, { passive: true });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) { seen = entries[0].isIntersecting; }).observe(row);
    } else {
      seen = true;
    }
    setInterval(function () {
      if (!stopped && !hold && seen && !document.hidden) go(1, true);
    }, ms);
  }

  var rowCount = 0;
  Object.keys(ROWS).forEach(function (cls) {
    each('.slider.' + cls, function (row) { setupRow(row, ROWS[cls], ++rowCount); });
  });

  /* The String. Phones have no margin for it, so they never fetch it. */
  var strung = document.querySelector('main[data-np-string]');
  var roomy = window.matchMedia('(min-width: 700px)');
  function loadString() {
    if (!strung || !roomy.matches) return;
    var s = document.createElement('script');
    s.src = strung.getAttribute('data-np-string');
    document.body.appendChild(s);
    strung = null;
  }
  loadString();
  if (roomy.addEventListener) roomy.addEventListener('change', loadString);

  /* Artwork galleries */
  if ('ResizeObserver' in window) {
    each('.np-masonry', function (grid) {
      // read every height before writing any, so a big gallery is only laid out once
      function fit(figures) {
        var gap = parseFloat(getComputedStyle(grid).columnGap) || 24;
        var heights = figures.map(function (f) { return f.getBoundingClientRect().height; });
        figures.forEach(function (f, i) { f.style.gridRowEnd = 'span ' + Math.ceil((heights[i] + gap) / 2); });
      }
      var all = Array.prototype.slice.call(grid.querySelectorAll('figure'));
      fit(all);  // before the switch, or the gallery collapses for a moment
      grid.classList.add('np-masonry-on');
      var ro = new ResizeObserver(function (entries) { fit(entries.map(function (e) { return e.target; })); });
      all.forEach(function (f) { ro.observe(f); });
    });
  }

  /* Picture and video viewer */
  var lb = null, lbParts = {}, group = [], index = 0, lockedPad = '';

  function videoUrl(url) {
    if (/youtube(-nocookie)?\.com\/embed\//.test(url)) return url + (url.indexOf('?') > -1 ? '&' : '?') + 'autoplay=1';
    var m = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/)|youtu\.be\/)([\w-]{11})/);
    return m ? 'https://www.youtube.com/embed/' + m[1] + '?autoplay=1&rel=0' : null;
  }

  var ICON = {
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>',
    prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4l-8 8 8 8"/></svg>',
    next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4l8 8-8 8"/></svg>'
  };

  function buildViewer() {
    lb = document.createElement('dialog');
    lb.className = 'np-lb';
    lb.setAttribute('aria-label', 'Picture viewer');
    lb.innerHTML =
      '<div class="np-lb-stage"><img alt=""><iframe title="Video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>' +
      '<p class="np-lb-cap"></p><p class="np-lb-count" aria-live="polite"></p>' +
      '<button type="button" class="np-lb-btn np-lb-prev" aria-label="Previous">' + ICON.prev + '</button>' +
      '<button type="button" class="np-lb-btn np-lb-next" aria-label="Next">' + ICON.next + '</button>' +
      '<button type="button" class="np-lb-btn np-lb-close" aria-label="Close">' + ICON.close + '</button>';
    document.body.appendChild(lb);
    ['stage', 'cap', 'count', 'prev', 'next', 'close'].forEach(function (k) { lbParts[k] = lb.querySelector('.np-lb-' + k); });
    lbParts.img = lb.querySelector('img');
    lbParts.frame = lb.querySelector('iframe');
    lbParts.img.addEventListener('load', function () { lbParts.img.classList.add('is-loaded'); });
    lbParts.prev.addEventListener('click', function () { show(index - 1); });
    lbParts.next.addEventListener('click', function () { show(index + 1); });
    lbParts.close.addEventListener('click', closeViewer);
    lb.addEventListener('click', function (e) {
      if (e.target === lb || e.target === lbParts.stage) closeViewer();
    });
    lb.addEventListener('close', cleanup);
    lb.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); show(index - 1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); show(index + 1); }
    });
    var sx = null, sy = 0;
    lbParts.stage.addEventListener('pointerdown', function (e) {
      if (e.isPrimary && e.pointerType !== 'mouse') { sx = e.clientX; sy = e.clientY; }
    });
    lbParts.stage.addEventListener('pointerup', function (e) {
      if (sx === null) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      sx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1));
    });
    lbParts.stage.addEventListener('pointercancel', function () { sx = null; });
  }

  function itemOf(a) {
    var url = a.getAttribute('data-src') || a.getAttribute('href');
    var img = a.querySelector('img');
    return { url: url, video: videoUrl(url), caption: a.getAttribute('data-caption') || '', alt: img ? img.alt : '' };
  }

  function show(i) {
    if (!group.length) return;
    index = (i + group.length) % group.length;
    var it = itemOf(group[index]);
    var img = lbParts.img, frame = lbParts.frame;
    lb.classList.toggle('is-video', !!it.video);
    if (it.video) {
      img.removeAttribute('src');
      frame.src = it.video;
    } else {
      frame.removeAttribute('src');
      img.classList.remove('is-loaded');
      img.alt = it.alt;
      img.src = it.url;
      if (img.complete && img.naturalWidth) img.classList.add('is-loaded');
      [index + 1, index - 1].forEach(function (j) {
        var near = group[(j + group.length) % group.length];
        var n = near && itemOf(near);
        if (n && !n.video) new Image().src = n.url;
      });
    }
    lbParts.cap.textContent = it.caption;
    lbParts.cap.hidden = !it.caption;
    var many = group.length > 1;
    lbParts.count.textContent = many ? (index + 1) + ' / ' + group.length : '';
    lbParts.prev.hidden = lbParts.next.hidden = !many;
  }

  function openViewer(a) {
    if (!lb) buildViewer();
    var name = a.getAttribute('data-fancybox');
    group = name ? Array.prototype.filter.call(document.querySelectorAll('a[data-fancybox]'), function (x) {
      return x.getAttribute('data-fancybox') === name;
    }) : [a];
    var gap = window.innerWidth - document.documentElement.clientWidth;
    lockedPad = document.body.style.paddingRight;
    if (gap > 0) document.body.style.paddingRight = gap + 'px';
    document.documentElement.classList.add('np-lb-open');
    show(group.indexOf(a));
    lb.showModal();
  }

  function closeViewer() { if (lb && lb.open) lb.close(); }

  function cleanup() {
    lbParts.frame.removeAttribute('src');
    document.documentElement.classList.remove('np-lb-open');
    document.body.style.paddingRight = lockedPad;
  }

  if (typeof HTMLDialogElement === 'function') {
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[data-fancybox]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openViewer(a);
    });
  }

  /* Menu drop-downs */
  var toggles = document.querySelectorAll('[data-bs-toggle="dropdown"]');
  function setOpen(t, open) {
    t.classList.toggle('show', open);
    t.setAttribute('aria-expanded', open ? 'true' : 'false');
    var menu = t.parentNode.querySelector('.dropdown-menu');
    if (menu) menu.classList.toggle('show', open);
  }
  function closeAll(except) {
    Array.prototype.forEach.call(toggles, function (t) {
      if (t !== except && t.classList.contains('show')) setOpen(t, false);
    });
  }
  Array.prototype.forEach.call(toggles, function (t) {
    var dd = t.parentNode;
    t.addEventListener('click', function (e) {
      // the menu opens on hover here, so a click follows the link
      if (desktop.matches && e.detail > 0 && canHover.matches) return;
      e.preventDefault();
      var open = !t.classList.contains('show');
      closeAll(t);
      setOpen(t, open);
    });
    dd.addEventListener('mouseleave', function () {
      if (desktop.matches && t.classList.contains('show')) setOpen(t, false);
    });
    dd.addEventListener('focusout', function (e) {
      if (desktop.matches && t.classList.contains('show') && !dd.contains(e.relatedTarget)) setOpen(t, false);
    });
    dd.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && t.classList.contains('show')) {
        setOpen(t, false);
        t.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (!t.classList.contains('show')) {
        if (e.target !== t) return;
        closeAll(t);
        setOpen(t, true);
      }
      e.preventDefault();
      var items = Array.prototype.slice.call(dd.querySelectorAll('.dropdown-item'));
      var i = items.indexOf(document.activeElement);
      i = e.key === 'ArrowDown' ? Math.min(i + 1, items.length - 1) : Math.max(i - 1, 0);
      items[i].focus();
    });
  });
  document.addEventListener('click', function (e) {
    if (!(e.target.closest && e.target.closest('.dropdown'))) closeAll();
  });

  /* Phone menu and FAQ */
  function slide(el, open) {
    if (el.classList.contains('collapsing') || el.classList.contains('show') === open) return;
    if (open) {
      el.classList.remove('collapse');
      el.classList.add('collapsing');
      el.style.height = '0px';
      void el.offsetHeight;
      el.style.height = el.scrollHeight + 'px';
    } else {
      el.style.height = el.getBoundingClientRect().height + 'px';
      void el.offsetHeight;
      el.classList.add('collapsing');
      el.classList.remove('collapse', 'show');
      el.style.height = '0px';
    }
    setTimeout(function () {
      el.classList.remove('collapsing');
      el.classList.add('collapse');
      el.classList.toggle('show', open);
      el.style.height = '';
    }, reduce.matches ? 0 : 350);
    each('[data-bs-toggle="collapse"][data-bs-target="#' + el.id + '"]', function (b) {
      b.classList.toggle('collapsed', !open);
      b.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
  each('[data-bs-toggle="collapse"]', function (btn) {
    btn.addEventListener('click', function (e) {
      var target = document.querySelector(btn.getAttribute('data-bs-target'));
      if (!target) return;
      e.preventDefault();
      var open = !target.classList.contains('show');
      var parent = open && target.getAttribute('data-bs-parent') && document.querySelector(target.getAttribute('data-bs-parent'));
      if (parent) each('.collapse.show', function (o) { if (o !== target) slide(o, false); }, parent);
      slide(target, open);
    });
  });

  each('.navbar-toggler', function (b) {
    b.addEventListener('click', function () { b.classList.toggle('active'); });
  });

  each('.custom-date', function (el) {
    el.addEventListener('click', function () { el.classList.add('floating_label_custom'); });
  });
})();
