@extends('admin.layout')
@section('title', $garage->name . ' — Accounts')
@section('content')
@php
  $m = fn ($v) => ($v < 0 ? '−' : '') . '৳' . number_format(abs($v));
  $catNames = ['rent' => 'Garage rent', 'electricity' => 'Electricity', 'tools' => 'Tools', 'security' => 'Security', 'salary' => 'Salary', 'other' => 'Other'];
  $q = fn ($f, $t) => route('admin.garages.accounts', [$garage, 'from' => $f, 'to' => $t]);
@endphp
<p><a href="{{ route('admin.garages.show', $garage) }}">← {{ $garage->name }}</a></p>
<h1>Accounts · {{ $garage->name }}</h1>

<div class="card">
  <form method="get" class="row" style="align-items:end">
    <div><label>From</label><input type="date" name="from" value="{{ $from }}"></div>
    <div><label>To</label><input type="date" name="to" value="{{ $to }}"></div>
    <button class="btn" style="flex:0">Show</button>
  </form>
  <p style="margin:10px 0 0">
    <a href="{{ $q($today, $today) }}">Today</a> ·
    <a href="{{ $q(now()->subDay()->toDateString(), now()->subDay()->toDateString()) }}">Yesterday</a> ·
    <a href="{{ $q(now()->subDays(6)->toDateString(), $today) }}">Last 7 days</a> ·
    <a href="{{ $q(now()->startOfMonth()->toDateString(), $today) }}">This month</a> ·
    <a href="{{ $q(now()->subMonthNoOverflow()->startOfMonth()->toDateString(), now()->subMonthNoOverflow()->endOfMonth()->toDateString()) }}">Last month</a> ·
    <a href="{{ $q('2000-01-01', $today) }}">All time</a>
  </p>
</div>

<div class="grid stats">
  <div class="stat"><b>{{ $m($totals->dep) }}</b><span>Total deposits (collection)</span></div>
  <div class="stat"><b>{{ $m($totals->chg) }}</b><span>Garage charge</span></div>
  <div class="stat"><b>{{ $m($totals->exp) }}</b><span>Rickshaw expenses (repairs…)</span></div>
  <div class="stat"><b>{{ $m($totals->due) }}</b><span>Due (বাকি)</span></div>
  <div class="stat"><b>{{ $m($totals->net) }}</b><span>Owners' receipt (net)</span></div>
  <div class="stat"><b>{{ $m($totals->cost) }}</b><span>Garage utility costs</span></div>
  <div class="stat"><b>{{ $m($totals->garageNet) }}</b><span>Garage net profit</span></div>
  <div class="stat"><b>{{ $totals->n }}</b><span>Entries</span></div>
</div>
<p class="muted">Owners' receipt = deposit − garage charge − expense − due. Garage net profit = garage charge − garage utility costs.</p>

<div class="card scroll">
  <h2>Owner-wise</h2>
  <table>
    <tr><th>Owner</th><th class="right">Rickshaws</th><th class="right">Deposit</th><th class="right">Garage charge</th><th class="right">Expense</th><th class="right">Due</th><th class="right">Owner's net</th></tr>
    @forelse ($byOwner as $r)
      <tr><td>{{ $r->label }}</td><td class="right">{{ $r->rk }}</td><td class="right">{{ $m($r->dep) }}</td><td class="right">{{ $m($r->chg) }}</td><td class="right">{{ $m($r->exp) }}</td><td class="right">{{ $m($r->due) }}</td><td class="right"><b>{{ $m($r->net) }}</b></td></tr>
    @empty
      <tr><td colspan="7" class="muted">No entries in this period.</td></tr>
    @endforelse
  </table>
</div>

<div class="card scroll">
  <h2>Rickshaw-wise</h2>
  <table>
    <tr><th>Rickshaw</th><th>Owner</th><th class="right">Days</th><th class="right">Deposit</th><th class="right">Garage charge</th><th class="right">Expense</th><th class="right">Due</th><th class="right">Net</th></tr>
    @forelse ($byRickshaw as $r)
      <tr><td><b>{{ $r->label }}</b></td><td>{{ $r->owner }}</td><td class="right">{{ $r->n }}</td><td class="right">{{ $m($r->dep) }}</td><td class="right">{{ $m($r->chg) }}</td><td class="right">{{ $m($r->exp) }}</td><td class="right">{{ $m($r->due) }}</td><td class="right"><b>{{ $m($r->net) }}</b></td></tr>
    @empty
      <tr><td colspan="8" class="muted">No entries in this period.</td></tr>
    @endforelse
  </table>
</div>

<div class="card scroll">
  <h2>Day-wise</h2>
  <table>
    <tr><th>Date</th><th class="right">Entries</th><th class="right">Deposit</th><th class="right">Garage charge</th><th class="right">Expense</th><th class="right">Due</th><th class="right">Owners' net</th></tr>
    @forelse ($byDay as $r)
      <tr><td>{{ \Carbon\Carbon::parse($r->k)->format('D, d M Y') }}</td><td class="right">{{ $r->n }}</td><td class="right">{{ $m($r->dep) }}</td><td class="right">{{ $m($r->chg) }}</td><td class="right">{{ $m($r->exp) }}</td><td class="right">{{ $m($r->due) }}</td><td class="right"><b>{{ $m($r->net) }}</b></td></tr>
    @empty
      <tr><td colspan="7" class="muted">No entries in this period.</td></tr>
    @endforelse
  </table>
</div>

<div class="card scroll">
  <h2>Garage utility costs</h2>
  <table>
    <tr><th>Date</th><th>Category</th><th>Note</th><th class="right">Amount</th></tr>
    @forelse ($costs as $c)
      <tr><td>{{ \Carbon\Carbon::parse($c->expense_date)->format('d M Y') }}</td><td>{{ $catNames[$c->category] ?? $c->category }}</td><td>{{ $c->note }}</td><td class="right">{{ $m($c->amount) }}</td></tr>
    @empty
      <tr><td colspan="4" class="muted">No garage costs in this period.</td></tr>
    @endforelse
  </table>
</div>

<div class="card scroll">
  <h2>All entries @if ($totals->n > 500)<span class="muted">(latest 500 of {{ $totals->n }})</span>@endif</h2>
  <table>
    <tr><th>Date</th><th>Rickshaw</th><th>Owner</th><th>Driver</th><th class="right">Deposit</th><th class="right">Charge</th><th class="right">Expense</th><th class="right">Due</th><th class="right">Net</th><th>Note</th></tr>
    @forelse ($ledger as $e)
      <tr>
        <td>{{ \Carbon\Carbon::parse($e->entry_date)->format('d M') }}</td><td><b>{{ $e->rk }}</b></td><td>{{ $e->owner }}</td><td>{{ $e->driver }}</td>
        <td class="right">{{ $m($e->deposit) }}</td><td class="right">{{ $m($e->garage_charge) }}</td>
        <td class="right">{{ $m($e->expense) }}@if ($e->expense_type)<br><small class="muted">{{ $e->expense_type }}</small>@endif</td>
        <td class="right">{{ $m($e->due) }}</td><td class="right"><b>{{ $m($e->net) }}</b></td>
        <td class="muted">{{ $e->note }}@if ($e->taken_time || $e->deposit_time)<br><small>{{ $e->taken_time }} → {{ $e->deposit_time }}</small>@endif</td>
      </tr>
    @empty
      <tr><td colspan="10" class="muted">No entries in this period.</td></tr>
    @endforelse
  </table>
</div>
@endsection
