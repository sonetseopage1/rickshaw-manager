<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('settlements', function (Blueprint $t) {
            // the day entries this payment settled (JSON list of ids); once acknowledged they are locked
            $t->longText('entry_ids')->nullable()->after('note');
        });
    }

    public function down(): void
    {
        Schema::table('settlements', fn (Blueprint $t) => $t->dropColumn('entry_ids'));
    }
};
