<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Money the garage hands over to a rickshaw owner. One row covers a date range (optionally one rickshaw);
 * the other side acknowledges it ("confirmed") before the days count as received.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('settlements', function (Blueprint $t) {
            $t->char('id', 36)->primary();
            $t->unsignedBigInteger('garage_id');
            $t->unsignedBigInteger('updated_at');
            $t->unsignedBigInteger('server_ts')->default(0);
            $t->boolean('deleted')->default(false);
            $t->unsignedBigInteger('updated_by')->nullable();
            $t->index(['garage_id', 'server_ts']);

            $t->char('owner_id', 36);
            $t->char('rickshaw_id', 36)->nullable();   // null = all of the owner's rickshaws
            $t->date('from_date');
            $t->date('to_date');
            $t->date('paid_date');
            $t->decimal('amount', 12, 2)->default(0);
            $t->string('by', 8)->default('garage');   // who wrote it down: garage | owner
            $t->boolean('confirmed')->default(false); // acknowledged by the other side
            $t->string('ack_name', 100)->nullable();
            $t->text('note')->nullable();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('settlements');
    }
};
