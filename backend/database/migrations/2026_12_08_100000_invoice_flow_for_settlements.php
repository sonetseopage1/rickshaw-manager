<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/** Settlements become invoices: the owner raises them, the garage pays, the owner confirms. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('settlements', function (Blueprint $t) {
            $t->date('paid_date')->nullable()->change();  // set when the garage pays
            $t->boolean('paid')->default(false)->after('amount');
            $t->string('paid_by', 100)->nullable()->after('paid');
            $t->text('pay_note')->nullable()->after('paid_by');
        });
        // payments written under the old flow were all acknowledged or are history: count them as paid
        DB::table('settlements')->update(['paid' => 1]);
    }

    public function down(): void
    {
        Schema::table('settlements', fn (Blueprint $t) => $t->dropColumn(['paid', 'paid_by', 'pay_note']));
    }
};
