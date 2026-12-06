'use strict';
// Anki card template renderer shared by the app and by tests.
// Supports: {{Field}}, {{#Field}}..{{/Field}}, {{^Field}}..{{/Field}}, {{FrontSide}},
// {{Tags}}/{{Card}}/{{Type}}/{{Deck}}, {{text:Field}}; {{tts ...}}, {{type:..}}, {{hint:..}} render empty.
(function (root) {
  const TAG = /<[^>]*>/g;

  function stripHtml(s) {
    return String(s == null ? '' : s).replace(/<br\s*\/?>/gi, ' ').replace(TAG, '').replace(/&nbsp;/g, ' ');
  }

  function isEmpty(v) {
    return stripHtml(v).trim() === '';
  }

  function renderTemplate(tpl, ctx) {
    const section = /\{\{([#^])\s*([^}]+?)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/;
    let out = String(tpl);
    for (let i = 0; i < 200; i++) {
      const m = section.exec(out);
      if (!m) break;
      const has = !isEmpty(ctx[m[2]]);
      const keep = m[1] === '#' ? has : !has;
      out = out.slice(0, m.index) + (keep ? m[3] : '') + out.slice(m.index + m[0].length);
    }
    return out.replace(/\{\{\s*([^#^\/{}][^}]*?)\s*\}\}/g, function (_, expr) {
      const parts = expr.split(':');
      const field = parts[parts.length - 1].trim();
      const filters = parts.slice(0, -1).map(function (p) { return p.trim(); });
      if (parts.length === 1 && /^tts\s/.test(expr)) return '';
      for (const f of filters) {
        if (/^(tts|type|hint)\b/.test(f)) return '';
      }
      const raw = ctx[field] == null ? '' : String(ctx[field]);
      return filters.indexOf('text') >= 0 ? stripHtml(raw) : raw;
    });
  }

  // Full HTML document for the sandboxed card iframe.
  // card: { flds: string[], ord: number, tags: string }
  function cardDoc(model, card, showAnswer, dark, deckName) {
    const fields = {};
    model.flds.forEach(function (f, i) { fields[f.name] = card.flds[i] == null ? '' : card.flds[i]; });
    const tmpl = model.tmpls.find(function (t) { return t.ord === card.ord; }) || model.tmpls[0];
    const ctx = Object.assign({}, fields, {
      Tags: String(card.tags || '').trim(), Type: model.name, Card: tmpl.name, Deck: deckName || ''
    });
    const q = renderTemplate(tmpl.qfmt, ctx);
    const body = showAnswer ? renderTemplate(tmpl.afmt, Object.assign({}, ctx, { FrontSide: q })) : q;
    const night = dark ? 'nightMode night_mode' : '';
    const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:";
    return '<!doctype html><html class="' + night + '"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' +
      '<style>html,body{margin:0;padding:0;background:transparent}body{overflow-y:hidden}</style>' +
      '<style>' + (model.css || '') + '</style></head>' +
      '<body class="card"><div id="qa">' + body + '</div>' +
      '<script>(function(){function post(){var h=Math.ceil(document.body.getBoundingClientRect().height);' +
      'parent.postMessage({ankilite:"height",h:h},"*");}' +
      'if(window.ResizeObserver){new ResizeObserver(post).observe(document.body);}' +
      'window.addEventListener("load",post);post();})();<\/script></body></html>';
  }

  root.AnkiRender = { stripHtml: stripHtml, isEmpty: isEmpty, renderTemplate: renderTemplate, cardDoc: cardDoc };
  if (typeof module !== 'undefined') module.exports = root.AnkiRender;
})(typeof window !== 'undefined' ? window : globalThis);
