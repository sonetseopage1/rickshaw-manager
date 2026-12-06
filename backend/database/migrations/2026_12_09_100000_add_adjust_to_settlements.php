<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('settlements', function (Blueprint $t) {
            // difference from an older-format invoice that this invoice carries over (+ owed, - overpaid)
            $t->decimal('adjust', 12, 2)->nullable()->after('amount');
        });
    }

    public function down(): void
    {
        Schema::table('settlements', fn (Blueprint $t) => $t->dropColumn('adjust'));
    }
};
