// Money handed over to rickshaw owners. Either side writes a payment down (a date range, one rickshaw or all),
// the other side acknowledges it, and the covered days then show a ✓ in the ledger.
(function () {
  var RM = window.RM;
  var U = RM.util, D = RM.data, B = RM.biz;

  RM.state.settleFilter = { period: 'all', from: U.monthStart(U.today()), to: U.today(), owner: '', tab: 'payments', show: 'all' };

  function user() { return RM.state.session.user; }
  function ownerRow(id) { return id ? D.get('owners', id) : null; }
  function isSelf(id) { var o = ownerRow(id); return !!(o && o.is_self); }

  /** May the current view change what was written (not just acknowledge it)? */
  function isCreator(s) {
    if (!s) return true;
    return s.by === RM.mySide() || (user().role === 'admin' && isSelf(s.owner_id));
  }

  RM.installers.push(function (app) {
    /** ✓ received / ⏳ waiting mark for one day's entry. */
    app.component('settle-mark', {
      props: { entry: Object },
      computed: { st: function () { return B.settleState(this.entry); } },
      template: '<span v-if="st" class="sbadge" :class="st"><ic :name="st === \'ok\' ? \'check\' : \'clock\'" :size="11"/> {{ $t(st === \'ok\' ? \'settle.gotShort\' : \'settle.waitShort\') }}</span>',
    });

    /** Write down, look at, acknowledge or delete one payment. */
    app.component('settle-sheet', {
      props: { item: Object, owner: String, rickshaw: String, day: String },
      emits: ['close'],
      data: function () {
        var it = this.item, today = U.today();
        var owner = it ? it.owner_id : (RM.isOwnerRole() ? (RM.myOwnerId() || '') : (this.owner || ''));
        var from = it ? it.from_date : (this.day || this.nextFrom(owner));
        return {
          touched: !!it, err: '', withBefore: it ? this.hadBefore(it) : true,
          f: {
            owner_id: owner, rickshaw_id: it ? (it.rickshaw_id || '') : (this.rickshaw || ''),
            from_date: from, to_date: it ? it.to_date : (this.day || today),
            paid_date: it ? it.paid_date : today, amount: it ? it.amount : '', note: it ? (it.note || '') : '',
          },
        };
      },
      computed: {
        mine: function () { return isCreator(this.item); },
        /** Acknowledged by the other side: final, nobody may change or delete it (an admin's own owner row has no other side). */
        locked: function () { var s = this.item; return !!s && !!s.confirmed && !isSelf(s.owner_id); },
        editable: function () { return RM.can('settlements', this.item ? 'update' : 'create') && this.mine && !this.locked; },
        self: function () { return isSelf(this.f.owner_id); },
        canAck: function () {
          var s = this.item;
          return !!s && !this.mine && !s.confirmed && RM.can('settlements', 'update') && !isSelf(s.owner_id);
        },
        canDelete: function () {
          var s = this.item;
          return !!s && !this.locked && RM.can('settlements', 'delete') && (user().role === 'admin' || this.mine);
        },
        owners: function () { return D.list('owners').slice().sort(function (a, b) { return U.natural(a.name, b.name); }); },
        rickshaws: function () {
          var o = this.f.owner_id;
          return D.list('rickshaws').filter(function (r) { return r.owner_id === o; }).sort(function (a, b) { return U.natural(a.number, b.number); });
        },
        /** Unsettled days inside the chosen dates. */
        inRangeList: function () {
          var f = this.f;
          if (!f.owner_id || !f.from_date || !f.to_date || f.from_date > f.to_date) return [];
          return B.unsettled(f.owner_id, f.rickshaw_id, f.from_date, f.to_date, this.item && this.item.id);
        },
        suggest: function () { return { net: B.sumNet(this.inRangeList), days: this.inRangeList.length }; },
        /** Earlier days still unsettled: entries given after an earlier payment, or never settled. */
        beforeList: function () {
          var f = this.f;
          if (!f.owner_id || !f.from_date) return [];
          return B.unsettledBefore(f.owner_id, f.rickshaw_id, f.from_date, this.item && this.item.id);
        },
        beforeNet: function () { return B.sumNet(this.beforeList); },
        ids: function () { return this.inRangeList.concat(this.withBefore ? this.beforeList : []).map(function (e) { return e.id; }); },
        suggestTotal: function () { return this.suggest.net + (this.withBefore ? this.beforeNet : 0); },
        status: function () {
          var s = this.item;
          if (!s) return '';
          if (s.confirmed) return 'ok';
          return 'pending';
        },
      },
      mounted: function () { this.autofill(); },
      watch: {
        'f.owner_id': function () {
          if (!this.rickshaws.some(function (r) { return r.id === this.f.rickshaw_id; }, this)) this.f.rickshaw_id = '';
          if (!this.item && !this.day) this.f.from_date = this.nextFrom(this.f.owner_id);
          this.autofill();
        },
        withBefore: 'autofill', 'f.rickshaw_id': 'autofill', 'f.from_date': 'autofill', 'f.to_date': 'autofill',
      },
      methods: {
        hadBefore: function (it) {
          var from = it.from_date;
          return (it.entry_ids || []).some(function (id) { var e = D.get('entries', id); return e && e.entry_date < from; });
        },
        /** The day after this owner's last payment, so the next one continues where the last stopped. */
        nextFrom: function (ownerId) {
          var today = U.today(), last = '';
          D.list('settlements').forEach(function (s) { if (s.owner_id === ownerId && s.to_date > last) last = s.to_date; });
          var d = last ? U.addDays(last, 1) : U.monthStart(today);
          return d > today ? U.monthStart(today) : d;
        },
        autofill: function () {
          if (this.touched || this.item) return;
          this.f.amount = this.suggestTotal > 0 ? Math.round(this.suggestTotal * 100) / 100 : '';
        },
        useSuggest: function () { this.f.amount = Math.round(this.suggestTotal * 100) / 100; this.touched = true; },
        ownerName: function (id) { return B.ownerName(id) || '—'; },
        save: function () {
          var f = this.f, amount = U.numOrNull(f.amount);
          if (!f.owner_id || !f.from_date || !f.to_date || !f.paid_date || amount === null || amount <= 0) { this.err = this.$t('common.required'); return; }
          if (f.from_date > f.to_date) { this.err = this.$t('settle.badRange'); return; }
          var self = isSelf(f.owner_id), it = this.item;
          var row = {
            owner_id: f.owner_id, rickshaw_id: f.rickshaw_id || null, from_date: f.from_date, to_date: f.to_date,
            paid_date: f.paid_date, amount: amount, note: (f.note || '').trim() || null,
            by: it ? it.by : RM.mySide(), confirmed: self, ack_name: self ? user().name : null,
            entry_ids: this.ids,
          };
          var same = it && ['owner_id', 'rickshaw_id', 'from_date', 'to_date', 'paid_date', 'amount'].every(function (k) { return (it[k] || null) === (row[k] || null); });
          if (same) { row.confirmed = it.confirmed; row.ack_name = it.ack_name; row.entry_ids = it.entry_ids; } // only the note changed
          if (it) row.id = it.id;
          D.save('settlements', row);
          RM.toast(this.$t('common.saved'), 'ok');
          this.$emit('close');
        },
        ack: function (on) {
          var self = this, s = this.item;
          RM.confirm(this.$t(on ? 'settle.confirmAsk' : 'settle.unconfirmAsk'), { ok: this.$t(on ? 'settle.confirm' : 'settle.unconfirm') }).then(function (ok) {
            if (!ok) return;
            D.save('settlements', { id: s.id, confirmed: on, ack_name: on ? user().name : null });
            RM.toast(self.$t('common.saved'), 'ok');
            self.$emit('close');
          });
        },
        remove: function () {
          var self = this, id = this.item.id;
          RM.confirm(this.$t('settle.deleteAsk'), { danger: true, ok: this.$t('common.delete') }).then(function (ok) {
            if (!ok) return;
            D.remove('settlements', id);
            RM.toast(self.$t('common.deleted'));
            self.$emit('close');
          });
        },
      },
      template: '<sheet :title="item ? $t(\'settle.view\') : $t(\'settle.new\')" @close="$emit(\'close\')"><form @submit.prevent="save">' +
        '<div v-if="item" class="ev-top"><span class="sbadge" :class="status">' +
        '{{ status === \'ok\' ? $t(\'settle.confirmed\') : (item.by === \'garage\' ? $t(\'settle.waitOwner\') : $t(\'settle.waitGarage\')) }}</span>' +
        '<small class="muted">{{ item.by === \'garage\' ? $t(\'settle.byGarage\') : $t(\'settle.byOwner\') }}</small></div>' +
        '<p v-if="item && item.confirmed && item.ack_name" class="muted small">{{ $t(\'settle.confirmedBy\', { n: item.ack_name }) }}</p>' +

        '<fld v-if="!$isOwner()" :label="$t(\'settle.owner\')" req><select v-model="f.owner_id" :disabled="!editable || !!item" required>' +
        '<option value="" disabled>—</option><option v-for="o in owners" :key="o.id" :value="o.id">{{ o.name }}</option></select></fld>' +
        '<fld :label="$t(\'settle.rickshaw\')"><select v-model="f.rickshaw_id" :disabled="!editable"><option value="">{{ $t(\'settle.allRickshaws\') }}</option>' +
        '<option v-for="r in rickshaws" :key="r.id" :value="r.id">{{ r.number }}</option></select></fld>' +
        '<div class="row2"><fld :label="$t(\'settle.from\')" req><input type="date" v-model="f.from_date" :max="f.to_date" :disabled="!editable" required></fld>' +
        '<fld :label="$t(\'settle.to\')" req><input type="date" v-model="f.to_date" :min="f.from_date" :disabled="!editable" required></fld></div>' +
        '<div class="row2"><fld :label="$t(\'settle.paidDate\')" req><input type="date" v-model="f.paid_date" :disabled="!editable" required></fld>' +
        '<fld :label="$t(\'settle.amount\')" req><input type="number" inputmode="decimal" step="any" min="0" v-model="f.amount" @input="touched = true" :disabled="!editable" required></fld></div>' +
        '<p v-if="editable" class="suggest-line"><span class="muted">{{ $t(\'settle.suggest\') }}:</span> ' +
        '<template v-if="suggest.days"><b>{{ $m(suggest.net) }}</b> <span class="muted">({{ $n(suggest.days) }} {{ $t(\'reports.days\') }})</span> ' +
        '<button type="button" class="pill-btn" @click="useSuggest">{{ $t(\'settle.useSuggest\') }}</button></template>' +
        '<span v-else class="muted">{{ $t(\'settle.suggestNone\') }}</span></p>' +
        '<div v-if="editable && beforeList.length" class="before-box"><b>{{ $t(\'settle.beforeLine\') }}</b>' +
        '<span class="muted">{{ $n(beforeList.length) }} {{ $t(\'settle.beforeCount\') }} · <b class="c-due">{{ $m(beforeNet) }}</b></span>' +
        '<label class="adj-chk"><input type="checkbox" v-model="withBefore"> {{ $t(\'settle.beforeInclude\') }}</label></div>' +
        '<fld :label="$t(\'entry.note\')"><textarea rows="2" v-model="f.note" :disabled="!editable"></textarea></fld>' +

        '<p v-if="editable && !self" class="note"><ic name="info" :size="16"/> {{ $t(\'settle.hintOther\') }}</p>' +
        '<p v-else-if="editable && self" class="note"><ic name="info" :size="16"/> {{ $t(\'settle.hintSelf\') }}</p>' +
        '<p v-else-if="locked" class="note"><ic name="info" :size="16"/> {{ $t(\'settle.locked\') }}</p>' +
        '<p v-else-if="item && canAck" class="note"><ic name="info" :size="16"/> {{ $t(\'settle.readOnly\') }}</p>' +
        '<p v-if="err" class="form-err">{{ err }}</p>' +

        '<div class="sheet-actions">' +
        '<button v-if="canDelete" type="button" class="btn danger-o" @click="remove"><ic name="trash" :size="18"/> {{ $t(\'common.delete\') }}</button>' +
        '<button v-if="canAck && !item.confirmed" type="button" class="btn primary grow" @click="ack(true)"><ic name="check" :size="18"/> {{ $t(\'settle.confirm\') }}</button>' +
        '<button v-if="editable" class="btn primary grow" type="submit"><ic name="check" :size="18"/> {{ $t(\'common.save\') }}</button>' +
        '</div></form></sheet>',
    });

    app.component('page-settle', {
      data: function () { return { sheet: null, limit: 300 }; },
      computed: {
        f: function () { return RM.state.settleFilter; },
        staff: function () { return !RM.isOwnerRole(); },
        range: function () { return RM.periodRange(this.f.period, this.f.from, this.f.to); },
        owners: function () { return D.list('owners').slice().sort(function (a, b) { return U.natural(a.name, b.name); }); },
        ownerKey: function () { return this.staff ? this.f.owner : ''; },
        /** Entries given on days an earlier payment already covers: they have no tick and wait for the next payment. */
        late: function () {
          var self = this, ids = this.staff ? (this.f.owner ? [this.f.owner] : D.list('owners').map(function (o) { return o.id; })) : [RM.myOwnerId()];
          return ids.filter(Boolean).map(function (id) { var l = B.lateEntries(id); return { id: id, name: self.on(id), n: l.length, v: B.sumNet(l) }; }).filter(function (a) { return a.n; });
        },
        canWrite: function () { return RM.can('settlements', 'create'); },
        noOwner: function () { return !this.staff && !RM.myOwnerId(); },

        days: function () {
          var r = this.range, ok = this.ownerKey, out = [];
          D.list('entries').forEach(function (e) {
            if (e.entry_date < r[0] || e.entry_date > r[1]) return;
            if (ok && B.entryOwner(e) !== ok) return;
            var n = B.net(e);
            if (!B.num(e.deposit) && n === 0) return;
            out.push({ e: e, net: n, st: B.settleState(e) });
          });
          return out;
        },
        sums: function () {
          var s = { net: 0, ok: 0, wait: 0, no: 0 };
          this.days.forEach(function (d) { s.net += d.net; if (d.st === 'ok') s.ok += d.net; else if (d.st === 'pending') s.wait += d.net; else s.no += d.net; });
          return s;
        },
        payments: function () {
          var r = this.range, ok = this.ownerKey;
          return D.list('settlements').filter(function (s) {
            return s.from_date <= r[1] && s.to_date >= r[0] && (!ok || s.owner_id === ok);
          }).sort(function (a, b) { return b.paid_date.localeCompare(a.paid_date) || b.updated_at - a.updated_at; });
        },
        paidSums: function () {
          var s = { ok: 0, wait: 0 };
          this.payments.forEach(function (p) { if (p.confirmed) s.ok += B.num(p.amount); else s.wait += B.num(p.amount); });
          return s;
        },
        needMe: function () {
          return D.list('settlements').filter(function (s) { return !s.confirmed && !isCreator(s) && !isSelf(s.owner_id); });
        },
        shownDays: function () {
          var show = this.f.show;
          var list = this.days.filter(function (d) { return show === 'all' || (show === 'ok' && d.st === 'ok') || (show === 'wait' && d.st === 'pending') || (show === 'no' && !d.st); });
          list.sort(function (a, b) { return b.e.entry_date.localeCompare(a.e.entry_date) || U.natural(B.rickshawNumber(a.e.rickshaw_id), B.rickshawNumber(b.e.rickshaw_id)); });
          return list;
        },
        groups: function () {
          var by = {}, order = [];
          this.shownDays.slice(0, this.limit).forEach(function (d) {
            var k = d.e.entry_date;
            if (!by[k]) { by[k] = { date: k, items: [] }; order.push(k); }
            by[k].items.push(d);
          });
          return order.map(function (k) { return by[k]; });
        },
        showOpts: function () {
          var t = this.$t.bind(this);
          return [{ v: 'all', l: t('settle.f_all') }, { v: 'ok', l: t('settle.f_ok') }, { v: 'wait', l: t('settle.f_wait') }, { v: 'no', l: t('settle.f_no') }];
        },
        tabs: function () { return [{ v: 'payments', l: this.$t('settle.tabPayments') }, { v: 'days', l: this.$t('settle.tabDays') }]; },
      },
      methods: {
        rn: function (id) { return B.rickshawNumber(id) || '—'; },
        on: function (id) { return B.ownerName(id) || '—'; },
        ownerOf: B.entryOwner,
        rangeText: function (s) {
          var same = s.from_date === s.to_date;
          return (same ? this.$d(s.from_date, 'short') : this.$d(s.from_date, 'short') + ' – ' + this.$d(s.to_date, 'short')) + ' · ' + (s.rickshaw_id ? this.rn(s.rickshaw_id) : this.$t('settle.allRickshaws'));
        },
        canAckRow: function (s) { return !s.confirmed && !isCreator(s) && !isSelf(s.owner_id) && RM.can('settlements', 'update'); },
        ackNow: function (s) {
          var self = this;
          RM.confirm(this.$t('settle.confirmAsk') + '\n' + this.$m(s.amount) + ' · ' + this.rangeText(s), { ok: this.$t('settle.confirm') }).then(function (ok) {
            if (!ok) return;
            D.save('settlements', { id: s.id, confirmed: true, ack_name: user().name });
            RM.toast(self.$t('common.saved'), 'ok');
          });
        },
        openDay: function (d) {
          var s = B.settlementFor(d.e);
          if (s) { this.sheet = { item: s }; return; }
          if (this.canWrite) this.sheet = { owner: B.entryOwner(d.e), rickshaw: d.e.rickshaw_id, day: d.e.entry_date };
        },
        pdfDoc: function () {
          var self = this, t = this.$t.bind(this), L = RM.state.lang, S = this.sums, r = this.range, staff = this.staff;
          var m = function (v) { return U.money(v, L); };
          var notes = [];
          if (staff && this.f.owner) notes.push(t('settle.owner') + ': ' + this.on(this.f.owner));
          var tables = [];
          if (this.payments.length) tables.push({
            title: t('settle.tabPayments'),
            cols: [{ h: t('settle.paidDate'), w: 1.1 }].concat(staff ? [{ h: t('settle.owner'), w: 1.4, bold: true }] : [], [{ h: t('pdf.period'), w: 1.8 }, { h: t('settle.amount'), w: 1.1, align: 'r' }, { h: t('pdf.status'), w: 1.3 }]),
            rows: this.payments.map(function (s) {
              var same = s.from_date === s.to_date;
              var when = (same ? U.date(s.from_date, L, 'short') : U.date(s.from_date, L, 'short') + ' – ' + U.date(s.to_date, L, 'short')) + ' · ' + (s.rickshaw_id ? self.rn(s.rickshaw_id) : t('settle.allRickshaws'));
              var row = [U.date(s.paid_date, L, 'short')].concat(staff ? [self.on(s.owner_id)] : [], [when, m(s.amount), s.confirmed ? '✓ ' + t('settle.confirmed') : t('settle.waitShort')]);
              return row;
            }),
            foot: [t('pdf.total'), ''].concat(staff ? [''] : [], [m(this.payments.reduce(function (a, s) { return a + B.num(s.amount); }, 0)), '']).slice(0, staff ? 5 : 4),
          });
          if (this.f.tab === 'days' && this.shownDays.length) tables.push({
            title: t('settle.tabDays'),
            cols: [{ h: t('pdf.date'), w: 1.2 }, { h: t('pdf.rickshaw'), w: 1 }].concat(staff ? [{ h: t('settle.owner'), w: 1.4 }] : [], [{ h: t('entry.net'), w: 1.1, align: 'r', bold: true }, { h: t('pdf.status'), w: 1.1 }]),
            rows: this.shownDays.map(function (d) {
              return [U.date(d.e.entry_date, L, 'short'), self.rn(d.e.rickshaw_id)].concat(staff ? [self.on(B.entryOwner(d.e))] : [], [m(d.net), d.st === 'ok' ? '✓ ' + t('settle.gotShort') : d.st ? t('settle.waitShort') : t('settle.dayNo')]);
            }),
          });
          return {
            title: t('pdf.settle'), file: 'taka_lenden', subtitle: this.f.period === 'all' ? t('period.all') : r[0] === r[1] ? U.date(r[0], L, 'long') : U.date(r[0], L) + ' – ' + U.date(r[1], L), notes: notes,
            summary: [{ label: t('settle.net'), value: m(S.net), color: '#0f766e' }, { label: t('settle.received'), value: m(S.ok), color: '#2563eb' },
              { label: t('settle.waiting'), value: m(S.wait), color: '#d97706' }, { label: t('settle.unpaid'), value: m(S.no), color: '#dc2626' }],
            tables: tables,
          };
        },
        newPayment: function () { this.sheet = { owner: this.ownerKey || (RM.isOwnerRole() ? RM.myOwnerId() : '') }; },
      },
      template: '<div class="page">' +
        '<p v-if="noOwner" class="note warn"><ic name="alert" :size="16"/> {{ $t(\'settle.noOwner\') }}</p>' +
        '<period-bar v-model:period="f.period" v-model:from="f.from" v-model:to="f.to" :keys="[\'all\', \'today\', \'week\', \'month\', \'lastmonth\', \'year\', \'custom\']"/>' +
        '<fld v-if="staff" :label="$t(\'settle.owner\')"><select v-model="f.owner"><option value="">{{ $t(\'settle.allOwners\') }}</option>' +
        '<option v-for="o in owners" :key="o.id" :value="o.id">{{ o.name }}</option></select></fld>' +

        '<div class="sum-strip">' +
        '<div><span>{{ $t(\'settle.net\') }}</span><b class="c-net">{{ $m(sums.net) }}</b></div>' +
        '<div><span>{{ $t(\'settle.received\') }}</span><b class="c-dep">{{ $m(sums.ok) }}</b></div>' +
        '<div><span>{{ $t(\'settle.waiting\') }}</span><b class="c-due">{{ $m(sums.wait) }}</b></div>' +
        '<div><span>{{ $t(\'settle.unpaid\') }}</span><b class="c-exp">{{ $m(sums.no) }}</b></div></div>' +
        '<p v-if="paidSums.ok || paidSums.wait" class="muted small paid-line">{{ $t(\'settle.tabPayments\') }}: <b>{{ $m(paidSums.ok) }}</b> {{ $t(\'settle.confirmed\') }}<template v-if="paidSums.wait"> · <b>{{ $m(paidSums.wait) }}</b> {{ $t(\'settle.waiting\') }}</template></p>' +
        '<p v-if="late.length" class="note warn"><ic name="alert" :size="16"/><span>{{ $t(\'settle.lateNote\') }}: <b v-for="(a, i) in late" :key="a.id"><template v-if="i">, </template><template v-if="staff">{{ a.name }}: </template>{{ $n(a.n) }} {{ $t(\'settle.beforeCount\') }} · {{ $m(a.v) }}</b> — {{ $t(\'settle.lateNext\') }}</span></p>' +
        '<p v-if="needMe.length" class="note warn"><ic name="alert" :size="16"/> {{ $t(\'settle.needMe\') }}: {{ $n(needMe.length) }}</p>' +

        '<div class="pdf-row"><pdf-btn :build="pdfDoc"/></div>' +
        '<div class="seg-scroll tabs"><button v-for="t in tabs" :key="t.v" class="seg" :class="{on: f.tab === t.v}" @click="f.tab = t.v">{{ t.l }}</button></div>' +

        '<template v-if="f.tab === \'payments\'">' +
        '<empty v-if="!payments.length" icon="wallet" :text="$t(\'settle.none\')"/>' +
        '<div v-for="s in payments" :key="s.id" class="row-card" @click="sheet = { item: s }">' +
        '<div class="rc-main"><b v-if="staff">{{ on(s.owner_id) }}</b><b v-else>{{ rangeText(s) }}</b>' +
        '<span v-if="staff" class="muted">{{ rangeText(s) }}</span>' +
        '<small class="muted">{{ $t(\'settle.paidOn\') }} {{ $d(s.paid_date) }} · {{ s.by === \'garage\' ? $t(\'settle.byGarage\') : $t(\'settle.byOwner\') }}</small>' +
        '<button v-if="canAckRow(s)" class="pill-btn ack-btn" @click.stop="ackNow(s)"><ic name="check" :size="14"/> {{ $t(\'settle.ackShort\') }}</button></div>' +
        '<div class="rc-side"><b class="c-dep">{{ $m(s.amount) }}</b>' +
        '<small class="sbadge" :class="s.confirmed ? \'ok\' : \'pending\'"><ic :name="s.confirmed ? \'check\' : \'clock\'" :size="11"/> {{ s.confirmed ? $t(\'settle.confirmed\') : (s.by === \'garage\' ? $t(\'settle.waitOwner\') : $t(\'settle.waitGarage\')) }}</small></div></div>' +
        '</template>' +

        '<template v-else>' +
        '<div class="seg-scroll"><button v-for="o in showOpts" :key="o.v" class="seg" :class="{on: f.show === o.v}" @click="f.show = o.v">{{ o.l }}</button></div>' +
        '<empty v-if="!shownDays.length" icon="calendar" :text="$t(\'settle.noDays\')"/>' +
        '<section v-for="g in groups" :key="g.date" class="day-group"><header><b>{{ $d(g.date, \'long\') }}</b></header>' +
        '<div v-for="d in g.items" :key="d.e.id" class="row-card" @click="openDay(d)">' +
        '<div class="rc-main"><b>{{ rn(d.e.rickshaw_id) }}</b><span v-if="staff" class="muted">{{ on(ownerOf(d.e)) }}</span></div>' +
        '<div class="rc-side"><b :class="{neg: d.net < 0}">{{ $m(d.net) }}</b>' +
        '<small v-if="d.st" class="sbadge" :class="d.st"><ic :name="d.st === \'ok\' ? \'check\' : \'clock\'" :size="11"/> {{ $t(d.st === \'ok\' ? \'settle.gotShort\' : \'settle.waitShort\') }}</small>' +
        '<small v-else class="sbadge none">{{ $t(\'settle.dayNo\') }}</small></div></div></section>' +
        '<button v-if="shownDays.length > limit" class="btn soft block" @click="limit += 300">{{ $t(\'logs.more\') }}</button>' +
        '</template>' +

        '<button v-if="canWrite && !noOwner" class="fab" @click="newPayment" :aria-label="$t(\'settle.new\')"><ic name="plus" :size="26"/></button>' +
        '<settle-sheet v-if="sheet" :item="sheet.item" :owner="sheet.owner" :rickshaw="sheet.rickshaw" :day="sheet.day" @close="sheet = null"/>' +
        '</div>',
    });
  });
})();
