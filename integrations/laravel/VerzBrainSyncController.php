<?php

namespace App\Http\Controllers;

use App\Models\Client;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Stub controller for Laravel -> Company Brain sync (see README.md in this
 * folder for the design). Wire this up to `App\Models\Client` and
 * `App\Models\Website` (or your actual model names) and either:
 *   - call `sync()` from a scheduled command (recommended for Phase 1), or
 *   - call it from model observers for near-real-time sync later.
 *
 * This file is a starting point, not production code — it assumes Client
 * has a `websites()` relation and adjust field names to match your schema.
 */
class VerzBrainSyncController extends Controller
{
    public function sync(): void
    {
        $brainUrl = config('services.company_brain.url'); // e.g. https://brain.verzdesign.com/api/integrations/laravel/sync
        $token = config('services.company_brain.token');

        if (! $brainUrl || ! $token) {
            Log::warning('Company Brain sync skipped: missing config services.company_brain.url/token');
            return;
        }

        $clients = Client::where('status', 'active')->with('websites')->get();

        $payload = [
            'clients' => $clients->map(fn (Client $c) => [
                'laravel_client_id' => (string) $c->id,
                'name' => $c->name,
                'company_registration' => $c->company_registration ?? null,
                'status' => $c->status ?? 'active',
            ])->values(),

            'websites' => $clients->flatMap(fn (Client $c) => $c->websites->map(fn ($w) => [
                'laravel_project_id' => (string) $w->id,
                'laravel_client_id' => (string) $c->id,
                'name' => $w->name,
                'primary_url' => $w->url ?? $w->primary_url,
                'technology' => $w->technology ?? null,
                'status' => $w->status ?? 'live',
            ]))->values(),
        ];

        $response = Http::withToken($token)
            ->timeout(30)
            ->post($brainUrl, $payload);

        if ($response->failed()) {
            Log::error('Company Brain sync failed', [
                'status' => $response->status(),
                'body' => $response->body(),
            ]);
            return;
        }

        Log::info('Company Brain sync succeeded', $response->json());
    }
}

// Scheduler registration (add to app/Console/Kernel.php):
//
//   $schedule->call(function () {
//       app(\App\Http\Controllers\VerzBrainSyncController::class)->sync();
//   })->everyFifteenMinutes();
