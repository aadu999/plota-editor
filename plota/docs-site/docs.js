/*
 * docs.plota.live — search, the mobile menu, and the reading position.
 *
 * No framework and no build step: the whole site is static HTML, and this file
 * is the only script on the page. It degrades honestly — with JavaScript off
 * every page, every link and every anchor still works; you simply lose the
 * search box and the highlight in the right-hand contents.
 */
(function () {
  'use strict';

  // ── search ──────────────────────────────────────────────
  var input = document.getElementById('q');
  var panel = document.getElementById('results');
  var index = null;
  var loading = false;
  var picked = -1;

  function load() {
    if (index || loading) return Promise.resolve();
    loading = true;
    return fetch('/search.json')
      .then(function (r) { return r.json(); })
      .then(function (data) { index = data; })
      .catch(function () { index = []; })
      .then(function () { loading = false; });
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /** Highlight each term where it appears, so a hit explains itself. */
  function mark(text, terms) {
    var out = esc(text);
    terms.forEach(function (t) {
      if (t.length < 2) return;
      out = out.replace(new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark>$1</mark>');
    });
    return out;
  }

  /**
   * Every term must appear somewhere in the entry — an AND, not an OR, because
   * "ollama cors" should find the one section about both rather than every
   * page that says "or".
   */
  function score(entry, terms) {
    var h = (entry.h || '').toLowerCase();
    var t = (entry.t || '').toLowerCase();
    var x = (entry.x || '').toLowerCase();
    var total = 0;
    for (var i = 0; i < terms.length; i++) {
      var term = terms[i];
      var s = 0;
      if (h.indexOf(term) === 0) s = 100;
      else if (h.indexOf(term) > -1) s = 60;
      else if (t.indexOf(term) > -1) s = 30;
      else if (x.indexOf(term) > -1) s = 12;
      if (!s) return 0;
      total += s;
    }
    return total;
  }

  function render(hits, terms) {
    if (!hits.length) {
      panel.innerHTML = '<p class="none">Nothing matched. Try a shorter word.</p>';
      show(true);
      return;
    }
    panel.innerHTML = hits.map(function (e, i) {
      var href = '/' + e.p + '/' + (e.a ? '#' + e.a : '');
      return '<a href="' + href + '" role="option"' + (i === 0 ? ' class="sel"' : '') + '>' +
        '<span class="r-p">' + esc(e.t) + '</span>' +
        '<span class="r-h">' + mark(e.h || e.t, terms) + '</span>' +
        (e.x ? '<span class="r-x">' + mark(e.x.slice(0, 130), terms) + '</span>' : '') +
        '</a>';
    }).join('');
    picked = 0;
    show(true);
  }

  function show(on) {
    panel.hidden = !on;
    input.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) picked = -1;
  }

  function run() {
    var q = input.value.trim().toLowerCase();
    if (q.length < 2) { show(false); return; }
    load().then(function () {
      var terms = q.split(/\s+/);
      var hits = (index || [])
        .map(function (e) { return { e: e, s: score(e, terms) }; })
        .filter(function (r) { return r.s > 0; })
        .sort(function (a, b) { return b.s - a.s; })
        .slice(0, 12)
        .map(function (r) { return r.e; });
      render(hits, terms);
    });
  }

  if (input && panel) {
    var timer;
    input.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(run, 110);
    });
    input.addEventListener('focus', load);

    input.addEventListener('keydown', function (e) {
      var items = panel.querySelectorAll('a');
      if (e.key === 'Escape') { show(false); input.blur(); return; }
      if (!items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[picked] && items[picked].classList.remove('sel');
        picked = e.key === 'ArrowDown'
          ? (picked + 1) % items.length
          : (picked - 1 + items.length) % items.length;
        items[picked].classList.add('sel');
        items[picked].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && picked > -1) {
        e.preventDefault();
        window.location.href = items[picked].getAttribute('href');
      }
    });

    document.addEventListener('click', function (e) {
      if (!panel.contains(e.target) && e.target !== input) show(false);
    });

    // "/" focuses search, the convention every docs site shares
    document.addEventListener('keydown', function (e) {
      var tag = (e.target.tagName || '').toLowerCase();
      if (e.key === '/' && tag !== 'input' && tag !== 'textarea') {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  }

  // ── mobile menu ─────────────────────────────────────────
  var menu = document.querySelector('.menu');
  var side = document.querySelector('.side');
  if (menu && side) {
    menu.addEventListener('click', function () {
      var open = side.classList.toggle('open');
      menu.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // ── highlight the section being read ────────────────────
  var links = Array.prototype.slice.call(document.querySelectorAll('.toc a'));
  if (links.length && 'IntersectionObserver' in window) {
    var byId = {};
    links.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a; });
    var visible = {};
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { visible[en.target.id] = en.isIntersecting; });
      var current = null;
      Object.keys(byId).forEach(function (id) {
        var el = document.getElementById(id);
        if (!el) return;
        if (visible[id] && !current) current = id;
      });
      if (!current) return;
      links.forEach(function (a) { a.classList.remove('here'); });
      byId[current].classList.add('here');
    }, { rootMargin: '-72px 0px -70% 0px' });

    Object.keys(byId).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) io.observe(el);
    });
  }

  // ── keep the sidebar scrolled to where you are ──────────
  var here = document.querySelector('.side a.here');
  if (here && side && side.scrollHeight > side.clientHeight) {
    var top = here.offsetTop - side.clientHeight / 2;
    if (top > 0) side.scrollTop = top;
  }
})();
