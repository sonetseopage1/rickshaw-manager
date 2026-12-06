// Reports: charts and statements by period.
(function () {
  var RM = window.RM;
  var U = RM.util, D = RM.data, B = RM.biz;

  RM.state.repFilter = { period: 'month', from: U.monthStart(U.today()), to: U.today(), tab: 'overview' };

  RM.shareText = function (text) {
    if (navigator.share) {
      return navigator.share({ text: text }).catch(function () {});
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { RM.toast(RM.t('common.copied'), 'ok'); });
    }
    return Promise.resolve();
  };

  RM.installers.push(function (app) {
    app.component('page-reports', {
      computed: {
        f: function () {
          var f = RM.state.repFilter;
          if (RM.isOwnerRole() && f.tab === 'owners') f.tab = 'overview';
          return f;
        },
        tabKeys: function () { return RM.isOwnerRole() ? ['overview', 'rickshaws', 'drivers'] : ['overview', 'rickshaws', 'owners', 'drivers']; },
        range: function () { return RM.periodRange(this.f.period, this.f.from, this.f.to); },
        sum: function () { return B.summarize(this.range[0], this.range[1]); },
        t: function () { return this.sum.totals; },
        chartLabels: function () {
          var self = this, lang = RM.state.lang;
          return this.sum.series.map(function (s) {
            if (self.sum.monthly) return new Intl.DateTimeFormat(U.locale(lang), { month: 'short' }).format(U.parse(s.date));
            return U.num(Number(s.date.slice(8)), lang);
          });
        },
        chartTips: function () {
          var self = this;
          return this.sum.series.map(function (s) { return self.sum.monthly ? self.$d(s.date, 'month') : self.$d(s.date, 'long'); });
        },
        chartSeries: function () {
          var s = this.sum.series;
          return [
            { name: this.$t('entry.deposit'), color: 'var(--c-dep)', values: s.map(function (x) { return x.deposit; }) },
            { name: this.$t('entry.net'), color: 'var(--c-net)', values: s.map(function (x) { return Math.max(x.net, 0); }) },
          ];
        },
        garageSeries: function () {
          var s = this.sum.series;
          return [
            { name: this.$t('home.garageIncome'), color: 'var(--c-chg)', values: s.map(function (x) { return x.charge; }) },
            { name: this.$t('home.garageCost'), color: 'var(--c-exp)', values: s.map(function (x) { return x.util; }) },
          ];
        },
        depositSeries: function () {
          return [{ name: this.$t('entry.deposit'), color: 'var(--c-dep)', values: this.sum.series.map(function (x) { return x.deposit; }) }];
        },
        expenseDonut: function () {
          var self = this, pal = RM.colors.palette, e = this.sum.expenseTypes;
          return Object.keys(e).sort(function (a, b) { return e[b] - e[a]; }).map(function (k, i) {
            return { label: self.$t('exp.' + k), value: e[k], color: pal[i % pal.length] };
          });
        },
        utilDonut: function () {
          var self = this, pal = RM.colors.palette, e = this.sum.utility.byCategory;
          return Object.keys(e).sort(function (a, b) { return e[b] - e[a]; }).map(function (k, i) {
            return { label: self.$t('cat.' + k), value: e[k], color: pal[i % pal.length] };
          });
        },
        rickshawBars: function () {
          var self = this, by = this.sum.byRickshaw;
          return Object.keys(by).map(function (id) {
            return { label: B.rickshawNumber(id) || '—', value: by[id].net, sub: self.$m(by[id].deposit) + ' · ' + U.num(by[id].count, RM.state.lang) + ' ' + self.$t('reports.days') };
          }).sort(function (a, b) { return b.value - a.value; });
        },
        driverBars: function () {
          var self = this, by = this.sum.byDriver;
          return Object.keys(by).map(function (id) {
            return { label: id ? (B.driverName(id) || '—') : self.$t('entry.noDriver'), value: by[id].deposit, sub: U.num(by[id].count, RM.state.lang) + ' ' + self.$t('reports.days') };
          }).sort(function (a, b) { return b.value - a.value; });
        },
        owners: function () {
          var self = this, by = this.sum.byOwner;
          return Object.keys(by).map(function (id) {
            return {
              id: id, name: id ? (B.ownerName(id) || '—') : self.$t('reports.noOwner'), t: by[id],
              count: D.list('rickshaws').filter(function (r) { return (r.owner_id || '') === id; }).length,
            };
          }).sort(function (a, b) { return b.t.net - a.t.net; });
        },
        periodLabel: function () {
          return this.range[0] === this.range[1] ? this.$d(this.range[0]) : this.$d(this.range[0]) + ' – ' + this.$d(this.range[1]);
        },
      },
      methods: {
        pdfDoc: function () {
          var self = this, t = this.$t.bind(this), T = this.t, S = this.sum, L = RM.state.lang;
          var m = function (v) { return U.money(v, L); }, n = function (v) { return U.num(v, L); };
          var staff = !RM.isOwnerRole();
          var summary = staff ? [
            { label: t('home.garageNet'), value: m(S.garageProfit), color: '#0f766e' }, { label: t('home.garageIncome'), value: m(T.charge), color: '#d97706' },
            { label: t('home.garageCost'), value: m(S.utility.total), color: '#dc2626' }, { label: t('home.collected'), value: m(T.deposit), color: '#2563eb' },
            { label: t('reports.rickshawCosts'), value: m(T.expense), color: '#dc2626' }, { label: t('home.ownersShare'), value: m(T.net), color: '#0f766e' },
          ] : [
            { label: t('entry.deposit'), value: m(T.deposit), color: '#2563eb' }, { label: t('entry.expense'), value: m(T.expense), color: '#dc2626' },
            { label: t('entry.charge'), value: m(T.charge), color: '#d97706' }, { label: t('entry.net'), value: m(T.net), color: '#0f766e' },
          ];
          if (staff && T.due) summary.push({ label: t('home.dueTotal'), value: m(T.due), color: '#d97706' });
          var money = function (x) { return [m(x.deposit), m(x.charge), m(x.expense), m(x.net)]; };
          var moneyCols = [{ h: t('entry.deposit'), w: 1.2, align: 'r' }, { h: t('pdf.charge'), w: 1, align: 'r' }, { h: t('entry.expense'), w: 1, align: 'r' }, { h: t('entry.net'), w: 1.2, align: 'r', bold: true }];
          var tables = [];
          var rk = Object.keys(S.byRickshaw).map(function (id) { return { id: id, x: S.byRickshaw[id], name: B.rickshawNumber(id) || '—' }; }).sort(function (a, b) { return U.natural(a.name, b.name); });
          if (rk.length) tables.push({ title: t('pdf.rickshawWise'), cols: [{ h: t('pdf.rickshaw'), w: 1.3 }, { h: t('pdf.days'), w: 0.7, align: 'r' }].concat(moneyCols),
            rows: rk.map(function (r) { return [r.name, n(r.x.count)].concat(money(r.x)); }), foot: [t('pdf.total'), n(T.count)].concat(money(T)) });
          if (staff && this.owners.length) tables.push({ title: t('pdf.ownerWise'), cols: [{ h: t('pdf.owner'), w: 1.5 }, { h: t('pdf.rickshaw'), w: 0.9, align: 'r' }].concat(moneyCols),
            rows: this.owners.map(function (o) { return [o.name, n(o.count)].concat(money(o.t)); }), foot: [t('pdf.total'), ''].concat(money(T)) });
          var dr = Object.keys(S.byDriver).map(function (id) { return { x: S.byDriver[id], name: id ? (B.driverName(id) || '—') : t('entry.noDriver') }; }).sort(function (a, b) { return b.x.deposit - a.x.deposit; });
          if (dr.length) tables.push({ title: t('pdf.driverWise'), cols: [{ h: t('pdf.driver'), w: 1.5 }, { h: t('pdf.days'), w: 0.7, align: 'r' }, { h: t('entry.deposit'), w: 1.2, align: 'r' }],
            rows: dr.map(function (d) { return [d.name, n(d.x.count), m(d.x.deposit)]; }) });
          var et = Object.keys(S.expenseTypes).sort(function (a, b) { return S.expenseTypes[b] - S.expenseTypes[a]; });
          if (et.length) tables.push({ title: t('pdf.expenseTypes'), cols: [{ h: t('pdf.category'), w: 2 }, { h: t('entry.expense'), w: 1, align: 'r' }],
            rows: et.map(function (k) { return [t('exp.' + k), m(S.expenseTypes[k])]; }) });
          var ut = Object.keys(S.utility.byCategory).sort(function (a, b) { return S.utility.byCategory[b] - S.utility.byCategory[a]; });
          if (staff && ut.length) tables.push({ title: t('pdf.garageCosts'), cols: [{ h: t('pdf.category'), w: 2 }, { h: t('exp.amount'), w: 1, align: 'r' }],
            rows: ut.map(function (k) { return [t('cat.' + k), m(S.utility.byCategory[k])]; }), foot: [t('pdf.total'), m(S.utility.total)] });
          return { title: t('pdf.report'), file: 'report', subtitle: this.periodLabel, summary: summary, tables: tables };
        },
        share: function (o) {
          var m = this.$m.bind(this), t = o.t;
          var lines = [
            RM.state.session.garage.name + ' — ' + o.name,
            this.periodLabel,
            this.$t('entry.deposit') + ': ' + m(t.deposit),
            this.$t('entry.expense') + ': ' + m(t.expense),
            this.$t('entry.charge') + ': ' + m(t.charge),
            this.$t('entry.net') + ': ' + m(t.net),
          ];
          RM.shareText(lines.join('\n'));
        },
      },
      template: '<div class="page">' +
        '<period-bar v-model:period="f.period" v-model:from="f.from" v-model:to="f.to" :keys="[\'today\', \'week\', \'month\', \'lastmonth\', \'30\', \'year\', \'custom\']"/>' +
        '<p class="muted period-lbl">{{ periodLabel }}</p>' +
        '<div class="pdf-row"><pdf-btn :build="pdfDoc"/></div>' +
        '<div class="seg-scroll tabs"><button v-for="k in tabKeys" :key="k" class="seg" :class="{on: f.tab === k}" @click="f.tab = k">{{ $t(\'reports.tab_\' + k) }}</button></div>' +

        '<template v-if="f.tab === \'overview\'">' +
        '<template v-if="!$isOwner()">' +
        '<div class="kpis">' +
        '<div class="kpi net wide"><span>{{ $t(\'home.garageNet\') }}</span><b :class="{neg: sum.garageProfit < 0}">{{ $m(sum.garageProfit) }}</b></div>' +
        '<div class="kpi chg"><span>{{ $t(\'home.garageIncome\') }}</span><b>{{ $m(t.charge) }}</b></div>' +
        '<div class="kpi exp"><span>{{ $t(\'home.garageCost\') }}</span><b>{{ $m(sum.utility.total) }}</b></div></div>' +

        '<div class="card"><h4>{{ $t(\'reports.garageChart\') }}</h4>' +
        '<bar-chart v-if="sum.series.length > 1 && (t.count || sum.utility.total)" :labels="chartLabels" :series="garageSeries" :tips="chartTips"/>' +
        '<p v-else class="muted center-t">{{ (t.count || sum.utility.total) ? $t(\'reports.needMoreDays\') : $t(\'reports.noData\') }}</p></div>' +
        '<div v-if="utilDonut.length" class="card"><h4>{{ $t(\'reports.utility\') }}</h4><donut :items="utilDonut" :center="$m(sum.utility.total)" :sub="$t(\'exp.total\')"/></div>' +

        '<div class="card collect-card"><h4>{{ $t(\'reports.collections\') }}</h4><p class="muted small">{{ $t(\'home.collectedNote\') }}</p>' +
        '<div class="pl"><span>{{ $t(\'home.collected\') }}</span><b class="c-dep">{{ $m(t.deposit) }}</b></div>' +
        '<div class="pl"><span>{{ $t(\'reports.rickshawCosts\') }}</span><b class="c-exp">− {{ $m(t.expense) }}</b></div>' +
        '<div class="pl"><span>{{ $t(\'entry.charge\') }}</span><b class="c-chg">− {{ $m(t.charge) }}</b></div>' +
        '<div class="pl total"><span>{{ $t(\'home.ownersShare\') }}</span><b :class="{neg: t.net < 0}">{{ $m(t.net) }}</b></div>' +
        '<div v-if="t.due" class="pl"><span>{{ $t(\'home.dueTotal\') }}</span><b class="c-chg">{{ $m(t.due) }}</b></div>' +
        '<bar-chart v-if="sum.series.length > 1 && t.count" :labels="chartLabels" :series="depositSeries" :tips="chartTips"/></div>' +
        '</template>' +

        '<div v-if="$isOwner()" class="kpis">' +
        '<div class="kpi dep"><span>{{ $t(\'entry.deposit\') }}</span><b>{{ $m(t.deposit) }}</b></div>' +
        '<div class="kpi exp"><span>{{ $t(\'entry.expense\') }}</span><b>{{ $m(t.expense) }}</b></div>' +
        '<div class="kpi chg"><span>{{ $t(\'entry.charge\') }}</span><b>{{ $m(t.charge) }}</b></div>' +
        '<div class="kpi net"><span>{{ $t(\'entry.net\') }}</span><b :class="{neg: t.net < 0}">{{ $m(t.net) }}</b></div></div>' +

        '<div v-if="$isOwner()" class="card"><h4>{{ sum.monthly ? $t(\'reports.perMonth\') : $t(\'reports.perDay\') }}</h4>' +
        '<bar-chart v-if="sum.series.length > 1 && t.count" :labels="chartLabels" :series="chartSeries" :tips="chartTips"/>' +
        '<p v-else class="muted center-t">{{ t.count ? $t(\'reports.needMoreDays\') : $t(\'reports.noData\') }}</p></div>' +

        '<div v-if="expenseDonut.length" class="card"><h4>{{ $t(\'reports.expenseTypes\') }}</h4><donut :items="expenseDonut" :center="$m(t.expense)" :sub="$t(\'entry.expense\')"/></div>' +
        '</template>' +

        '<template v-if="f.tab === \'rickshaws\'"><div class="card"><h4>{{ $t(\'reports.netByRickshaw\') }}</h4>' +
        '<hbars v-if="rickshawBars.length" :items="rickshawBars"/><p v-else class="muted center-t">{{ $t(\'reports.noData\') }}</p></div></template>' +

        '<template v-if="f.tab === \'drivers\'"><div class="card"><h4>{{ $t(\'reports.depositByDriver\') }}</h4>' +
        '<hbars v-if="driverBars.length" :items="driverBars" color="var(--c-dep)"/><p v-else class="muted center-t">{{ $t(\'reports.noData\') }}</p></div></template>' +

        '<template v-if="f.tab === \'owners\'">' +
        '<p v-if="!owners.length" class="muted center-t">{{ $t(\'reports.noData\') }}</p>' +
        '<div v-for="o in owners" :key="o.id" class="card owner-card"><div class="oc-head"><div><b>{{ o.name }}</b><small class="muted">{{ $n(o.count) }} {{ $t(\'setup.rickshawsCount\') }}</small></div>' +
        '<button class="pill-btn" @click="share(o)"><ic name="phone" :size="14"/> {{ $t(\'reports.share\') }}</button></div>' +
        '<div class="pl"><span>{{ $t(\'entry.deposit\') }}</span><b class="c-dep">{{ $m(o.t.deposit) }}</b></div>' +
        '<div class="pl"><span>{{ $t(\'entry.expense\') }}</span><b class="c-exp">− {{ $m(o.t.expense) }}</b></div>' +
        '<div class="pl"><span>{{ $t(\'entry.charge\') }}</span><b class="c-chg">− {{ $m(o.t.charge) }}</b></div>' +
        '<div class="pl total"><span>{{ $t(\'reports.ownerShare\') }}</span><b :class="{neg: o.t.net < 0}">{{ $m(o.t.net) }}</b></div></div></template>' +
        '</div>',
    });
  });
})();
