// PDF reports: a statement is drawn on canvas pages (so Bangla text is shaped by the browser),
// the pages are packed into a small PDF, and then shared (WhatsApp etc.) or downloaded.
(function () {
  var RM = window.RM;
  var U = RM.util;

  var PW = 1240, PH = 1754, M = 64, W = PW - 2 * M; // A4 at 150 dpi
  var FONT = '"Noto Sans Bengali","Hind Siliguri","Segoe UI",system-ui,sans-serif';
  var TEAL = '#0f766e', INK = '#17262b', MUTED = '#6a7b82', LINE = '#dfe7e8', HEAD = '#e3f1f0', ZEBRA = '#f6faf9';

  function font(ctx, size, weight) { ctx.font = (weight || 400) + ' ' + size + 'px ' + FONT; }

  /** Break a cell into at most `max` lines that fit `w`; whatever does not fit ends with "…". */
  function wrap(ctx, text, w, max) {
    text = String(text == null ? '' : text).trim();
    if (ctx.measureText(text).width <= w) return [text];
    var lines = [], line = '';
    text.split(/\s+/).forEach(function (wd) {
      var t = line ? line + ' ' + wd : wd;
      if (ctx.measureText(t).width <= w || !line) line = t; else { lines.push(line); line = wd; }
    });
    if (line) lines.push(line);
    if (lines.length > max) { lines = lines.slice(0, max); lines[max - 1] += '…'; }
    return lines.map(function (l) {
      while (l.length > 1 && ctx.measureText(l).width > w) l = l.slice(0, -2) + '…';
      return l;
    });
  }

  /** doc: { garage, title, subtitle, notes: [string], summary: [{label, value, color}], tables: [{title, cols: [{h, w, align}], rows: [[string]], foot: [string]}] } */
  function render(doc) {
    var pages = [], c, ctx, y;

    function newPage(first) {
      c = document.createElement('canvas'); c.width = PW; c.height = PH;
      ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PW, PH);
      ctx.textBaseline = 'alphabetic';
      pages.push(c);
      y = M;
      if (!first) {
        font(ctx, 26, 700); ctx.fillStyle = MUTED; ctx.textAlign = 'left';
        ctx.fillText(doc.garage + ' · ' + doc.title, M, y + 18);
        y += 44;
      }
    }

    function text(s, x, yy, size, weight, color, align) {
      font(ctx, size, weight); ctx.fillStyle = color || INK; ctx.textAlign = align || 'left';
      ctx.fillText(s, x, yy);
    }

    newPage(true);

    // header band
    ctx.fillStyle = TEAL; ctx.fillRect(0, 0, PW, 150);
    text(doc.garage, M, 70, 42, 800, '#fff');
    text(doc.title, M, 118, 30, 600, '#d6efec');
    text(doc.stamp, PW - M, 118, 24, 500, '#d6efec', 'right');
    y = 190;
    if (doc.subtitle) { text(doc.subtitle, M, y, 30, 700, INK); y += 16; }
    (doc.notes || []).forEach(function (n) { y += 38; text(n, M, y, 25, 500, MUTED); });
    if (doc.subtitle || (doc.notes || []).length) y += 30;

    // summary boxes, two per row
    var sum = doc.summary || [];
    for (var i = 0; i < sum.length; i += 2) {
      for (var j = 0; j < 2 && i + j < sum.length; j++) {
        var s = sum[i + j], bx = M + j * (W / 2 + 8), bw = W / 2 - 8;
        ctx.fillStyle = '#f3f8f7'; ctx.strokeStyle = LINE; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, y, bw, 92, 14) : ctx.rect(bx, y, bw, 92); ctx.fill(); ctx.stroke();
        text(s.label, bx + 20, y + 34, 24, 500, MUTED);
        text(s.value, bx + 20, y + 74, 36, 800, s.color || INK);
      }
      y += 108;
    }
    if (sum.length) y += 12;

    (doc.tables || []).forEach(function (t) {
      if (!t.rows.length) return;
      var total = t.cols.reduce(function (a, k) { return a + (k.w || 1); }, 0);
      var xs = [], x = M;
      t.cols.forEach(function (k) { xs.push(x); x += (k.w || 1) / total * W; });
      xs.push(M + W);

      function cellX(k, i) { return k.align === 'r' ? xs[i + 1] - 12 : k.align === 'c' ? (xs[i] + xs[i + 1]) / 2 : xs[i] + 12; }

      function header() {
        ctx.fillStyle = HEAD; ctx.fillRect(M, y, W, 50);
        font(ctx, 22, 700);
        t.cols.forEach(function (k, i) { text(wrap(ctx, k.h, xs[i + 1] - xs[i] - 20, 1)[0], cellX(k, i), y + 34, 22, 700, TEAL, k.align === 'r' ? 'right' : k.align === 'c' ? 'center' : 'left'); });
        y += 50;
      }

      if (y + 140 > PH - M - 50) newPage();
      if (t.title) { text(t.title, M, y + 30, 32, 800, INK); y += 52; }
      header();

      function row(cells, bold, shade) {
        font(ctx, 24, bold ? 700 : 400);
        var lines = cells.map(function (v, i) { return wrap(ctx, v, xs[i + 1] - xs[i] - 24, 2); });
        var n = Math.max.apply(null, lines.map(function (l) { return l.length; }));
        var h = n * 32 + 18;
        if (y + h > PH - M - 50) { newPage(); header(); }
        if (shade) { ctx.fillStyle = shade; ctx.fillRect(M, y, W, h); }
        ctx.strokeStyle = LINE; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(M, y + h); ctx.lineTo(M + W, y + h); ctx.stroke();
        lines.forEach(function (ls, i) {
          var k = t.cols[i], color = k.color || INK;
          ls.forEach(function (l, li) { text(l, cellX(k, i), y + 32 + li * 32, 24, bold ? 700 : (k.bold ? 700 : 400), color, k.align === 'r' ? 'right' : k.align === 'c' ? 'center' : 'left'); });
        });
        y += h;
      }

      t.rows.forEach(function (r, i) { row(r, false, i % 2 ? ZEBRA : null); });
      if (t.foot) row(t.foot, true, HEAD);
      y += 34;
    });

    // footer on every page
    pages.forEach(function (pg, i) {
      var g = pg.getContext('2d');
      g.textBaseline = 'alphabetic';
      g.font = '400 22px ' + FONT; g.fillStyle = MUTED;
      g.textAlign = 'left'; g.fillText(doc.garage + ' · ' + doc.title, M, PH - 30);
      g.textAlign = 'right'; g.fillText((i + 1) + ' / ' + pages.length, PW - M, PH - 30);
    });
    return pages;
  }

  /* ---------- the PDF file itself: one JPEG image per page ---------- */

  function toBytes(canvas) {
    var b64 = canvas.toDataURL('image/jpeg', 0.88).split(',')[1], bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function pack(pages) {
    var parts = [], pos = 0, offs = [];
    function put(x) { var u = typeof x === 'string' ? new TextEncoder().encode(x) : x; parts.push(u); pos += u.length; }
    function obj(n, body) { offs[n] = pos; put(n + ' 0 obj\n'); put(body); put('\nendobj\n'); }
    var n = pages.length, kids = [];
    put('%PDF-1.4\n');
    put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 10]));
    for (var i = 0; i < n; i++) kids.push((3 + 3 * i) + ' 0 R');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>');
    pages.forEach(function (c, i) {
      var jpg = toBytes(c), pg = 3 + 3 * i, ct = pg + 1, im = pg + 2;
      var content = 'q 595.28 0 0 841.89 0 0 cm /Im0 Do Q';
      obj(pg, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ' + im + ' 0 R >> >> /Contents ' + ct + ' 0 R >>');
      obj(ct, '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
      offs[im] = pos;
      put(im + ' 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + c.width + ' /Height ' + c.height +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpg.length + ' >>\nstream\n');
      put(jpg); put('\nendstream\nendobj\n');
    });
    var total = 3 + 3 * n, xref = pos;
    put('xref\n0 ' + total + '\n0000000000 65535 f \n');
    for (var k = 1; k < total; k++) put(('0000000000' + offs[k]).slice(-10) + ' 00000 n \n');
    put('trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF');
    return new Blob(parts, { type: 'application/pdf' });
  }

  function fileName(doc) {
    var base = String(doc.file || doc.title || 'report').replace(/[^\wঀ-৿-]+/g, '_').replace(/^_+|_+$/g, '') || 'report';
    return base + '_' + U.today() + '.pdf';
  }

  function make(doc) {
    doc.garage = doc.garage || (RM.state.session ? RM.state.session.garage.name : '');
    doc.stamp = doc.stamp || U.date(U.today(), RM.state.lang);
    var fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
    return fonts.then(function () {
      var blob = pack(render(doc));
      return { blob: blob, name: fileName(doc), title: doc.garage + ' — ' + doc.title };
    });
  }

  function blobToBase64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = function () { rej(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function cancelled(e) { return e && /cancel|abort|dismiss/i.test(String(e.name || '') + ' ' + String(e.message || e)); }

  function download(file) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(file.blob); a.download = file.name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }

  RM.pdf = {
    canShareFiles: function () {
      if (RM.api.isNative()) return true;
      try { return !!(navigator.canShare && navigator.share && navigator.canShare({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] })); } catch (e) { return false; }
    },
    /** Share through the phone's share sheet (WhatsApp, Telegram, Drive...); downloads where files cannot be shared. */
    share: function (doc) {
      return make(doc).then(function (file) {
        var P = window.Capacitor && Capacitor.Plugins;
        if (RM.api.isNative()) {
          if (!P || !P.Filesystem || !P.Share) throw new Error(RM.t('pdf.needUpdate'));
          return blobToBase64(file.blob).then(function (b64) {
            return P.Filesystem.writeFile({ path: file.name, data: b64, directory: 'CACHE' });
          }).then(function (r) {
            return P.Share.share({ title: file.title, dialogTitle: file.title, url: r.uri });
          }).catch(function (e) { if (!cancelled(e)) throw e; });
        }
        var f = new File([file.blob], file.name, { type: 'application/pdf' });
        if (RM.pdf.canShareFiles()) return navigator.share({ files: [f], title: file.title }).catch(function (e) { if (!cancelled(e)) throw e; });
        download(file);
      });
    },
    download: function (doc) { return make(doc).then(download); },
  };

  RM.installers.push(function (app) {
    /** "PDF" button: opens a small sheet with share / download. `build` returns the document description. */
    app.component('pdf-btn', {
      props: { build: Function },
      data: function () { return { open: false, busy: '' }; },
      computed: {
        native: function () { return RM.api.isNative(); },
        canShare: function () { return RM.pdf.canShareFiles(); },
      },
      methods: {
        run: function (kind) {
          var self = this;
          if (this.busy) return;
          this.busy = kind;
          var p;
          try { p = RM.pdf[kind](this.build()); } catch (e) { p = Promise.reject(e); }
          p.then(function () { self.open = false; }).catch(function (e) { RM.toast(e && e.message ? e.message : self.$t('pdf.failed'), 'err'); }).then(function () { self.busy = ''; });
        },
      },
      template: '<span class="pdf-wrap"><button type="button" class="pill-btn pdf-btn" @click="open = true"><ic name="share" :size="15"/> {{ $t(\'pdf.btn\') }}</button>' +
        '<sheet v-if="open" :title="$t(\'pdf.title\')" @close="open = false"><p class="muted small">{{ $t(\'pdf.hint\') }}</p>' +
        '<div class="sheet-actions pdf-actions">' +
        '<button v-if="canShare" type="button" class="btn primary grow" :disabled="!!busy" @click="run(\'share\')"><ic name="share" :size="18"/> {{ busy === \'share\' ? $t(\'pdf.making\') : $t(\'pdf.share\') }}</button>' +
        '<button v-if="!native" type="button" class="btn soft grow" :disabled="!!busy" @click="run(\'download\')"><ic name="download" :size="18"/> {{ busy === \'download\' ? $t(\'pdf.making\') : $t(\'pdf.download\') }}</button>' +
        '</div></sheet></span>',
    });
  });
})();
