<?php

namespace App\Services;

use App\Models\ActivityLog;
use App\Models\Garage;
use App\Models\User;
use Illuminate\Support\Facades\DB;

class SyncService
{
    public const PULL_LIMIT = 1000;
    public const MAX_PUSH_ROWS = 400;

    private array $nameCache = [];
    private array $lockedEntries = [];

    /**
     * Apply rows sent by a device.
     *
     * @return array{overrides: array, dropped: array}
     *   overrides: server rows the device must adopt (it lost a conflict or was refused)
     *   dropped:   rows that do not exist on the server and must be removed locally
     */
    public function push(User $user, Garage $garage, array $changes): array
    {
        $overrides = [];
        $dropped = [];
        $role = $user->role;
        $schema = SyncSchema::tables();
        $nowMs = (int) (microtime(true) * 1000);

        DB::transaction(function () use ($changes, $garage, $user, $role, $schema, $nowMs, &$overrides, &$dropped) {
            // Lock the garage row: sequence numbers are handed out in commit order.
            $locked = Garage::query()->lockForUpdate()->findOrFail($garage->id);
            $seq = (int) $locked->sync_seq;
            $rickshawCount = null;

            foreach ($schema as $table => $def) {
                foreach ($changes[$table] ?? [] as $in) {
                    if (! is_array($in) || ! isset($in['id']) || ! preg_match('/^[0-9a-fA-F-]{36}$/', (string) $in['id'])) {
                        continue;
                    }
                    $id = strtolower((string) $in['id']);
                    $clientTs = min((int) ($in['updated_at'] ?? 0), $nowMs + 60000);
                    $deleted = filter_var($in['deleted'] ?? false, FILTER_VALIDATE_BOOLEAN);

                    $existing = DB::table($table)->where('id', $id)->first();
                    if ($existing && (int) $existing->garage_id !== (int) $garage->id) {
                        continue; // id belongs to someone else, ignore silently
                    }

                    $action = ! $existing ? 'create' : ($deleted && ! $existing->deleted ? 'delete' : 'update');
                    if (! SyncSchema::can($role, $table, $action)) {
                        $this->refuse($table, $existing, $id, $overrides, $dropped);
                        continue;
                    }

                    // A day entry that an acknowledged payment has settled is final.
                    if ($table === 'entries' && $existing && $this->entryLocked((int) $garage->id, $id)) {
                        $this->refuse($table, $existing, $id, $overrides, $dropped);
                        continue;
                    }

                    if ($existing && $clientTs < (int) $existing->updated_at) {
                        $overrides[$table][] = SyncSchema::present($table, $existing); // lost the conflict
                        continue;
                    }

                    // Sanitise the payload.
                    $data = [];
                    $valid = true;
                    foreach ($def['fields'] as $name => $fdef) {
                        [$ok, $val] = SyncSchema::clean($fdef, $in[$name] ?? null);
                        if (! $ok) {
                            $valid = false;
                            break;
                        }
                        if ($val === null && $fdef[0] === 'bool') {
                            $val = $fdef[1] ?? 0;
                        }
                        if ($val === null && $name === 'status') {
                            $val = 'active';
                        }
                        $data[$name] = $val;
                    }
                    foreach ($def['required'] as $req) {
                        if (($data[$req] ?? null) === null || $data[$req] === '') {
                            $valid = false;
                        }
                    }
                    if (! $valid) {
                        if ($action === 'delete' && $existing) {
                            // A tombstone only needs the flag; keep the old content.
                            $data = array_intersect_key((array) $existing, $def['fields']);
                        } else {
                            $this->refuse($table, $existing, $id, $overrides, $dropped);
                            continue;
                        }
                    }

                    if ($table === 'settlements') {
                        $data = $this->settlementRules($user, (int) $garage->id, $existing, $data, $deleted);
                        if ($data === null) {
                            $this->refuse($table, $existing, $id, $overrides, $dropped);
                            continue;
                        }
                    }

                    // Plan limit on rickshaws.
                    if ($table === 'rickshaws' && $action === 'create' && ! $deleted) {
                        $limit = $locked->plan?->max_rickshaws;
                        if ($limit !== null) {
                            $rickshawCount ??= DB::table('rickshaws')->where('garage_id', $garage->id)->where('deleted', 0)->count();
                            if ($rickshawCount >= $limit) {
                                $dropped[] = ['table' => $table, 'id' => $id, 'reason' => 'plan_limit'];
                                continue;
                            }
                            $rickshawCount++;
                        }
                    }

                    // Nothing changed? Acknowledge without writing (safe retries).
                    if ($existing) {
                        $same = (bool) $existing->deleted === $deleted;
                        foreach ($data as $k => $v) {
                            if ($this->differs($existing->$k, $v, $def['fields'][$k][0])) {
                                $same = false;
                                break;
                            }
                        }
                        if ($same) {
                            continue;
                        }
                    }

                    $seq++;
                    $row = $data + [
                        'updated_at' => $clientTs,
                        'server_ts' => $seq,
                        'deleted' => $deleted ? 1 : 0,
                        'updated_by' => $user->id,
                    ];
                    if ($existing) {
                        DB::table($table)->where('id', $id)->update($row);
                    } else {
                        DB::table($table)->insert($row + ['id' => $id, 'garage_id' => $garage->id]);
                    }

                    $this->log($user, $garage, $table, $id, $action, $existing, $data);
                }
            }

            if ($seq !== (int) $locked->sync_seq) {
                $locked->sync_seq = $seq;
                $locked->save();
            }
        });

        return ['overrides' => $overrides, 'dropped' => $dropped];
    }

    /**
     * Rows changed after $cursor (a per-garage sequence number).
     *
     * @return array{changes: array, cursor: int, more: bool}
     */
    public function pull(Garage $garage, int $cursor, ?User $user = null): array
    {
        $scope = $user && $user->isOwner() ? $this->ownerScope($garage, (string) $user->owner_ref) : null;
        $limit = self::PULL_LIMIT;
        // Read the committed sequence first: every row up to it is already visible below.
        $seqBefore = (int) Garage::query()->whereKey($garage->id)->value('sync_seq');
        $all = [];
        foreach (SyncSchema::names() as $table) {
            $q = DB::table($table)->where('garage_id', $garage->id);
            // An owner's small reference lists (who owns / drives what) are always sent in full,
            // because a driver can become relevant to them without the driver row itself changing.
            if ($scope === null || ! in_array($table, ['owners', 'rickshaws', 'drivers'], true)) {
                $q->where('server_ts', '>', $cursor);
            }
            if ($scope !== null && ! $this->scopeQuery($q, $table, $scope)) {
                continue; // this table is not visible to owners
            }
            $rows = $q->orderBy('server_ts')->limit($limit + 1)->get();
            foreach ($rows as $r) {
                $all[] = [$table, $r];
            }
        }
        usort($all, fn ($a, $b) => $a[1]->server_ts <=> $b[1]->server_ts);

        $more = count($all) > $limit;
        $all = array_slice($all, 0, $limit);

        $changes = [];
        $newCursor = $cursor;
        foreach ($all as [$table, $r]) {
            $changes[$table][] = $scope !== null ? $this->redact($table, SyncSchema::present($table, $r)) : SyncSchema::present($table, $r);
            $newCursor = max($newCursor, (int) $r->server_ts);
        }
        if (! $more) {
            // Nothing newer is waiting: skip ahead so we do not re-read our own writes.
            $newCursor = max($newCursor, $seqBefore);
        }

        return ['changes' => $changes, 'cursor' => $newCursor, 'more' => $more];
    }

    /**
     * What a rickshaw owner may see: only their own rickshaws, the entries and
     * assignments of those, and the drivers involved. Never garage costs.
     */
    private function ownerScope(Garage $garage, string $ref): array
    {
        $own = fn ($q) => $q->where('owner_id', $ref)->orWhere(fn ($w) => $w->whereNull('owner_id')
            ->whereIn('rickshaw_id', DB::table('rickshaws')->where('garage_id', $garage->id)->where('owner_id', $ref)->select('id')));

        $rickshaws = DB::table('rickshaws')->where('garage_id', $garage->id)->where('owner_id', $ref)->pluck('id')->all();
        $entryRickshaws = DB::table('entries')->where('garage_id', $garage->id)->where($own)->distinct()->pluck('rickshaw_id')->all();
        $rids = array_values(array_unique(array_merge($rickshaws, $entryRickshaws)));

        $drivers = array_merge(
            DB::table('assignments')->where('garage_id', $garage->id)->whereIn('rickshaw_id', $rids)->distinct()->pluck('driver_id')->all(),
            DB::table('entries')->where('garage_id', $garage->id)->where($own)->whereNotNull('driver_id')->distinct()->pluck('driver_id')->all(),
        );

        return ['ref' => $ref, 'rickshaws' => $rids, 'drivers' => array_values(array_unique($drivers)), 'own' => $own];
    }

    /** Narrow a table query for an owner. Returns false when the table is hidden. */
    private function scopeQuery($q, string $table, array $scope): bool
    {
        switch ($table) {
            case 'owners':
                $q->where('id', $scope['ref']);
                return true;
            case 'rickshaws':
                $q->whereIn('id', $scope['rickshaws']);
                return true;
            case 'assignments':
                $q->whereIn('rickshaw_id', $scope['rickshaws']);
                return true;
            case 'drivers':
                $q->whereIn('id', $scope['drivers']);
                return true;
            case 'entries':
                $q->where($scope['own']);
                return true;
            case 'settlements':
                $q->where('owner_id', $scope['ref']);
                return true;
        }
        return false; // garage_expenses
    }

    /** Owners get names, contact, NID and money, but not addresses or the garage's internal notes. */
    private function redact(string $table, array $row): array
    {
        $hide = ['drivers' => ['address', 'note'], 'rickshaws' => ['note'], 'assignments' => ['note'], 'owners' => ['note']];
        foreach ($hide[$table] ?? [] as $f) {
            $row[$f] = null;
        }
        return $row;
    }

    /**
     * An invoice from a rickshaw owner (a date range, one rickshaw or all) that the garage pays.
     *  1. The OWNER creates it. The amount is the net of the listed day entries; it can be changed or deleted until it is paid.
     *  2. The GARAGE (admin/manager) marks it paid. Until the owner confirms, the payment can be withdrawn.
     *  3. The OWNER confirms the money arrived (also when the garage never marked it paid). From then on it is final, and the listed entries get their tick.
     * The garage never creates or confirms invoices. An admin's own owner row (is_self) has no second party:
     * it is paid and confirmed at once and stays editable.
     * Returns the data to store, or null when refused.
     */
    private function settlementRules(User $user, int $garageId, ?object $old, array $data, bool $deleted): ?array
    {
        $role = $user->role;
        if (! in_array($role, ['admin', 'manager', 'owner'], true)) {
            return null;
        }
        $owner = fn (?string $id) => $id ? DB::table('owners')->where('garage_id', $garageId)->where('id', $id)->where('deleted', 0)->first() : null;
        $fields = SyncSchema::tables()['settlements']['fields'];

        $ownerId = $old ? $old->owner_id : $data['owner_id'];
        if ($role === 'owner' && $ownerId !== strtolower((string) $user->owner_ref)) {
            return null;
        }
        $self = (bool) ($owner($ownerId)->is_self ?? false);
        $ownerSide = $role === 'owner' || ($role === 'admin' && $self);
        $garageSide = in_array($role, ['admin', 'manager'], true);
        $today = now()->toDateString();

        if (! $old) {
            if (! $ownerSide || ! $this->settlementValid($garageId, $data, $owner, null, true)) {
                return null;
            }
            $data['by'] = 'owner';
            $data['paid'] = $self ? 1 : 0;
            $data['paid_by'] = $self ? $user->name : null;
            $data['paid_date'] = $self ? ($data['paid_date'] ?? $today) : null;
            $data['pay_note'] = null;
            $data['confirmed'] = $self ? 1 : 0;
            $data['ack_name'] = $self ? $user->name : null;
            return $data;
        }

        if ($old->confirmed && ! $self) {
            return null; // final
        }
        if ($deleted) {
            return ($role === 'admin' || ($role === 'owner' && ! $old->paid)) ? $data : null;
        }

        $out = array_intersect_key((array) $old, $fields);
        $out['by'] = 'owner';

        // the invoice itself: owner side only, and only until the garage has paid
        if ($ownerSide && (! $old->paid || $self)) {
            $changed = false;
            foreach (['owner_id', 'rickshaw_id', 'from_date', 'to_date', 'amount', 'entry_ids', 'adjust'] as $k) {
                if ($this->differs($old->$k, $data[$k] ?? null, $fields[$k][0])) {
                    $changed = true;
                }
            }
            if ($changed && ! $this->settlementValid($garageId, $data, $owner, $old->id, false)) {
                return null;
            }
            foreach (['owner_id', 'rickshaw_id', 'from_date', 'to_date', 'amount', 'entry_ids', 'adjust', 'note'] as $k) {
                $out[$k] = $data[$k] ?? null;
            }
        }

        // the payment: garage side, until the owner has confirmed
        if ($garageSide && ! $self) {
            $wants = (int) $data['paid'];
            if ($wants && ! $old->paid) {
                $out['paid'] = 1;
                $out['paid_by'] = $user->name;
                $out['paid_date'] = $data['paid_date'] ?: $today;
                $out['pay_note'] = $data['pay_note'];
            } elseif (! $wants && $old->paid) {
                $out['paid'] = 0;
                $out['paid_by'] = $out['paid_date'] = $out['pay_note'] = null;
            } elseif ($old->paid) {
                $out['paid_date'] = $data['paid_date'] ?: $old->paid_date;
                $out['pay_note'] = $data['pay_note'];
            }
        }

        // the receipt: the real owner says the money arrived. This works even if the garage never marked it paid
        // (cash handed over, or sent without pressing the button): then the owner's confirmation counts as the payment.
        if ($role === 'owner' && ! $old->confirmed && (int) $data['confirmed']) {
            if (! $old->paid) {
                $out['paid'] = 1;
                $out['paid_by'] = null;
                $out['paid_date'] = $data['paid_date'] ?: $today;
            }
            $out['confirmed'] = 1;
            $out['ack_name'] = $user->name;
        }

        if ($self) {
            $out['paid'] = $out['confirmed'] = 1;
            $out['paid_by'] = $out['paid_by'] ?: $user->name;
            $out['paid_date'] = $out['paid_date'] ?: $today;
            $out['ack_name'] = $user->name;
        }
        return $out;
    }

    private function settlementValid(int $garageId, array $d, callable $owner, ?string $exceptId, bool $isNew): bool
    {
        if (! $owner($d['owner_id']) || $d['from_date'] > $d['to_date']) {
            return false;
        }
        if (! empty($d['rickshaw_id']) && ! DB::table('rickshaws')->where('garage_id', $garageId)->where('id', $d['rickshaw_id'])->where('owner_id', $d['owner_id'])->exists()) {
            return false;
        }

        // a carried-over difference must exist: older-format invoices that were off, not yet carried by another invoice
        $adjust = (float) ($d['adjust'] ?? 0);
        if (abs($adjust) > 0.0001) {
            $owed = $this->legacyOutstanding($garageId, $d['owner_id'], $exceptId);
            if ($adjust * $owed <= 0 || abs($adjust) > abs($owed) + 0.011) {
                return false;
            }
        }

        // the entries it bills must be this owner's, not billed twice, and add up to the amount
        $ids = json_decode((string) ($d['entry_ids'] ?? ''), true) ?: [];
        if (! $ids) {
            return abs($adjust) > 0.0001 ? abs((float) $d['amount'] - $adjust) <= 0.011 : ! $isNew;
        }
        $found = 0;
        $sum = 0.0;
        foreach (array_chunk($ids, 500) as $chunk) {
            $row = DB::table('entries as e')->leftJoin('rickshaws as r', 'r.id', '=', 'e.rickshaw_id')
                ->where('e.garage_id', $garageId)->where('e.deleted', 0)->whereIn('e.id', $chunk)
                ->whereRaw('coalesce(e.owner_id, r.owner_id) = ?', [$d['owner_id']])
                ->selectRaw('count(*) n, coalesce(sum(coalesce(e.deposit,0) - coalesce(e.garage_charge,0) - coalesce(e.expense,0) - coalesce(e.due,0)),0) s')->first();
            $found += (int) $row->n;
            $sum += (float) $row->s;
        }
        if ($found !== count($ids) || abs($sum + $adjust - (float) $d['amount']) > 0.011) {
            return false;
        }
        $wanted = array_flip($ids);
        $others = DB::table('settlements')->where('garage_id', $garageId)->where('deleted', 0)->whereNotNull('entry_ids')
            ->when($exceptId, fn ($q) => $q->where('id', '!=', $exceptId))->pluck('entry_ids');
        foreach ($others as $json) {
            foreach (json_decode($json, true) ?: [] as $eid) {
                if (isset($wanted[$eid])) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * What older-format invoices (no entry list) got wrong: the net of their date range today minus what they billed,
     * less what later invoices have already carried over. Positive = still owed to the owner.
     */
    private function legacyOutstanding(int $garageId, string $ownerId, ?string $exceptId): float
    {
        $off = 0.0;
        $rows = DB::table('settlements')->where('garage_id', $garageId)->where('owner_id', $ownerId)->where('deleted', 0)
            ->when($exceptId, fn ($q) => $q->where('id', '!=', $exceptId))->get();
        foreach ($rows as $s) {
            if ($s->entry_ids === null) {
                $net = DB::table('entries as e')->leftJoin('rickshaws as r', 'r.id', '=', 'e.rickshaw_id')
                    ->where('e.garage_id', $garageId)->where('e.deleted', 0)->whereBetween('e.entry_date', [$s->from_date, $s->to_date])
                    ->when($s->rickshaw_id, fn ($q) => $q->where('e.rickshaw_id', $s->rickshaw_id))
                    ->whereRaw('coalesce(e.owner_id, r.owner_id) = ?', [$ownerId])
                    ->sum(DB::raw('coalesce(e.deposit,0) - coalesce(e.garage_charge,0) - coalesce(e.expense,0) - coalesce(e.due,0)'));
                $off += (float) $net - (float) $s->amount;
            }
            $off -= (float) $s->adjust;
        }
        return round($off, 2);
    }

    /** Entries billed by an invoice of a real (not the admin's own) owner are frozen, so the invoice always adds up. */
    private function entryLocked(int $garageId, string $id): bool
    {
        if (! isset($this->lockedEntries[$garageId])) {
            $set = [];
            DB::table('settlements as s')->join('owners as o', 'o.id', '=', 's.owner_id')
                ->where('s.garage_id', $garageId)->where('s.deleted', 0)->where('o.is_self', 0)->whereNotNull('s.entry_ids')
                ->pluck('s.entry_ids')->each(function ($json) use (&$set) {
                    foreach (json_decode($json, true) ?: [] as $eid) {
                        $set[$eid] = true;
                    }
                });
            $this->lockedEntries[$garageId] = $set;
        }
        return isset($this->lockedEntries[$garageId][$id]);
    }

    private function refuse(string $table, ?object $existing, string $id, array &$overrides, array &$dropped): void
    {
        if ($existing) {
            $overrides[$table][] = SyncSchema::present($table, $existing);
        } else {
            $dropped[] = ['table' => $table, 'id' => $id, 'reason' => 'forbidden'];
        }
    }

    private function differs(mixed $old, mixed $new, string $type): bool
    {
        if ($old === null || $new === null) {
            return $old !== $new;
        }
        return match ($type) {
            'dec', 'sdec' => abs((float) $old - (float) $new) > 0.0001,
            'bool' => (int) $old !== (int) $new,
            default => (string) $old !== (string) $new,
        };
    }

    private function log(User $user, Garage $garage, string $table, string $id, string $action, ?object $old, array $data): void
    {
        $changes = null;
        if ($action === 'create') {
            $changes = array_filter($data, fn ($v) => $v !== null && $v !== '');
        } elseif ($action === 'update') {
            $changes = [];
            foreach ($data as $k => $v) {
                $ov = $old->$k ?? null;
                if ($this->differs($ov, $v, SyncSchema::tables()[$table]['fields'][$k][0])) {
                    $changes[$k] = [$ov, $v];
                }
            }
        }

        ActivityLog::create([
            'garage_id' => $garage->id,
            'user_id' => $user->id,
            'user_name' => $user->name,
            'action' => $action,
            'entity' => $table,
            'entity_id' => $id,
            'label' => mb_substr($this->label($table, $data, $old), 0, 250),
            'changes' => $changes ?: null,
            'created_at' => now(),
        ]);
    }

    private function label(string $table, array $data, ?object $old): string
    {
        $get = fn (string $k) => $data[$k] ?? ($old->$k ?? null);
        return match ($table) {
            'owners', 'drivers' => (string) $get('name'),
            'rickshaws' => (string) $get('number'),
            'garage_expenses' => $get('category') . ' ' . $get('amount'),
            'settlements' => $this->lookup('owners', 'name', $get('owner_id')) . ' · ' . $get('amount') . ' (' . $get('from_date') . ' → ' . $get('to_date') . ')',
            'entries' => $get('entry_date') . ' · ' . $this->lookup('rickshaws', 'number', $get('rickshaw_id')),
            'assignments' => $this->lookup('rickshaws', 'number', $get('rickshaw_id')) . ' → ' . $this->lookup('drivers', 'name', $get('driver_id')),
            default => '',
        };
    }

    private function lookup(string $table, string $col, ?string $id): string
    {
        if (! $id) {
            return '?';
        }
        return $this->nameCache[$table][$id] ??= (string) (DB::table($table)->where('id', $id)->value($col) ?? '?');
    }
}
