<?php

namespace Tests\Feature;

use App\Models\Garage;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class SyncTest extends TestCase
{
    use RefreshDatabase;

    /** The test app instance caches the resolved user between requests; real requests do not. */
    public function call($method, $uri, $parameters = [], $cookies = [], $files = [], $server = [], $content = null)
    {
        $this->app['auth']->forgetGuards();
        return parent::call($method, $uri, $parameters, $cookies, $files, $server, $content);
    }

    private function register(string $login = 'admin1'): array
    {
        $r = $this->postJson('/api/auth/register', [
            'name' => 'Admin', 'login' => $login, 'password' => 'secret12', 'garage_name' => 'Garage ' . $login,
        ])->assertCreated();
        return [$r->json('token'), $r->json('user.id')];
    }

    private function h(string $token): array
    {
        return ['Authorization' => "Bearer $token"];
    }

    private function rickshaw(string $number = 'R-1', ?int $ts = null): array
    {
        return ['id' => (string) Str::uuid(), 'updated_at' => $ts ?? now()->getTimestampMs(), 'deleted' => false,
            'number' => $number, 'status' => 'active', 'default_rent' => 400];
    }

    public function test_register_login_and_me(): void
    {
        [$token] = $this->register();
        $this->getJson('/api/me', $this->h($token))->assertOk()
            ->assertJsonPath('user.role', 'admin')->assertJsonPath('garage.status', 'trial');
        $this->postJson('/api/auth/login', ['login' => 'ADMIN1 ', 'password' => 'secret12'])->assertOk();
        $this->postJson('/api/auth/login', ['login' => 'admin1', 'password' => 'bad'])->assertStatus(401);
        $this->getJson('/api/me')->assertStatus(401);
    }

    public function test_push_then_pull_roundtrip_and_idempotent_retry(): void
    {
        [$token] = $this->register();
        $r = $this->rickshaw();
        $owner = ['id' => (string) Str::uuid(), 'updated_at' => now()->getTimestampMs(), 'name' => 'Owner A', 'is_self' => true];
        $payload = ['cursor' => 0, 'changes' => ['owners' => [$owner], 'rickshaws' => [$r + ['owner_id' => $owner['id']]]]];

        $res = $this->postJson('/api/sync', $payload, $this->h($token))->assertOk();
        $res->assertJsonPath('changes.rickshaws.0.number', 'R-1')->assertJsonPath('changes.rickshaws.0.default_rent', 400);
        $cursor = $res->json('cursor');
        $this->assertSame(2, $cursor);

        // retry the same push: no new sequence numbers, no duplicate log
        $this->postJson('/api/sync', $payload, $this->h($token))->assertOk();
        $this->assertSame(2, Garage::first()->sync_seq);
        $this->getJson('/api/logs', $this->h($token))->assertJsonCount(2, 'logs');

        // pull from cursor returns nothing new
        $this->postJson('/api/sync', ['cursor' => $cursor], $this->h($token))->assertJsonPath('more', false)->assertJsonCount(0, 'changes');
    }

    public function test_conflict_last_write_wins_and_override_is_returned(): void
    {
        [$token] = $this->register();
        $r = $this->rickshaw('R-1', 2000);
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$r]]], $this->h($token))->assertOk();

        $stale = $r; $stale['updated_at'] = 1000; $stale['number'] = 'OLD';
        $res = $this->postJson('/api/sync', ['cursor' => 99, 'changes' => ['rickshaws' => [$stale]]], $this->h($token))->assertOk();
        $res->assertJsonPath('overrides.rickshaws.0.number', 'R-1');

        $newer = $r; $newer['updated_at'] = 3000; $newer['number'] = 'NEW';
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$newer]]], $this->h($token))->assertOk();
        $this->assertSame('NEW', \DB::table('rickshaws')->where('id', $r['id'])->value('number'));
    }

    public function test_manager_permissions(): void
    {
        [$admin] = $this->register();
        $mgr = $this->postJson('/api/users', ['name' => 'Mgr', 'login' => 'mgr1', 'password' => 'secret12', 'role' => 'manager'], $this->h($admin))->assertCreated();
        $token = $this->postJson('/api/auth/login', ['login' => 'mgr1', 'password' => 'secret12'])->json('token');

        $rick = $this->rickshaw();
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$rick]]], $this->h($admin))->assertOk();

        // manager cannot create/alter rickshaws
        $new = $this->rickshaw('R-9');
        $res = $this->postJson('/api/sync', ['cursor' => 99, 'changes' => ['rickshaws' => [$new, array_merge($rick, ['number' => 'HACK', 'updated_at' => now()->getTimestampMs() + 5000])]]], $this->h($token))->assertOk();
        $res->assertJsonPath('dropped.0.reason', 'forbidden')->assertJsonPath('overrides.rickshaws.0.number', 'R-1');
        $this->assertSame(1, \DB::table('rickshaws')->count());

        // manager can add entries
        $entry = ['id' => (string) Str::uuid(), 'updated_at' => now()->getTimestampMs(), 'rickshaw_id' => $rick['id'], 'entry_date' => '2026-10-25', 'deposit' => 500, 'due' => 30, 'garage_charge' => 50];
        $this->postJson('/api/sync', ['changes' => ['entries' => [$entry]]], $this->h($token))->assertOk();
        $this->assertSame(1, \DB::table('entries')->count());
        $this->assertEquals(30, \DB::table('entries')->value('due'));

        // manager cannot manage users and sees only own logs
        $this->getJson('/api/users', $this->h($token))->assertForbidden();
        $this->getJson('/api/logs', $this->h($token))->assertJsonCount(1, 'logs');
        $this->getJson('/api/logs', $this->h($admin))->assertJsonCount(2, 'logs');
    }

    public function test_validation_rejects_bad_rows_and_cross_garage_ids(): void
    {
        [$a] = $this->register('a_admin');
        [$b] = $this->register('b_admin');
        $r = $this->rickshaw();
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$r]]], $this->h($a))->assertOk();

        // other garage cannot touch this id
        $evil = array_merge($r, ['number' => 'STOLEN', 'updated_at' => now()->getTimestampMs() + 9999]);
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$evil]]], $this->h($b))->assertOk()->assertJsonCount(0, 'changes');
        $this->assertSame('R-1', \DB::table('rickshaws')->where('id', $r['id'])->value('number'));

        // invalid date / missing required are dropped
        $bad = ['id' => (string) Str::uuid(), 'updated_at' => 1, 'rickshaw_id' => $r['id'], 'entry_date' => '2026-13-45'];
        $res = $this->postJson('/api/sync', ['changes' => ['entries' => [$bad]]], $this->h($a))->assertOk();
        $res->assertJsonPath('dropped.0.table', 'entries');
        $this->assertSame(0, \DB::table('entries')->count());

        // data isolation on pull
        $this->postJson('/api/sync', ['cursor' => 0], $this->h($b))->assertJsonCount(0, 'changes');
    }

    public function test_soft_delete_and_blocking_and_expiry(): void
    {
        [$token, $uid] = $this->register();
        $r = $this->rickshaw();
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$r]]], $this->h($token))->assertOk();
        $del = array_merge($r, ['deleted' => true, 'updated_at' => now()->getTimestampMs() + 10]);
        $res = $this->postJson('/api/sync', ['cursor' => 0, 'changes' => ['rickshaws' => [$del]]], $this->h($token))->assertOk();
        $res->assertJsonPath('changes.rickshaws.0.deleted', true);

        // expired: writes refused with 402, reads still fine
        Garage::first()->update(['subscription_ends_at' => now()->subDay()]);
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$this->rickshaw('R-2')]]], $this->h($token))->assertStatus(402);
        $this->postJson('/api/sync', ['cursor' => 0], $this->h($token))->assertOk()->assertJsonPath('garage.status', 'expired');

        // blocked garage
        Garage::first()->update(['is_blocked' => true, 'blocked_reason' => 'unpaid']);
        $this->getJson('/api/me', $this->h($token))->assertStatus(403)->assertJsonPath('code', 'blocked');
        $this->postJson('/api/auth/login', ['login' => 'admin1', 'password' => 'secret12'])->assertStatus(403);
    }

    public function test_plan_limit_for_rickshaws(): void
    {
        [$token] = $this->register();
        $plan = \App\Models\Plan::create(['name' => 'Tiny', 'price' => 1, 'max_rickshaws' => 1, 'duration_days' => 30]);
        Garage::first()->update(['plan_id' => $plan->id, 'is_trial' => false, 'subscription_ends_at' => now()->addMonth()]);

        $res = $this->postJson('/api/sync', ['changes' => ['rickshaws' => [$this->rickshaw('A'), $this->rickshaw('B')]]], $this->h($token))->assertOk();
        $res->assertJsonPath('dropped.0.reason', 'plan_limit');
        $this->assertSame(1, \DB::table('rickshaws')->count());
    }

    public function test_admin_user_rules(): void
    {
        [$token, $uid] = $this->register();
        $this->putJson("/api/users/$uid", ['role' => 'manager'], $this->h($token))->assertStatus(422)->assertJsonPath('code', 'last_admin');
        $this->deleteJson("/api/users/$uid", [], $this->h($token))->assertStatus(422);
    }

    public function test_rickshaw_owner_sees_only_own_data_read_only(): void
    {
        [$admin] = $this->register();
        $now = now()->getTimestampMs();
        $ownA = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Owner A'];
        $ownB = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Owner B'];
        $rA = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'number' => 'A-1', 'owner_id' => $ownA['id'], 'note' => 'secret note'];
        $rB = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'number' => 'B-1', 'owner_id' => $ownB['id']];
        $d1 = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Driver 1', 'nid' => '12345', 'phone' => '017'];
        $d2 = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Driver 2'];
        $asA = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'rickshaw_id' => $rA['id'], 'driver_id' => $d1['id'], 'start_date' => '2026-10-01'];
        $eA = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'rickshaw_id' => $rA['id'], 'owner_id' => $ownA['id'], 'entry_date' => '2026-10-02', 'deposit' => 400, 'garage_charge' => 50];
        $eB = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'rickshaw_id' => $rB['id'], 'owner_id' => $ownB['id'], 'entry_date' => '2026-10-02', 'deposit' => 999];
        $cost = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'category' => 'rent', 'amount' => 5000, 'expense_date' => '2026-10-02'];
        $this->postJson('/api/sync', ['changes' => [
            'owners' => [$ownA, $ownB], 'rickshaws' => [$rA, $rB], 'drivers' => [$d1, $d2],
            'assignments' => [$asA], 'entries' => [$eA, $eB], 'garage_expenses' => [$cost],
        ]], $this->h($admin))->assertOk();

        $this->postJson('/api/users', ['name' => 'Mr A', 'login' => 'ownera', 'password' => 'secret12', 'role' => 'owner', 'owner_ref' => $ownA['id']], $this->h($admin))
            ->assertCreated()->assertJsonPath('user.owner_ref', $ownA['id']);
        $this->postJson('/api/users', ['name' => 'X', 'login' => 'ownerx', 'password' => 'secret12', 'role' => 'owner', 'owner_ref' => (string) Str::uuid()], $this->h($admin))->assertStatus(422);

        $token = $this->postJson('/api/auth/login', ['login' => 'ownera', 'password' => 'secret12'])->assertOk()->json('token');
        $res = $this->postJson('/api/sync', ['cursor' => 0], $this->h($token))->assertOk();
        $c = $res->json('changes');

        $this->assertSame(['Owner A'], array_column($c['owners'], 'name'));
        $this->assertSame(['A-1'], array_column($c['rickshaws'], 'number'));
        $this->assertSame(['Driver 1'], array_column($c['drivers'], 'name'));
        $this->assertCount(1, $c['entries']);
        $this->assertEquals(400, $c["entries"][0]["deposit"]);
        $this->assertArrayNotHasKey('garage_expenses', $c);
        $this->assertSame('12345', $c['drivers'][0]['nid']);
        $this->assertSame('017', $c['drivers'][0]['phone']);
        $this->assertNull($c['rickshaws'][0]['note']);

        // read-only for everything except their own settlements, no logs, no staff management
        $this->postJson('/api/sync', ['changes' => ['entries' => [array_merge($eA, ['deposit' => 1, 'updated_at' => $now + 5000])]]], $this->h($token))
            ->assertOk()->assertJsonPath('overrides.entries.0.deposit', 400);
        $this->assertEquals(400, \DB::table('entries')->where('id', $eA['id'])->value('deposit'));
        $this->getJson('/api/logs', $this->h($token))->assertForbidden();
        $this->getJson('/api/users', $this->h($token))->assertForbidden();

        // a driver newly assigned to Owner A's rickshaw reaches the owner even though the driver row is old
        $asB = ['id' => (string) Str::uuid(), 'updated_at' => $now + 10, 'rickshaw_id' => $rA['id'], 'driver_id' => $d2['id'], 'start_date' => '2026-10-20'];
        $this->postJson('/api/sync', ['changes' => ['assignments' => [$asB]]], $this->h($admin))->assertOk();
        $res2 = $this->postJson('/api/sync', ['cursor' => $res->json('cursor')], $this->h($token))->assertOk();
        $this->assertContains('Driver 2', array_column($res2->json('changes.drivers'), 'name'));
    }

    public function test_owner_invoices_garage_pays_owner_confirms(): void
    {
        [$admin] = $this->register();
        $now = now()->getTimestampMs();
        $id = fn () => (string) Str::uuid();
        $oA = ['id' => $id(), 'updated_at' => $now, 'name' => 'Owner A'];
        $oB = ['id' => $id(), 'updated_at' => $now, 'name' => 'Owner B'];
        $me = ['id' => $id(), 'updated_at' => $now, 'name' => 'Me', 'is_self' => true];
        $rA = ['id' => $id(), 'updated_at' => $now, 'number' => 'A-1', 'owner_id' => $oA['id']];
        $rB = ['id' => $id(), 'updated_at' => $now, 'number' => 'B-1', 'owner_id' => $oB['id']];
        $rM = ['id' => $id(), 'updated_at' => $now, 'number' => 'M-1', 'owner_id' => $me['id']];
        $E = fn ($r, $o, $d, $dep = 500) => ['id' => $id(), 'updated_at' => $now, 'rickshaw_id' => $r['id'], 'owner_id' => $o['id'], 'entry_date' => $d, 'deposit' => $dep, 'garage_charge' => 100];
        $e1 = $E($rA, $oA, '2026-10-02'); $e2 = $E($rA, $oA, '2026-10-03', 450); $eB = $E($rB, $oB, '2026-10-02'); $eM = $E($rM, $me, '2026-10-02');
        $this->postJson('/api/sync', ['changes' => ['owners' => [$oA, $oB, $me], 'rickshaws' => [$rA, $rB, $rM], 'entries' => [$e1, $e2, $eB, $eM]]], $this->h($admin))->assertOk();
        $this->postJson('/api/users', ['name' => 'Mr A', 'login' => 'sownera', 'password' => 'secret12', 'role' => 'owner', 'owner_ref' => $oA['id']], $this->h($admin))->assertCreated();
        $this->postJson('/api/users', ['name' => 'Mgr', 'login' => 'smgr', 'password' => 'secret12', 'role' => 'manager'], $this->h($admin))->assertCreated();
        $this->postJson('/api/users', ['name' => 'Pal', 'login' => 'spartner', 'password' => 'secret12', 'role' => 'partner'], $this->h($admin))->assertCreated();
        $owner = $this->postJson('/api/auth/login', ['login' => 'sownera', 'password' => 'secret12'])->json('token');
        $mgr = $this->postJson('/api/auth/login', ['login' => 'smgr', 'password' => 'secret12'])->json('token');
        $partner = $this->postJson('/api/auth/login', ['login' => 'spartner', 'password' => 'secret12'])->json('token');

        $S = ['id' => $id(), 'updated_at' => $now + 100, 'owner_id' => $oA['id'], 'from_date' => '2026-10-01', 'to_date' => '2026-10-07', 'amount' => 750,
            'by' => 'owner', 'entry_ids' => [$e1['id'], $e2['id']]];
        $push = fn (string $tok, array $rows) => $this->postJson('/api/sync', ['changes' => ['settlements' => $rows]], $this->h($tok));
        $row = fn (string $sid) => \DB::table('settlements')->where('id', $sid)->first();

        // the garage does not create invoices
        $push($admin, [$S])->assertOk();
        $push($mgr, [$S])->assertOk();
        $this->assertNull($row($S['id']));

        // the owner does, but only for their own entries and with the right amount
        $push($owner, [array_merge($S, ['id' => $id(), 'amount' => 999])])->assertOk();
        $push($owner, [array_merge($S, ['id' => $id(), 'entry_ids' => [$e1['id'], $eB['id']], 'amount' => 750])])->assertOk();
        $push($owner, [array_merge($S, ['id' => $id(), 'owner_id' => $oB['id'], 'entry_ids' => [$eB['id']], 'amount' => 400])])->assertOk();
        $this->assertSame(0, \DB::table('settlements')->count());
        $push($owner, [$S])->assertOk();
        $this->assertSame(0, (int) $row($S['id'])->paid);
        $this->assertSame(0, (int) $row($S['id'])->confirmed);

        // the garage cannot change the invoice, only pay it
        $push($mgr, [array_merge($S, ['amount' => 1, 'updated_at' => $now + 160])])->assertOk();
        $this->assertEquals(750, $row($S['id'])->amount);
        // invoiced entries are frozen
        $this->postJson('/api/sync', ['changes' => ['entries' => [array_merge($e1, ['deposit' => 999, 'updated_at' => $now + 170])]]], $this->h($admin))->assertOk();
        $this->assertEquals(500, \DB::table('entries')->where('id', $e1['id'])->value('deposit'));

        // the garage pays
        $push($mgr, [array_merge($S, ['paid' => true, 'paid_date' => '2026-10-09', 'pay_note' => 'bKash', 'updated_at' => $now + 200])])->assertOk();
        $this->assertSame(1, (int) $row($S['id'])->paid);
        $this->assertSame('Mgr', $row($S['id'])->paid_by);
        $this->assertSame('2026-10-09', substr($row($S['id'])->paid_date, 0, 10));
        // the owner cannot change or delete it once paid, the garage cannot confirm
        $push($owner, [array_merge($S, ['amount' => 1, 'paid' => true, 'updated_at' => $now + 250])])->assertOk();
        $this->assertEquals(750, $row($S['id'])->amount);
        $push($owner, [array_merge($S, ['deleted' => true, 'updated_at' => $now + 260])])->assertOk();
        $this->assertSame(0, (int) $row($S['id'])->deleted);
        $push($mgr, [array_merge($S, ['paid' => true, 'confirmed' => true, 'updated_at' => $now + 270])])->assertOk();
        $this->assertSame(0, (int) $row($S['id'])->confirmed);

        // the owner confirms the money arrived: final for everybody
        $push($owner, [array_merge($S, ['confirmed' => true, 'updated_at' => $now + 300])])->assertOk();
        $this->assertSame(1, (int) $row($S['id'])->confirmed);
        $this->assertSame('Mr A', $row($S['id'])->ack_name);
        $push($mgr, [array_merge($S, ['paid' => false, 'updated_at' => $now + 400])])->assertOk();
        $push($admin, [array_merge($S, ['deleted' => true, 'updated_at' => $now + 410])])->assertOk();
        $push($owner, [array_merge($S, ['confirmed' => false, 'amount' => 5, 'updated_at' => $now + 420])])->assertOk();
        $this->assertSame(1, (int) $row($S['id'])->paid);
        $this->assertSame(0, (int) $row($S['id'])->deleted);
        $this->assertEquals(750, $row($S['id'])->amount);
        $this->assertSame(1, (int) $row($S['id'])->confirmed);

        // a late entry on a settled day is allowed; the next invoice takes it. The garage can un-pay until confirmed.
        $late = $E($rA, $oA, '2026-10-05', 300);
        $this->postJson('/api/sync', ['changes' => ['entries' => [$late]]], $this->h($admin))->assertOk();
        $S2 = array_merge($S, ['id' => $id(), 'updated_at' => $now + 500, 'from_date' => '2026-10-08', 'to_date' => '2026-10-20', 'amount' => 200, 'entry_ids' => [$late['id']]]);
        $push($owner, [$S2])->assertOk();
        $this->assertNotNull($row($S2['id']));
        $push($mgr, [array_merge($S2, ['paid' => true, 'updated_at' => $now + 510])]);
        $this->assertSame(1, (int) $row($S2['id'])->paid);
        $push($mgr, [array_merge($S2, ['paid' => false, 'updated_at' => $now + 520])]);
        $this->assertSame(0, (int) $row($S2['id'])->paid);
        $push($owner, [array_merge($S2, ['deleted' => true, 'updated_at' => $now + 530])])->assertOk();
        $this->assertSame(1, (int) $row($S2['id'])->deleted);

        // money handed over without the garage pressing "paid": the owner can still confirm it
        $e3 = $E($rA, $oA, '2026-10-06', 350);
        $this->postJson('/api/sync', ['changes' => ['entries' => [$e3]]], $this->h($admin))->assertOk();
        $S3 = array_merge($S, ['id' => $id(), 'updated_at' => $now + 540, 'from_date' => '2026-10-06', 'to_date' => '2026-10-06', 'amount' => 250, 'entry_ids' => [$e3['id']]]);
        $push($owner, [$S3])->assertOk();
        $push($owner, [array_merge($S3, ['confirmed' => true, 'updated_at' => $now + 550])])->assertOk();
        $this->assertSame(1, (int) $row($S3['id'])->confirmed);
        $this->assertSame(1, (int) $row($S3['id'])->paid);
        $this->assertNull($row($S3['id'])->paid_by);
        $push($mgr, [array_merge($S3, ['paid' => false, 'updated_at' => $now + 560])])->assertOk();
        $this->assertSame(1, (int) $row($S3['id'])->paid);

        // an admin who is also an owner invoices themselves: paid and confirmed at once, entries stay editable
        $self = ['id' => $id(), 'updated_at' => $now + 600, 'owner_id' => $me['id'], 'from_date' => '2026-10-01', 'to_date' => '2026-10-07', 'amount' => 400, 'by' => 'owner', 'entry_ids' => [$eM['id']]];
        $push($admin, [$self])->assertOk();
        $this->assertSame(1, (int) $row($self['id'])->confirmed);
        $this->assertSame(1, (int) $row($self['id'])->paid);
        $this->postJson('/api/sync', ['changes' => ['entries' => [array_merge($eM, ['deposit' => 450, 'updated_at' => $now + 610])]]], $this->h($admin))->assertOk();
        $this->assertEquals(450, \DB::table('entries')->where('id', $eM['id'])->value('deposit'));

        // visibility: owners see only their own invoices, the partner sees all and changes nothing
        $this->assertCount(3, $this->postJson('/api/sync', ['cursor' => 0], $this->h($owner))->json('changes.settlements'));
        $this->assertCount(4, $this->postJson('/api/sync', ['cursor' => 0], $this->h($partner))->json('changes.settlements'));
        $this->postJson('/api/sync', ['changes' => ['settlements' => [$S]]], $this->h($partner))->assertStatus(403);
    }

    public function test_invoice_can_carry_the_difference_of_an_older_format_invoice(): void
    {
        [$admin] = $this->register();
        $now = now()->getTimestampMs();
        $id = fn () => (string) Str::uuid();
        $oA = ['id' => $id(), 'updated_at' => $now, 'name' => 'Owner A'];
        $rA = ['id' => $id(), 'updated_at' => $now, 'number' => 'A-1', 'owner_id' => $oA['id']];
        $E = fn ($d, $dep) => ['id' => $id(), 'updated_at' => $now, 'rickshaw_id' => $rA['id'], 'owner_id' => $oA['id'], 'entry_date' => $d, 'deposit' => $dep, 'garage_charge' => 100];
        $old1 = $E('2026-10-02', 500); $old2 = $E('2026-10-03', 550); $new1 = $E('2026-10-20', 600);
        $this->postJson('/api/sync', ['changes' => ['owners' => [$oA], 'rickshaws' => [$rA], 'entries' => [$old1, $old2, $new1]]], $this->h($admin))->assertOk();
        $this->postJson('/api/users', ['name' => 'Mr A', 'login' => 'adjowner', 'password' => 'secret12', 'role' => 'owner', 'owner_ref' => $oA['id']], $this->h($admin))->assertCreated();
        $owner = $this->postJson('/api/auth/login', ['login' => 'adjowner', 'password' => 'secret12'])->json('token');
        $garage = \DB::table('garages')->value('id');
        // an invoice written by the older app: no entry list, 800 billed while the days net 850
        \DB::table('settlements')->insert(['id' => $id(), 'garage_id' => $garage, 'updated_at' => $now, 'server_ts' => 99, 'deleted' => 0, 'owner_id' => $oA['id'],
            'from_date' => '2026-10-01', 'to_date' => '2026-10-10', 'paid_date' => '2026-10-11', 'amount' => 800, 'paid' => 1, 'by' => 'garage', 'confirmed' => 1]);

        $S = fn (array $x = []) => $x + ['id' => $id(), 'updated_at' => $now + 10, 'owner_id' => $oA['id'], 'from_date' => '2026-10-11', 'to_date' => '2026-10-31', 'by' => 'owner',
            'amount' => 500, 'adjust' => 50, 'entry_ids' => [$new1['id']]];
        $push = fn (array $row) => $this->postJson('/api/sync', ['changes' => ['settlements' => [$row]]], $this->h($owner))->assertOk();

        $push($S(['id' => $id(), 'adjust' => 80, 'amount' => 530]));   // more than the 50 that is owed
        $push($S(['id' => $id(), 'adjust' => 50, 'amount' => 500]));   // entries 500 + 50 would be 550
        $this->assertSame(1, \DB::table('settlements')->count());
        $ok = $S(['amount' => 550]);
        $push($ok);
        $this->assertSame(2, \DB::table('settlements')->count());
        $this->assertEquals(50, \DB::table('settlements')->where('id', $ok['id'])->value('adjust'));

        // the same difference cannot be carried twice
        $e2 = $E('2026-10-25', 300);
        $this->postJson('/api/sync', ['changes' => ['entries' => [$e2]]], $this->h($admin))->assertOk();
        $push($S(['id' => $id(), 'entry_ids' => [$e2['id']], 'amount' => 250]));
        $this->assertSame(2, \DB::table('settlements')->count());
        $push($S(['id' => $id(), 'entry_ids' => [$e2['id']], 'adjust' => 0, 'amount' => 200]));
        $this->assertSame(3, \DB::table('settlements')->count());
    }

    public function test_profile_pictures_driver_photos_and_nid_scans(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        [$admin] = $this->register();
        [$other] = $this->register('other_admin');
        $img = fn () => \Illuminate\Http\UploadedFile::fake()->image('p.jpg', 120, 120)->size(40);
        $now = now()->getTimestampMs();

        // avatar: upload, then attach to the profile
        $avatar = (string) Str::uuid();
        $this->post('/api/files', ['id' => $avatar, 'kind' => 'avatar', 'file' => $img()], $this->h($admin) + ['Accept' => 'application/json'])->assertCreated();
        $this->putJson('/api/me', ['avatar_id' => (string) Str::uuid()], $this->h($admin))->assertStatus(422);
        $this->putJson('/api/me', ['avatar_id' => $avatar], $this->h($admin))->assertOk()->assertJsonPath('user.avatar_id', $avatar);
        $this->get("/api/files/$avatar", $this->h($admin))->assertOk();
        $this->get("/api/files/$avatar", $this->h($other))->assertNotFound(); // other garage

        // driver with photo + NID images (uploaded by an admin, then read by a manager)
        $photo = (string) Str::uuid(); $front = (string) Str::uuid(); $back = (string) Str::uuid();
        foreach ([[$photo, 'driver_photo'], [$front, 'nid_front'], [$back, 'nid_back']] as [$fid, $kind]) {
            $this->post('/api/files', ['id' => $fid, 'kind' => $kind, 'file' => $img()], $this->h($admin) + ['Accept' => 'application/json'])->assertCreated();
        }
        $driver = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Photo Driver', 'photo_id' => $photo, 'nid_front_id' => $front, 'nid_back_id' => $back];
        $this->postJson('/api/sync', ['changes' => ['drivers' => [$driver]]], $this->h($admin))->assertOk()
            ->assertJsonPath('changes.drivers.0.nid_front_id', $front);

        $this->postJson('/api/users', ['name' => 'Mgr', 'login' => 'mgrphoto', 'password' => 'secret12', 'role' => 'manager'], $this->h($admin))->assertCreated();
        $mgr = $this->postJson('/api/auth/login', ['login' => 'mgrphoto', 'password' => 'secret12'])->json('token');
        $this->get("/api/files/$front", $this->h($mgr))->assertOk();
        $newFront = (string) Str::uuid();
        $this->post('/api/files', ['id' => $newFront, 'kind' => 'nid_front', 'file' => $img()], $this->h($mgr) + ['Accept' => 'application/json'])->assertCreated();

        // a rickshaw owner sees the photo but never the NID scans
        $own = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Owner P'];
        $rick = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'number' => 'P-1', 'owner_id' => $own['id']];
        $asg = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'rickshaw_id' => $rick['id'], 'driver_id' => $driver['id'], 'start_date' => '2026-10-01'];
        $this->postJson('/api/sync', ['changes' => ['owners' => [$own], 'rickshaws' => [$rick], 'assignments' => [$asg]]], $this->h($admin))->assertOk();
        $this->postJson('/api/users', ['name' => 'Owner P', 'login' => 'ownerphoto', 'password' => 'secret12', 'role' => 'owner', 'owner_ref' => $own['id']], $this->h($admin))->assertCreated();
        $ot = $this->postJson('/api/auth/login', ['login' => 'ownerphoto', 'password' => 'secret12'])->json('token');
        $d = $this->postJson('/api/sync', ['cursor' => 0], $this->h($ot))->json('changes.drivers.0');
        $this->assertSame($photo, $d['photo_id']);
        $this->assertSame($front, $d['nid_front_id']);
        $this->assertNull($d['address']);
        $this->get("/api/files/$photo", $this->h($ot))->assertOk();
        $this->get("/api/files/$front", $this->h($ot))->assertOk();
        $this->post('/api/files', ['id' => (string) Str::uuid(), 'kind' => 'nid_front', 'file' => $img()], $this->h($ot) + ['Accept' => 'application/json'])->assertForbidden();
        $this->post('/api/files', ['id' => (string) Str::uuid(), 'kind' => 'driver_photo', 'file' => $img()], $this->h($ot) + ['Accept' => 'application/json'])->assertForbidden();
        $this->post('/api/files', ['id' => (string) Str::uuid(), 'kind' => 'avatar', 'file' => $img()], $this->h($ot) + ['Accept' => 'application/json'])->assertCreated();

        // only images are accepted
        $txt = \Illuminate\Http\UploadedFile::fake()->create('x.txt', 5, 'text/plain');
        $this->post('/api/files', ['id' => (string) Str::uuid(), 'kind' => 'avatar', 'file' => $txt], $this->h($admin) + ['Accept' => 'application/json'])->assertStatus(422);
    }

    public function test_partner_sees_everything_but_changes_nothing(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        [$admin] = $this->register();
        $now = now()->getTimestampMs();
        $img = fn () => \Illuminate\Http\UploadedFile::fake()->image('p.jpg', 100, 100)->size(30);
        $own = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Partner Self', 'is_self' => true];
        $rick = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'number' => 'P-1', 'owner_id' => $own['id']];
        $front = (string) Str::uuid();
        $drv = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'name' => 'Drv', 'nid' => '555', 'address' => 'street', 'nid_front_id' => $front];
        $cost = ['id' => (string) Str::uuid(), 'updated_at' => $now, 'category' => 'rent', 'amount' => 900, 'expense_date' => '2026-10-02'];
        $this->post('/api/files', ['id' => $front, 'kind' => 'nid_front', 'file' => $img()], $this->h($admin) + ['Accept' => 'application/json'])->assertCreated();
        $this->postJson('/api/sync', ['changes' => ['owners' => [$own], 'rickshaws' => [$rick], 'drivers' => [$drv], 'garage_expenses' => [$cost]]], $this->h($admin))->assertOk();

        // the partner may point to an owner record (their own rickshaws); it is optional
        $this->postJson('/api/users', ['name' => 'Partner', 'login' => 'partner1', 'password' => 'secret12', 'role' => 'partner', 'owner_ref' => $own['id']], $this->h($admin))
            ->assertCreated()->assertJsonPath('user.role', 'partner')->assertJsonPath('user.owner_ref', $own['id']);
        $this->postJson('/api/users', ['name' => 'Partner Two', 'login' => 'partner2', 'password' => 'secret12', 'role' => 'partner'], $this->h($admin))
            ->assertCreated()->assertJsonPath('user.owner_ref', null);
        $this->postJson('/api/users', ['name' => 'Bad', 'login' => 'partner3', 'password' => 'secret12', 'role' => 'partner', 'owner_ref' => (string) Str::uuid()], $this->h($admin))->assertStatus(422);

        $pt = $this->postJson('/api/auth/login', ['login' => 'partner1', 'password' => 'secret12'])->assertOk()->json('token');

        // sees all of it: other owners, garage costs, NID
        $c = $this->postJson('/api/sync', ['cursor' => 0], $this->h($pt))->assertOk()->json('changes');
        $this->assertSame('street', $c['drivers'][0]['address']);
        $this->assertSame($front, $c['drivers'][0]['nid_front_id']);
        $this->assertSame(900.0, (float) $c['garage_expenses'][0]['amount']);
        $this->get("/api/files/$front", $this->h($pt))->assertOk();

        // but cannot write anything
        $this->postJson('/api/sync', ['changes' => ['rickshaws' => [array_merge($rick, ['number' => 'HACK', 'updated_at' => $now + 9000])]]], $this->h($pt))->assertStatus(403);
        $this->assertSame('P-1', \DB::table('rickshaws')->where('id', $rick['id'])->value('number'));
        $this->post('/api/files', ['id' => (string) Str::uuid(), 'kind' => 'nid_front', 'file' => $img()], $this->h($pt) + ['Accept' => 'application/json'])->assertForbidden();
        $this->post('/api/files', ['id' => (string) Str::uuid(), 'kind' => 'avatar', 'file' => $img()], $this->h($pt) + ['Accept' => 'application/json'])->assertCreated();
        $this->putJson('/api/garage', ['name' => 'Renamed'], $this->h($pt))->assertForbidden();
        $this->postJson('/api/users', ['name' => 'X', 'login' => 'sneaky', 'password' => 'secret12', 'role' => 'admin'], $this->h($pt))->assertForbidden();
        $this->putJson('/api/users/1', ['role' => 'manager'], $this->h($pt))->assertForbidden();

        // may look at the staff list and the whole activity log
        $this->getJson('/api/users', $this->h($pt))->assertOk()->assertJsonCount(3, 'users');
        $this->getJson('/api/logs', $this->h($pt))->assertOk();
        $this->assertGreaterThan(1, count($this->getJson('/api/logs', $this->h($pt))->json('logs')));

        // may change their own password
        $this->putJson('/api/me/password', ['current_password' => 'secret12', 'password' => 'newsecret1'], $this->h($pt))->assertOk();
    }

    public function test_super_admin_panel_and_install_lock(): void
    {
        $this->register();
        config(['app.install_key' => 'k3y']);
        $lock = sys_get_temp_dir() . '/rm-test-installed-' . uniqid() . '.lock';
        config(['app.install_lock' => $lock]);
        $this->post('/install', ['install_key' => 'wrong', 'name' => 'S', 'login' => 'super', 'password' => 'superpass1'])->assertSessionHasErrors('install_key');
        $this->post('/install', ['install_key' => 'k3y', 'name' => 'S', 'login' => 'super', 'password' => 'superpass1'])->assertRedirect('/admin/login');
        $this->get('/install')->assertNotFound();
        @unlink($lock);

        $this->get('/admin')->assertRedirect('/admin/login');
        $this->post('/admin/login', ['login' => 'admin1', 'password' => 'secret12'])->assertSessionHasErrors();
        $this->post('/admin/login', ['login' => 'super', 'password' => 'superpass1'])->assertRedirect('/admin');

        foreach (['/admin', '/admin/garages', '/admin/users', '/admin/plans', '/admin/payments', '/admin/settings'] as $url) {
            $this->get($url)->assertOk();
        }
        $garage = Garage::first();
        $this->get("/admin/garages/{$garage->id}")->assertOk();

        $now = now()->toDateString();
        $row = ['garage_id' => $garage->id, 'updated_at' => 1, 'deleted' => 0];
        \DB::table('owners')->insert($row + ['id' => 'o1', 'name' => 'Owner Acc']);
        \DB::table('rickshaws')->insert($row + ['id' => 'r1', 'number' => 'ACC-77', 'owner_id' => 'o1']);
        \DB::table('entries')->insert($row + ['id' => 'e1', 'rickshaw_id' => 'r1', 'owner_id' => 'o1', 'entry_date' => $now, 'deposit' => 500, 'garage_charge' => 100, 'expense' => 50, 'due' => 20]);
        \DB::table('garage_expenses')->insert($row + ['id' => 'g1', 'category' => 'rent', 'amount' => 30, 'expense_date' => $now]);
        $this->get("/admin/garages/{$garage->id}/accounts")->assertOk()
            ->assertSee('ACC-77')->assertSee('Owner Acc')->assertSee('৳500')->assertSee('৳330')->assertSee('৳70');

        $plan = \App\Models\Plan::first();
        $this->post("/admin/garages/{$garage->id}/payment", ['plan_id' => $plan->id, 'months' => 2, 'amount' => 600, 'method' => 'bkash'])->assertSessionHasNoErrors();
        $garage->refresh();
        $this->assertSame('active', $garage->status());
        // app update: super admin uploads an APK and the app settings expose it
        $apk = \Illuminate\Http\UploadedFile::fake()->create('app-debug.apk', 50);
        $this->put('/admin/settings', [
            'trial_days' => 14, 'currency' => '৳', 'registration_open' => 1,
            'app_build' => 7, 'app_min_build' => 3, 'app_notes' => 'New register', 'apk' => $apk,
        ])->assertSessionHasNoErrors();
        $token = $this->postJson('/api/auth/login', ['login' => 'admin1', 'password' => 'secret12'])->assertOk();
        $token->assertJsonPath('settings.app_build', 7)->assertJsonPath('settings.app_min_build', 3);
        $this->assertStringContainsString('rickshaw-manager-7.apk', $token->json('settings.app_apk_url'));
        $this->assertFileExists(public_path('downloads/rickshaw-manager-7.apk'));
        @unlink(public_path('downloads/rickshaw-manager-7.apk'));

        $this->post("/admin/garages/{$garage->id}/block", ['reason' => 'x'])->assertSessionHasNoErrors();
        $this->assertSame('blocked', $garage->fresh()->status());

        // garage users cannot use the super panel
        $token = $this->postJson('/api/auth/login', ['login' => 'super', 'password' => 'superpass1'])->assertStatus(401);
    }
}
