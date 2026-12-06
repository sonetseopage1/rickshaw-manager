// Invoices from rickshaw owners. The OWNER picks a date range (one rickshaw or all) and raises an invoice for the day entries
// in it; the GARAGE sees it and pays; the OWNER confirms the money arrived. A confirmed invoice is final and its days get a tick.
(function () {
  var RM = window.RM;
  var U = RM.util, D = RM.data, B = RM.biz;

  RM.state.settleFilter = { period: 'all', from: U.monthStart(U.today()), to: U.today(), owner: '', tab: 'payments', show: 'all' };

  function user() { return RM.state.session.user; }
  function isSelf(id) { var o = id ? D.get('owners', id) : null; return !!(o && o.is_self); }
  /** invoice (waiting for the garage) -> paid (waiting for the owner) -> confirmed (final). */
  function stateOf(s) { return s.confirmed ? 'confirmed' : s.paid ? 'paid' : 'invoice'; }
  function ownerSide() { return RM.isOwnerRole(); }
  function garageSide() { return !RM.isOwnerRole() && RM.can('settlements', 'update'); }

  RM.installers.push(function (app) {
    /** ✓ received / ⏳ invoiced mark for one day's entry. */
    app.component('settle-mark', {
      props: { entry: Object },
      computed: { st: function () { return B.settleState(this.entry); } },
      template: '<span v-if="st" class="sbadge" :class="st"><ic :name="st === \'ok\' ? \'check\' : \'clock\'" :size="11"/> {{ $t(st === \'ok\' ? \'settle.gotShort\' : \'settle.waitShort\') }}</span>',
    });

    /** Raise / change an invoice (owner), or look at one, pay it (garage) or confirm receipt (owner). */
    app.component('settle-sheet', {
      props: { item: Object, owner: String, rickshaw: String, day: String },
      emits: ['close'],
      data: function () {
        var it = this.item, today = U.today();
        var owner = it ? it.owner_id : (ownerSide() ? (RM.myOwnerId() || '') : (this.owner || ''));
        return {
          err: '', showEntries: false, withBefore: it ? this.hadBefore(it) : true, withAdj: it ? !!it.adjust : true,
          pay: { date: today, note: '' },
          f: {
            owner_id: owner, rickshaw_id: it ? (it.rickshaw_id || '') : (this.rickshaw || ''),
            from_date: it ? it.from_date : (this.day || this.nextFrom(owner)), to_date: it ? it.to_date : (this.day || today),
            note: it ? (it.note || '') : '',
          },
        };
      },
      computed: {
        state: function () { return this.item ? stateOf(this.item) : ''; },
        self: function () { return isSelf(this.f.owner_id); },
        /** Owner side, before the garage has paid: the invoice can still be changed or withdrawn. */
        editing: function () {
          var s = this.item;
          if (!ownerSide() || !RM.can('settlements', s ? 'update' : 'create')) return false;
          return !s || (!s.paid && !s.confirmed) || isSelf(s.owner_id);
        },
        canPay: function () { return !!this.item && garageSide() && this.state === 'invoice' && !isSelf(this.item.owner_id); },
        canUnpay: function () { return !!this.item && garageSide() && this.state === 'paid'; },
        /** The owner may confirm as soon as the money is in hand, even if the garage has not marked it paid. */
        canConfirm: function () { return !!this.item && ownerSide() && RM.can('settlements', 'update') && !isSelf(this.item.owner_id) && (this.state === 'paid' || this.state === 'invoice'); },
        canDelete: function () {
          var s = this.item;
          if (!s || (s.confirmed && !isSelf(s.owner_id))) return false;
          if (!RM.can('settlements', 'delete')) return false;
          return user().role === 'admin' || (ownerSide() && !s.paid);
        },
        owners: function () { return D.list('owners').slice().sort(function (a, b) { return U.natural(a.name, b.name); }); },
        rickshaws: function () {
          var o = this.f.owner_id;
          return D.list('rickshaws').filter(function (r) { return r.owner_id === o; }).sort(function (a, b) { return U.natural(a.number, b.number); });
        },
        /** Days inside the chosen dates that no invoice bills yet. */
        inRangeList: function () {
          var f = this.f;
          if (!f.owner_id || !f.from_date || !f.to_date || f.from_date > f.to_date) return [];
          return B.unsettled(f.owner_id, f.rickshaw_id, f.from_date, f.to_date, this.item && this.item.id);
        },
        /** Earlier days still unbilled: entries given after an earlier invoice, or never billed. */
        beforeList: function () {
          var f = this.f;
          if (!f.owner_id || !f.from_date) return [];
          return B.unsettledBefore(f.owner_id, f.rickshaw_id, f.from_date, this.item && this.item.id);
        },
        beforeNet: function () { return B.sumNet(this.beforeList); },
        billed: function () { return this.inRangeList.concat(this.withBefore ? this.beforeList : []); },
        /** Difference left by an invoice written by the older app, still owed (+) or overpaid (-). */
        adj: function () { return this.f.owner_id ? B.legacyDiff(this.f.owner_id, this.item && this.item.id) : 0; },
        adjUsed: function () { return this.withAdj ? this.adj : 0; },
        total: function () { return Math.round((B.sumNet(this.billed) + this.adjUsed) * 100) / 100; },
        /** The entries of the invoice being looked at. */
        listed: function () {
          var s = this.item;
          if (!s) return [];
          return (s.entry_ids || []).map(function (id) { return D.get('entries', id); }).filter(Boolean)
            .sort(function (a, b) { return a.entry_date.localeCompare(b.entry_date) || U.natural(B.rickshawNumber(a.rickshaw_id), B.rickshawNumber(b.rickshaw_id)); });
        },
        hint: function () {
          if (this.editing) return this.self ? 'settle.hintSelf' : 'settle.hintInvoice';
          return this.state ? 'settle.stHint_' + this.state + '_' + (ownerSide() ? 'owner' : 'garage') : '';
        },
      },
      watch: {
        'f.owner_id': function () {
          if (!this.rickshaws.some(function (r) { return r.id === this.f.rickshaw_id; }, this)) this.f.rickshaw_id = '';
          if (!this.item && !this.day) this.f.from_date = this.nextFrom(this.f.owner_id);
        },
      },
      methods: {
        hadBefore: function (it) {
          var from = it.from_date;
          return (it.entry_ids || []).some(function (id) { var e = D.get('entries', id); return e && e.entry_date < from; });
        },
        /** The day after this owner's last invoice, so the next one continues where the last stopped. */
        nextFrom: function (ownerId) {
          var today = U.today(), last = '';
          D.list('settlements').forEach(function (s) { if (s.owner_id === ownerId && s.to_date > last) last = s.to_date; });
          var d = last ? U.addDays(last, 1) : U.monthStart(today);
          return d > today ? U.monthStart(today) : d;
        },
        on: function (id) { return B.ownerName(id) || '—'; },
        rn: function (id) { return B.rickshawNumber(id) || '—'; },
        net: function (e) { return B.net(e); },
        save: function () {
          var f = this.f, it = this.item;
          if (!f.owner_id || !f.from_date || !f.to_date) { this.err = this.$t('common.required'); return; }
          if (f.from_date > f.to_date) { this.err = this.$t('settle.badRange'); return; }
          if ((!this.billed.length && !this.adjUsed) || this.total <= 0) { this.err = this.$t('settle.nothing'); return; }
          var self = isSelf(f.owner_id), today = U.today();
          var row = {
            owner_id: f.owner_id, rickshaw_id: f.rickshaw_id || null, from_date: f.from_date, to_date: f.to_date,
            amount: this.total, adjust: this.adjUsed || null, note: (f.note || '').trim() || null, by: 'owner',
            entry_ids: this.billed.map(function (e) { return e.id; }),
          };
          if (!it) Object.assign(row, { paid: self, paid_by: self ? user().name : null, paid_date: self ? today : null, confirmed: self, ack_name: self ? user().name : null });
          if (it) row.id = it.id;
          D.save('settlements', row);
          RM.toast(this.$t('common.saved'), 'ok');
          this.$emit('close');
        },
        doPay: function () {
          var self = this, s = this.item;
          RM.confirm(this.$t('settle.payAsk', { a: this.$m(s.amount) }), { ok: this.$t('settle.pay') }).then(function (ok) {
            if (!ok) return;
            D.save('settlements', { id: s.id, paid: true, paid_by: user().name, paid_date: self.pay.date || U.today(), pay_note: (self.pay.note || '').trim() || null });
            RM.toast(self.$t('common.saved'), 'ok');
            self.$emit('close');
          });
        },
        doUnpay: function () {
          var self = this, s = this.item;
          RM.confirm(this.$t('settle.unpayAsk'), { ok: this.$t('settle.unpay') }).then(function (ok) {
            if (!ok) return;
            D.save('settlements', { id: s.id, paid: false, paid_by: null, paid_date: null, pay_note: null });
            RM.toast(self.$t('common.saved'), 'ok');
            self.$emit('close');
          });
        },
        doConfirm: function () {
          var self = this, s = this.item;
          RM.confirm(this.$t('settle.confirmAsk', { a: this.$m(s.amount) }), { ok: this.$t('settle.gotMoney') }).then(function (ok) {
            if (!ok) return;
            D.save('settlements', { id: s.id, confirmed: true, ack_name: user().name, paid: true, paid_date: s.paid_date || U.today() });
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
      template: '<sheet :title="item ? (editing ? $t(\'settle.edit\') : $t(\'settle.view\')) : $t(\'settle.new\')" @close="$emit(\'close\')"><form @submit.prevent="save">' +
        '<div v-if="item" class="ev-top"><span class="sbadge" :class="state === \'confirmed\' ? \'ok\' : state === \'paid\' ? \'paid\' : \'pending\'">{{ $t(\'settle.st_\' + state) }}</span></div>' +
        '<p v-if="item && item.confirmed && item.ack_name" class="muted small">{{ $t(\'settle.confirmedBy\', { n: item.ack_name }) }}</p>' +

        '<template v-if="editing">' +
        '<fld v-if="!$isOwner()" :label="$t(\'settle.owner\')" req><select v-model="f.owner_id" :disabled="!!item" required>' +
        '<option value="" disabled>—</option><option v-for="o in owners" :key="o.id" :value="o.id">{{ o.name }}</option></select></fld>' +
        '<fld :label="$t(\'settle.rickshaw\')"><select v-model="f.rickshaw_id"><option value="">{{ $t(\'settle.allRickshaws\') }}</option>' +
        '<option v-for="r in rickshaws" :key="r.id" :value="r.id">{{ r.number }}</option></select></fld>' +
        '<div class="row2"><fld :label="$t(\'settle.from\')" req><input type="date" v-model="f.from_date" :max="f.to_date" required></fld>' +
        '<fld :label="$t(\'settle.to\')" req><input type="date" v-model="f.to_date" :min="f.from_date" required></fld></div>' +
        '<div v-if="beforeList.length" class="before-box"><b>{{ $t(\'settle.beforeLine\') }}</b>' +
        '<span class="muted">{{ $n(beforeList.length) }} {{ $t(\'settle.beforeCount\') }} · <b class="c-due">{{ $m(beforeNet) }}</b></span>' +
        '<label class="adj-chk"><input type="checkbox" v-model="withBefore"> {{ $t(\'settle.beforeInclude\') }}</label></div>' +
        '<div v-if="adj" class="before-box"><b>{{ $t(\'settle.adjLine\') }}: <span :class="adj > 0 ? \'c-due\' : \'c-exp\'">{{ adj > 0 ? \'+\' : \'\' }}{{ $m(adj) }}</span></b>' +
        '<span class="muted">{{ $t(\'settle.adjWhy\') }}</span>' +
        '<label class="adj-chk"><input type="checkbox" v-model="withAdj"> {{ $t(\'settle.adjInclude\') }}</label></div>' +
        '<div class="inv-total"><span class="muted">{{ $t(\'settle.invoiceAmount\') }}<small> · {{ $n(billed.length) }} {{ $t(\'settle.beforeCount\') }}</small></span><b>{{ $m(total) }}</b></div>' +
        '<fld :label="$t(\'entry.note\')"><textarea rows="2" v-model="f.note"></textarea></fld>' +
        '</template>' +

        '<template v-else-if="item">' +
        '<div v-if="!$isOwner()" class="di-row"><span>{{ $t(\'settle.owner\') }}</span><b>{{ on(item.owner_id) }}</b></div>' +
        '<div class="di-row"><span>{{ $t(\'pdf.period\') }}</span><b>{{ $d(item.from_date, \'short\') }} – {{ $d(item.to_date, \'short\') }}</b></div>' +
        '<div class="di-row"><span>{{ $t(\'settle.rickshaw\') }}</span><b>{{ item.rickshaw_id ? rn(item.rickshaw_id) : $t(\'settle.allRickshaws\') }}</b></div>' +
        '<div class="inv-total"><span class="muted">{{ $t(\'settle.invoiceAmount\') }}<small> · {{ $n((item.entry_ids || []).length) }} {{ $t(\'settle.beforeCount\') }}</small></span><b>{{ $m(item.amount) }}</b></div>' +
        '<div v-if="item.adjust" class="di-row"><span>{{ $t(\'settle.adjRow\') }}</span><b :class="item.adjust > 0 ? \'c-due\' : \'c-exp\'">{{ item.adjust > 0 ? \'+\' : \'\' }}{{ $m(item.adjust) }}</b></div>' +
        '<div v-if="item.paid" class="di-row"><span>{{ $t(\'settle.paidOn\') }}</span><b>{{ $d(item.paid_date) }} · {{ item.paid_by || $t(\'settle.paidByOwner\') }}</b></div>' +
        '<div v-if="item.pay_note" class="ev-note"><small class="muted">{{ $t(\'settle.payNote\') }}</small><p>{{ item.pay_note }}</p></div>' +
        '<div v-if="item.note" class="ev-note"><small class="muted">{{ $t(\'entry.note\') }}</small><p>{{ item.note }}</p></div>' +
        '</template>' +

        '<template v-if="item && listed.length">' +
        '<button type="button" class="link-btn" @click="showEntries = !showEntries">{{ showEntries ? $t(\'settle.hideEntries\') : $t(\'settle.showEntries\') }} ({{ $n(listed.length) }})</button>' +
        '<div v-if="showEntries" class="inv-list"><div v-for="e in listed" :key="e.id" class="inv-row"><span>{{ $d(e.entry_date, \'short\') }}</span><span class="muted">{{ rn(e.rickshaw_id) }}</span><b>{{ $m(net(e)) }}</b></div></div>' +
        '</template>' +

        '<template v-if="canPay"><div class="row2"><fld :label="$t(\'settle.payDate\')"><input type="date" v-model="pay.date"></fld>' +
        '<fld :label="$t(\'settle.payNote\')"><input v-model="pay.note" maxlength="120"></fld></div></template>' +

        '<p v-if="hint" class="note"><ic name="info" :size="16"/> {{ $t(hint) }}</p>' +
        '<p v-if="err" class="form-err">{{ err }}</p>' +

        '<div class="sheet-actions">' +
        '<button v-if="canDelete" type="button" class="btn danger-o" @click="remove"><ic name="trash" :size="18"/></button>' +
        '<button v-if="canUnpay" type="button" class="btn ghost grow" @click="doUnpay">{{ $t(\'settle.unpay\') }}</button>' +
        '<button v-if="canPay" type="button" class="btn primary grow" @click="doPay"><ic name="check" :size="18"/> {{ $t(\'settle.pay\') }}</button>' +
        '<button v-if="canConfirm" type="button" class="btn primary grow" @click="doConfirm"><ic name="check" :size="18"/> {{ $t(\'settle.gotMoney\') }}</button>' +
        '<button v-if="editing" class="btn primary grow" type="submit"><ic name="check" :size="18"/> {{ item ? $t(\'common.save\') : $t(\'settle.create\') }}</button>' +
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
        /** Entries given on days an earlier invoice already covers: they have no tick and wait for the next invoice. */
        late: function () {
          var self = this, ids = this.staff ? (this.f.owner ? [this.f.owner] : D.list('owners').map(function (o) { return o.id; })) : [RM.myOwnerId()];
          return ids.filter(Boolean).map(function (id) { var l = B.lateEntries(id); return { id: id, name: self.on(id), n: l.length, v: B.sumNet(l) }; }).filter(function (a) { return a.n; });
        },
        canWrite: function () { return RM.isOwnerRole() && RM.can('settlements', 'create'); },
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
          }).sort(function (a, b) { return b.to_date.localeCompare(a.to_date) || b.from_date.localeCompare(a.from_date) || b.updated_at - a.updated_at; });
        },
        /** Everything owed up to the last entry, against everything invoiced so far, whatever the period filter says. */
        overall: function () {
          var ok = this.ownerKey, lastInv = '', invoiced = 0, total = 0, later = 0, laterN = 0;
          var inScope = function (id) { return !ok || id === ok; };
          D.list('settlements').forEach(function (s) {
            if (!inScope(s.owner_id)) return;
            invoiced += B.num(s.amount);
            if (s.to_date > lastInv) lastInv = s.to_date;
          });
          D.list('entries').forEach(function (e) {
            if (!inScope(B.entryOwner(e)) || (!B.num(e.deposit) && B.net(e) === 0)) return;
            if (!lastInv || e.entry_date <= lastInv) total += B.net(e);
            else { later += B.net(e); laterN++; }
          });
          var r = function (v) { return Math.round(v * 100) / 100; };
          return { lastInv: lastInv, total: r(total), invoiced: r(invoiced), diff: r(total - invoiced), later: r(later), laterN: laterN };
        },
        /** What waits for this side: the garage has invoices to pay, the owner has payments to confirm. */
        todo: function () {
          var staff = this.staff;
          var list = D.list('settlements').filter(function (s) { return !isSelf(s.owner_id) && (staff ? (!s.paid && !s.confirmed) : (s.paid && !s.confirmed)); });
          return { n: list.length, v: list.reduce(function (a, s) { return a + B.num(s.amount); }, 0) };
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
        statusText: function (s) { return this.$t('settle.st_' + stateOf(s)); },
        /** The quick button on a row: the garage pays an open invoice (after looking at it), the owner confirms a paid one. */
        quick: function (s) {
          var st = stateOf(s);
          if (st === 'invoice' && garageSide() && !isSelf(s.owner_id)) return 'pay';
          if ((st === 'paid' || st === 'invoice') && ownerSide() && RM.can('settlements', 'update') && !isSelf(s.owner_id)) return 'confirm';
          return '';
        },
        confirmNow: function (s) {
          var self = this;
          RM.confirm(this.$t('settle.confirmAsk', { a: this.$m(s.amount) }), { ok: this.$t('settle.gotMoney') }).then(function (ok) {
            if (!ok) return;
            D.save('settlements', { id: s.id, confirmed: true, ack_name: user().name, paid: true, paid_date: s.paid_date || U.today() });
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
          var tables = [], sum = this.payments.reduce(function (a, s) { return a + B.num(s.amount); }, 0);
          if (this.payments.length) tables.push({
            title: t('settle.tabPayments'),
            cols: (staff ? [{ h: t('settle.owner'), w: 1.4, bold: true }] : []).concat([{ h: t('pdf.period'), w: 2 }, { h: t('settle.invoiceAmount'), w: 1.2, align: 'r' }, { h: t('pdf.status'), w: 1.5 }]),
            rows: this.payments.map(function (s) {
              return (staff ? [self.on(s.owner_id)] : []).concat([self.rangeText(s), m(s.amount), (s.confirmed ? '✓ ' : '') + self.statusText(s)]);
            }),
            foot: staff ? [t('pdf.total'), '', m(sum), ''] : [t('pdf.total'), m(sum), ''],
          });
          if (this.f.tab === 'days' && this.shownDays.length) tables.push({
            title: t('settle.tabDays'),
            cols: [{ h: t('pdf.date'), w: 1.2 }, { h: t('pdf.rickshaw'), w: 1 }].concat(staff ? [{ h: t('settle.owner'), w: 1.4 }] : [], [{ h: t('entry.net'), w: 1.1, align: 'r', bold: true }, { h: t('pdf.status'), w: 1.1 }]),
            rows: this.shownDays.map(function (d) {
              return [U.date(d.e.entry_date, L, 'short'), self.rn(d.e.rickshaw_id)].concat(staff ? [self.on(B.entryOwner(d.e))] : [], [m(d.net), d.st === 'ok' ? '✓ ' + t('settle.gotShort') : d.st ? t('settle.waitShort') : t('settle.dayNo')]);
            }),
          });
          return {
            title: t('pdf.settle'), file: 'invoice', subtitle: this.f.period === 'all' ? t('period.all') : r[0] === r[1] ? U.date(r[0], L, 'long') : U.date(r[0], L) + ' – ' + U.date(r[1], L), notes: notes,
            summary: [{ label: t('settle.net'), value: m(S.net), color: '#0f766e' }, { label: t('settle.received'), value: m(S.ok), color: '#2563eb' },
              { label: t('settle.waiting'), value: m(S.wait), color: '#d97706' }, { label: t('settle.unpaid'), value: m(S.no), color: '#dc2626' }],
            tables: tables,
          };
        },
        newInvoice: function () { this.sheet = { owner: this.ownerKey || (RM.isOwnerRole() ? RM.myOwnerId() : '') }; },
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
        '<div class="card overall"><div v-if="overall.lastInv" class="pl"><span>{{ $t(\'settle.lastInvoice\') }}</span><b>{{ $d(overall.lastInv) }}</b></div>' +
        '<div class="pl"><span>{{ $t(overall.lastInv ? \'settle.allDue\' : \'settle.allDueNoInv\') }}</span><b class="c-net">{{ $m(overall.total) }}</b></div>' +
        '<div class="pl"><span>{{ $t(\'settle.invoicedTotal\') }}</span><b class="c-dep">{{ $m(overall.invoiced) }}</b></div>' +
        '<div class="pl total"><span>{{ $t(\'settle.diff\') }}</span><b :class="overall.diff > 0 ? \'c-exp\' : \'c-dep\'">{{ $m(overall.diff) }}</b></div>' +
        '<p v-if="overall.laterN" class="muted small">{{ $t(\'settle.afterInv\') }}: {{ $n(overall.laterN) }} {{ $t(\'settle.beforeCount\') }} · {{ $m(overall.later) }}</p></div>' +
        '<p v-if="todo.n" class="note warn"><ic name="alert" :size="16"/><span>{{ $t(staff ? \'settle.todoGarage\' : \'settle.todoOwner\') }}: {{ $n(todo.n) }} · {{ $m(todo.v) }}</span></p>' +
        '<p v-if="late.length" class="note warn"><ic name="alert" :size="16"/><span>{{ $t(\'settle.lateNote\') }}: <b v-for="(a, i) in late" :key="a.id"><template v-if="i">, </template><template v-if="staff">{{ a.name }}: </template>{{ $n(a.n) }} {{ $t(\'settle.beforeCount\') }} · {{ $m(a.v) }}</b> — {{ $t(\'settle.lateNext\') }}</span></p>' +

        '<div class="pdf-row"><pdf-btn :build="pdfDoc"/></div>' +
        '<div class="seg-scroll tabs"><button v-for="t in tabs" :key="t.v" class="seg" :class="{on: f.tab === t.v}" @click="f.tab = t.v">{{ t.l }}</button></div>' +

        '<template v-if="f.tab === \'payments\'">' +
        '<empty v-if="!payments.length" icon="wallet" :text="$t(canWrite ? \'settle.noneOwner\' : \'settle.none\')"/>' +
        '<div v-for="s in payments" :key="s.id" class="row-card" @click="sheet = { item: s }">' +
        '<div class="rc-main"><b v-if="staff">{{ on(s.owner_id) }}</b><b v-else>{{ rangeText(s) }}</b>' +
        '<span v-if="staff" class="muted">{{ rangeText(s) }}</span>' +
        '<small v-if="s.paid" class="muted">{{ $t(\'settle.paidOn\') }} {{ $d(s.paid_date) }} · {{ s.paid_by || $t(\'settle.paidByOwner\') }}</small>' +
        '<button v-if="quick(s) === \'confirm\'" class="pill-btn ack-btn" @click.stop="confirmNow(s)"><ic name="check" :size="14"/> {{ $t(\'settle.gotMoney\') }}</button>' +
        '<button v-else-if="quick(s) === \'pay\'" class="pill-btn ack-btn" @click.stop="sheet = { item: s }"><ic name="wallet" :size="14"/> {{ $t(\'settle.payNow\') }}</button></div>' +
        '<div class="rc-side"><b class="c-dep">{{ $m(s.amount) }}</b>' +
        '<small class="sbadge" :class="s.confirmed ? \'ok\' : s.paid ? \'paid\' : \'pending\'"><ic :name="s.confirmed ? \'check\' : \'clock\'" :size="11"/> {{ statusText(s) }}</small></div></div>' +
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

        '<button v-if="canWrite && !noOwner" class="fab" @click="newInvoice" :aria-label="$t(\'settle.new\')"><ic name="plus" :size="26"/></button>' +
        '<settle-sheet v-if="sheet" :item="sheet.item" :owner="sheet.owner" :rickshaw="sheet.rickshaw" :day="sheet.day" @close="sheet = null"/>' +
        '</div>',
    });
  });
})();
