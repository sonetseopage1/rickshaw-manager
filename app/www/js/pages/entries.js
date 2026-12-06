// Accounts: every daily entry with filters and totals.
(function () {
  var RM = window.RM;
  var U = RM.util, D = RM.data, B = RM.biz;

  RM.state.entFilter = { period: 'today', from: U.today(), to: U.today(), rickshaw: '', driver: '', owner: '' };

  /** Resolve a period key into [from, to]. Shared with the reports page. */
  RM.periodRange = function (p, from, to) {
    var t = U.today();
    switch (p) {
      case 'today': return [t, t];
      case 'yesterday': var y = U.addDays(t, -1); return [y, y];
      case 'week': return [U.weekStart(t), t];
      case 'month': return [U.monthStart(t), t];
      case 'lastmonth': var lm = U.addMonths(U.monthStart(t), -1); return [lm, U.monthEnd(lm)];
      case '30': return [U.addDays(t, -29), t];
      case 'all': return ['1970-01-01', '2999-12-31'];
      case 'year': return [t.slice(0, 4) + '-01-01', t];
      default: return [from || t, to || t];
    }
  };

  RM.installers.push(function (app) {
    // Preset chips plus always-visible start/end dates; picking a date switches to a custom range.
    app.component('period-bar', {
      props: { period: String, from: String, to: String, keys: Array },
      emits: ['update:period', 'update:from', 'update:to'],
      computed: { range: function () { return RM.periodRange(this.period, this.from, this.to); } },
      methods: {
        pick: function (k) {
          if (k === 'custom') {
            var r = this.period === 'all' ? [U.monthStart(U.today()), U.today()] : this.range;
            this.$emit('update:from', r[0]); this.$emit('update:to', r[1]);
          }
          this.$emit('update:period', k);
        },
        setDate: function (which, v) {
          if (!v) return;
          var from = which === 'from' ? v : this.range[0], to = which === 'to' ? v : this.range[1];
          if (from > to) { if (which === 'from') to = from; else from = to; }
          this.$emit('update:from', from); this.$emit('update:to', to); this.$emit('update:period', 'custom');
        },
      },
      template: '<div><div class="seg-scroll"><button v-for="k in keys" :key="k" class="seg" :class="{on: period === k}" @click="pick(k)">{{ $t(\'period.\' + k) }}</button></div>' +
        '<div v-if="period !== \'all\'" class="row2 custom-range"><fld :label="$t(\'period.from\')"><input type="date" :value="range[0]" :max="range[1]" @change="setDate(\'from\', $event.target.value)"></fld>' +
        '<fld :label="$t(\'period.to\')"><input type="date" :value="range[1]" :min="range[0]" @change="setDate(\'to\', $event.target.value)"></fld></div></div>',
    });

    app.component('page-entries', {
      data: function () { return { sheet: null, showFilters: false, viewEntry: null }; },
      computed: {
        f: function () { return RM.state.entFilter; },
        range: function () { return RM.periodRange(this.f.period, this.f.from, this.f.to); },
        rickshaws: function () { return B.rickshaws(); },
        drivers: function () { return D.list('drivers').slice().sort(function (a, b) { return U.natural(a.name, b.name); }); },
        owners: function () { return D.list('owners'); },
        activeFilters: function () { return [this.f.rickshaw, this.f.driver, this.f.owner].filter(Boolean).length; },
        rows: function () {
          var f = this.f, r = this.range;
          return D.list('entries').filter(function (e) {
            if (e.entry_date < r[0] || e.entry_date > r[1]) return false;
            if (f.rickshaw && e.rickshaw_id !== f.rickshaw) return false;
            if (f.driver && e.driver_id !== f.driver) return false;
            if (f.owner) {
              var rk = D.get('rickshaws', e.rickshaw_id);
              if ((e.owner_id || (rk && rk.owner_id)) !== f.owner) return false;
            }
            return true;
          });
        },
        totals: function () { return B.totals(this.rows); },
        groups: function () {
          var by = {};
          this.rows.forEach(function (e) { (by[e.entry_date] = by[e.entry_date] || []).push(e); });
          return Object.keys(by).sort().reverse().map(function (d) {
            return { date: d, items: by[d].sort(function (a, b) { return U.natural(B.rickshawNumber(a.rickshaw_id), B.rickshawNumber(b.rickshaw_id)); }), t: B.totals(by[d]) };
          });
        },
      },
      methods: {
        rn: function (id) { return B.rickshawNumber(id) || '—'; },
        dn: function (id) { return B.driverName(id); },
        net: function (e) { return B.net(e); },
        clear: function () { this.f.rickshaw = ''; this.f.driver = ''; this.f.owner = ''; },
        pdfDoc: function () {
          var self = this, t = this.$t.bind(this), T = this.totals, f = this.f, r = this.range, L = RM.state.lang;
          var m = function (v) { return U.money(v, L); };
          var notes = [];
          if (f.rickshaw) notes.push(t('entry.rickshaw') + ': ' + this.rn(f.rickshaw));
          if (f.driver) notes.push(t('entry.driver') + ': ' + this.dn(f.driver));
          if (f.owner) notes.push(t('entries.owner') + ': ' + (B.ownerName(f.owner) || '—'));
          var rows = this.rows.slice().sort(function (a, b) { return b.entry_date.localeCompare(a.entry_date) || U.natural(self.rn(a.rickshaw_id), self.rn(b.rickshaw_id)); }).map(function (e) {
            var st = B.settleState(e);
            return [U.date(e.entry_date, L, 'short'), self.rn(e.rickshaw_id), self.dn(e.driver_id) || '—', m(e.deposit || 0), m(e.garage_charge || 0),
              e.expense ? m(e.expense) : '', e.due ? m(e.due) : '', m(self.net(e)), st === 'ok' ? '✓ ' + t('settle.gotShort') : st ? t('settle.waitShort') : ''];
          });
          return {
            title: t('pdf.entries'), file: 'hisab', subtitle: r[0] === r[1] ? U.date(r[0], L, 'long') : U.date(r[0], L) + ' – ' + U.date(r[1], L), notes: notes,
            summary: [
              { label: t('entry.deposit'), value: m(T.deposit), color: '#2563eb' }, { label: t('entry.expense'), value: m(T.expense), color: '#dc2626' },
              { label: t('entry.charge'), value: m(T.charge), color: '#d97706' }, { label: this.$netLabel(), value: m(T.net), color: '#0f766e' },
            ],
            tables: [{
              cols: [{ h: t('pdf.date'), w: 1 }, { h: t('pdf.rickshaw'), w: 1.25 }, { h: t('pdf.driver'), w: 1.8 }, { h: t('entry.deposit'), w: 1.1, align: 'r' }, { h: t('pdf.charge'), w: 1.1, align: 'r' },
                { h: t('entry.expense'), w: 0.95, align: 'r' }, { h: t('home.due'), w: 0.9, align: 'r' }, { h: t('entry.net'), w: 1.1, align: 'r', bold: true }, { h: t('pdf.status'), w: 0.95 }],
              rows: rows, foot: [t('pdf.total'), '', U.num(T.count, L) + ' ' + t('pdf.days'), m(T.deposit), m(T.charge), m(T.expense), m(T.due), m(T.net), ''],
            }],
          };
        },
        addDate: function () { return this.range[1] > U.today() ? U.today() : this.range[1]; },
      },
      template: '<div class="page">' +
        '<period-bar v-model:period="f.period" v-model:from="f.from" v-model:to="f.to" :keys="[\'today\', \'yesterday\', \'week\', \'month\', \'lastmonth\', \'custom\']"/>' +
        '<div class="toolbar"><button class="pill-btn" @click="showFilters = !showFilters"><ic name="search" :size="15"/> {{ $t(\'entries.filter\') }}<b v-if="activeFilters"> · {{ $n(activeFilters) }}</b></button>' +
        '<pdf-btn :build="pdfDoc"/>' +
        '<button v-if="activeFilters" class="link-btn" @click="clear">{{ $t(\'entries.clear\') }}</button></div>' +
        '<div v-if="showFilters" class="card filters"><div class="row2">' +
        '<fld :label="$t(\'entry.rickshaw\')"><select v-model="f.rickshaw"><option value="">{{ $t(\'common.all\') }}</option><option v-for="r in rickshaws" :key="r.id" :value="r.id">{{ r.number }}</option></select></fld>' +
        '<fld :label="$t(\'entry.driver\')"><select v-model="f.driver"><option value="">{{ $t(\'common.all\') }}</option><option v-for="d in drivers" :key="d.id" :value="d.id">{{ d.name }}</option></select></fld></div>' +
        '<fld v-if="!$isOwner()" :label="$t(\'entries.owner\')"><select v-model="f.owner"><option value="">{{ $t(\'common.all\') }}</option><option v-for="o in owners" :key="o.id" :value="o.id">{{ o.name }}</option></select></fld></div>' +

        '<div class="sum-strip">' +
        '<div><span>{{ $t(\'entry.deposit\') }}</span><b class="c-dep">{{ $m(totals.deposit) }}</b></div>' +
        '<div><span>{{ $t(\'entry.expense\') }}</span><b class="c-exp">{{ $m(totals.expense) }}</b></div>' +
        '<div><span>{{ $t(\'entry.charge\') }}</span><b class="c-chg">{{ $m(totals.charge) }}</b></div>' +
        '<div><span>{{ $netLabel() }}</span><b class="c-net" :class="{neg: totals.net < 0}">{{ $m(totals.net) }}</b></div></div>' +

        '<empty v-if="!groups.length" icon="receipt" :text="$t(\'entries.none\')"/>' +
        '<section v-for="g in groups" :key="g.date" class="day-group">' +
        '<header><b>{{ $d(g.date, \'long\') }}</b><span :class="{neg: g.t.net < 0}">{{ $m(g.t.net) }}</span></header>' +
        '<div v-for="e in g.items" :key="e.id" class="row-card" @click="$can(\'entries\', \'update\') ? (sheet = e) : (viewEntry = e)">' +
        '<div class="rc-main"><b>{{ rn(e.rickshaw_id) }}</b><span class="muted">{{ dn(e.driver_id) || $t(\'entry.noDriver\') }}</span>' +
        '<small v-if="e.taken_time || e.deposit_time" class="muted"><ic name="clock" :size="12"/> {{ $time(e.taken_time) }}{{ e.taken_time && e.deposit_time ? \' → \' : \'\' }}{{ $time(e.deposit_time) }}</small>' +
        '<small v-if="e.note" class="muted note-line">{{ e.note }}</small></div>' +
        '<div class="rc-side"><b class="c-dep">{{ $m(e.deposit || 0) }}</b>' +
        '<small v-if="e.expense" class="c-exp">− {{ $m(e.expense) }}<template v-if="e.expense_type"> · {{ $t(\'exp.\' + e.expense_type) }}</template></small>' +
        '<small v-if="e.garage_charge" class="c-chg">− {{ $m(e.garage_charge) }}</small>' +
        '<small v-if="e.due" class="c-due">{{ $t(\'home.due\') }} {{ $m(e.due) }}</small>' +
        '<small :class="{neg: net(e) < 0}" class="c-net">= {{ $m(net(e)) }}</small><settle-mark :entry="e"/></div></div></section>' +

        '<button v-if="$can(\'entries\', \'create\')" class="fab" @click="sheet = {}" :aria-label="$t(\'entry.new\')"><ic name="plus" :size="26"/></button>' +
        '<entry-view v-if="viewEntry" :entry="viewEntry" @close="viewEntry = null"/>' +
        '<entry-sheet v-if="sheet" :entry="sheet.id ? sheet : null" :date="addDate()" @close="sheet = null"/>' +
        '</div>',
    });
  });
})();
