// Business rules: assignments, occupancy and the accounting maths.
(function () {
  var RM = window.RM;
  var U = RM.util;
  var D = RM.data;

  function num(v) { return v === null || v === undefined ? 0 : Number(v) || 0; }

  function rickshaws() {
    return D.memo('rickshaws', ['rickshaws'], function () {
      return D.list('rickshaws').slice().sort(function (a, b) { return U.natural(a.number, b.number); });
    });
  }

  function assignmentIndex() {
    return D.memo('assignIdx', ['assignments'], function () {
      var idx = {};
      D.list('assignments').forEach(function (a) { (idx[a.rickshaw_id] = idx[a.rickshaw_id] || []).push(a); });
      return idx;
    });
  }

  function active(a, date) {
    return a.start_date <= date && (!a.end_date || a.end_date >= date);
  }

  function assignmentOn(rid, date) {
    var best = null;
    (assignmentIndex()[rid] || []).forEach(function (a) {
      if (active(a, date) && (!best || a.start_date > best.start_date)) best = a;
    });
    return best;
  }

  function driverOn(rid, date) {
    var a = assignmentOn(rid, date);
    return a ? D.get('drivers', a.driver_id) || null : null;
  }

  /** free | occupied | maintenance | inactive */
  function statusOn(r, date) {
    if (r.status === 'maintenance') return 'maintenance';
    if (r.status === 'inactive') return 'inactive';
    return assignmentOn(r.id, date) ? 'occupied' : 'free';
  }

  function expectedRent(r, date) {
    var a = assignmentOn(r.id, date);
    if (a && a.expected_rent !== null && a.expected_rent !== undefined) return a.expected_rent;
    return r.default_rent === undefined ? null : r.default_rent;
  }

  /** What the owner receives: deposit minus garage charge, rickshaw costs and the amount still due. */
  function net(e) { return num(e.deposit) - num(e.garage_charge) - num(e.expense) - num(e.due); }

  function emptyTotals() { return { deposit: 0, due: 0, expense: 0, charge: 0, net: 0, count: 0 }; }
  function add(t, e) {
    t.deposit += num(e.deposit); t.due += num(e.due); t.expense += num(e.expense); t.charge += num(e.garage_charge);
    t.net += net(e); t.count++;
    return t;
  }
  function totals(entries) { return entries.reduce(add, emptyTotals()); }

  /** The (single) entry of a rickshaw on a day, or null. */
  function entryFor(rid, date) {
    return D.list('entries').find(function (e) { return e.rickshaw_id === rid && e.entry_date === date; }) || null;
  }

  function entriesOn(date) {
    return D.list('entries').filter(function (e) { return e.entry_date === date; });
  }

  /** Another assignment of this rickshaw overlapping [start, end]? */
  function overlap(rid, start, end, exceptId) {
    var hi = end || '9999-12-31';
    return (assignmentIndex()[rid] || []).find(function (a) {
      return a.id !== exceptId && a.start_date <= hi && (!a.end_date || a.end_date >= start);
    }) || null;
  }

  function driverBusy(did, start, end, exceptId) {
    var hi = end || '9999-12-31';
    return D.list('assignments').find(function (a) {
      return a.id !== exceptId && a.driver_id === did && a.start_date <= hi && (!a.end_date || a.end_date >= start);
    }) || null;
  }

  function nameOf(table, id, field) {
    var r = D.get(table, id);
    return r ? r[field] : '';
  }

  function bucketKey(date, monthly) { return monthly ? date.slice(0, 7) : date; }

  function summarize(from, to) {
    var es = D.list('entries').filter(function (e) { return e.entry_date >= from && e.entry_date <= to; });
    var all = totals(es);
    var days = U.daysBetween(from, to) + 1;
    var monthly = days > 62;

    var byDay = {}, byRickshaw = {}, byOwner = {}, byDriver = {}, expTypes = {};
    es.forEach(function (e) {
      add(byDay[bucketKey(e.entry_date, monthly)] = byDay[bucketKey(e.entry_date, monthly)] || emptyTotals(), e);
      add(byRickshaw[e.rickshaw_id] = byRickshaw[e.rickshaw_id] || emptyTotals(), e);
      var rk = D.get('rickshaws', e.rickshaw_id);
      var ok = e.owner_id || (rk && rk.owner_id) || '';
      add(byOwner[ok] = byOwner[ok] || emptyTotals(), e);
      var dk = e.driver_id || '';
      add(byDriver[dk] = byDriver[dk] || emptyTotals(), e);
      if (num(e.expense) > 0) {
        var ty = e.expense_type || 'other';
        expTypes[ty] = (expTypes[ty] || 0) + num(e.expense);
      }
    });

    // The garage's own costs (rent, electricity...) per chart bucket.
    var utilBy = {};
    D.list('garage_expenses').forEach(function (x) {
      if (x.expense_date >= from && x.expense_date <= to) {
        var uk = bucketKey(x.expense_date, monthly);
        utilBy[uk] = (utilBy[uk] || 0) + num(x.amount);
      }
    });

    // Chart series covering every day (or month) of the period, zero where nothing happened.
    var series = [];
    if (monthly) {
      var m = U.monthStart(from);
      while (m <= to) {
        var k = m.slice(0, 7), v = byDay[k] || emptyTotals();
        series.push({ key: k, date: m, deposit: v.deposit, expense: v.expense, charge: v.charge, net: v.net, util: utilBy[k] || 0 });
        m = U.addMonths(m, 1);
      }
    } else {
      for (var i = 0; i < days; i++) {
        var d = U.addDays(from, i), x = byDay[d] || emptyTotals();
        series.push({ key: d, date: d, deposit: x.deposit, expense: x.expense, charge: x.charge, net: x.net, util: utilBy[d] || 0 });
      }
    }

    var util = D.list('garage_expenses').filter(function (x) { return x.expense_date >= from && x.expense_date <= to; });
    var utilTotal = 0, utilCat = {};
    util.forEach(function (x) {
      utilTotal += num(x.amount);
      utilCat[x.category] = (utilCat[x.category] || 0) + num(x.amount);
    });

    return {
      from: from, to: to, days: days, monthly: monthly, totals: all, series: series,
      byRickshaw: byRickshaw, byOwner: byOwner, byDriver: byDriver, expenseTypes: expTypes,
      utility: { total: utilTotal, byCategory: utilCat, list: util },
      garageProfit: all.charge - utilTotal,
    };
  }

  /* ---------- payments to rickshaw owners ("settlements") ----------
   * A payment lists the exact day entries it settled (entry_ids). Entries added afterwards inside the same dates
   * are not part of it: they get no tick until a later payment takes them along. Older payments without a list
   * fall back to "every day in the date range". */

  function entryOwner(e) {
    var rk = D.get('rickshaws', e.rickshaw_id);
    return e.owner_id || (rk && rk.owner_id) || '';
  }

  function isSelfOwner(id) { var o = id ? D.get('owners', id) : null; return !!(o && o.is_self); }

  function inRange(s, e) {
    return s.from_date <= e.entry_date && e.entry_date <= s.to_date && (!s.rickshaw_id || s.rickshaw_id === e.rickshaw_id);
  }

  /** entry id -> the payments that list it; owner -> older payments that only know a date range. */
  function settleIndex() {
    return D.memo('settleIdx', ['settlements'], function () {
      var by = {}, legacy = {};
      D.list('settlements').forEach(function (s) {
        if (s.entry_ids) s.entry_ids.forEach(function (id) { (by[id] = by[id] || []).push(s); });
        else (legacy[s.owner_id] = legacy[s.owner_id] || []).push(s);
      });
      return { by: by, legacy: legacy };
    });
  }

  function settlementsOf(e, except) {
    var ix = settleIndex(), out = [];
    (ix.by[e.id] || []).forEach(function (s) { if (s.id !== except) out.push(s); });
    (ix.legacy[entryOwner(e)] || []).forEach(function (s) { if (s.id !== except && inRange(s, e)) out.push(s); });
    return out;
  }

  /** 'ok' = acknowledged by the other side, 'pending' = written down and waiting, '' = not settled. */
  function settleState(e, except) {
    var list = settlementsOf(e, except), st = '';
    for (var i = 0; i < list.length; i++) { if (list[i].confirmed) return 'ok'; st = 'pending'; }
    return st;
  }

  function settlementFor(e) {
    var list = settlementsOf(e), pending = null;
    for (var i = 0; i < list.length; i++) { if (list[i].confirmed) return list[i]; pending = pending || list[i]; }
    return pending;
  }

  /** Billed by an invoice of a real owner (the admin's own rows have no second party): frozen so the invoice always adds up. */
  function entryLocked(e) {
    if (!e || !e.id) return false;
    return (settleIndex().by[e.id] || []).some(function (s) { return !isSelfOwner(s.owner_id); });
  }

  /** A payment that already covers this rickshaw/day by its dates but does not list an entry for it. */
  function settledRangeFor(rickshawId, date) {
    var rk = D.get('rickshaws', rickshawId), owner = rk && rk.owner_id;
    if (!owner) return null;
    var hit = null;
    D.list('settlements').forEach(function (s) {
      if (!hit && s.entry_ids && s.owner_id === owner && date >= s.from_date && date <= s.to_date && (!s.rickshaw_id || s.rickshaw_id === rickshawId)) hit = s;
    });
    return hit;
  }

  function worthy(e) { return num(e.deposit) > 0 || net(e) !== 0; }

  /** An owner's entries (optionally one rickshaw) between two dates that no payment settles yet. */
  function unsettled(ownerId, rickshawId, from, to, except) {
    return D.list('entries').filter(function (e) {
      return e.entry_date >= from && e.entry_date <= to && (!rickshawId || e.rickshaw_id === rickshawId)
        && entryOwner(e) === ownerId && worthy(e) && !settleState(e, except);
    });
  }

  function sumNet(list) { return Math.round(list.reduce(function (a, e) { return a + net(e); }, 0) * 100) / 100; }

  /**
   * What invoices written by the older app (no entry list) got wrong: the net of their dates today minus what they billed,
   * less what later invoices already carried over. Positive = still owed to the owner, negative = overpaid.
   */
  function legacyDiff(ownerId, except) {
    var off = 0;
    D.list('settlements').forEach(function (s) {
      if (s.owner_id !== ownerId || s.id === except) return;
      if (!s.entry_ids) {
        var sum = 0;
        D.list('entries').forEach(function (e) {
          if (entryOwner(e) === ownerId && e.entry_date >= s.from_date && e.entry_date <= s.to_date && (!s.rickshaw_id || s.rickshaw_id === e.rickshaw_id)) sum += net(e);
        });
        off += sum - num(s.amount);
      }
      off -= num(s.adjust);
    });
    return Math.round(off * 100) / 100;
  }

  /** Unsettled days from before a date: late entries and anything never settled. */
  function unsettledBefore(ownerId, rickshawId, date, except) { return unsettled(ownerId, rickshawId, '0000-01-01', U.addDays(date, -1), except); }

  /** Entries added to days an earlier payment already covers: they wait, unticked, for the next payment. */
  function lateEntries(ownerId) {
    var mine = D.list('settlements').filter(function (s) { return s.owner_id === ownerId && s.entry_ids; });
    if (!mine.length) return [];
    return D.list('entries').filter(function (e) {
      return entryOwner(e) === ownerId && worthy(e) && !settleState(e) && mine.some(function (s) { return inRange(s, e); });
    });
  }

  RM.biz = {
    entryOwner: entryOwner, settleState: settleState, settlementFor: settlementFor, entryLocked: entryLocked, settledRangeFor: settledRangeFor,
    legacyDiff: legacyDiff, unsettled: unsettled, unsettledBefore: unsettledBefore, lateEntries: lateEntries, sumNet: sumNet,
    rickshaws: rickshaws, assignmentOn: assignmentOn, driverOn: driverOn, statusOn: statusOn,
    expectedRent: expectedRent, net: net, totals: totals, entriesOn: entriesOn, entryFor: entryFor, overlap: overlap,
    driverBusy: driverBusy, summarize: summarize, num: num,
    ownerName: function (id) { return nameOf('owners', id, 'name'); },
    driverName: function (id) { return nameOf('drivers', id, 'name'); },
    rickshawNumber: function (id) { return nameOf('rickshaws', id, 'number'); },
  };
})();
