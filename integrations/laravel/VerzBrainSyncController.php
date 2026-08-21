<?php

namespace App\Http\Controllers;

use App\Models\Client;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * ============================================================================
 * DEAD. DO NOT INSTALL THIS. The endpoint it posts to no longer exists.
 * ============================================================================
 *
 * Written 2026-08-14 as part of the Phase 1 scaffold and never changed since.
 * It POSTs to `/api/integrations/laravel/sync`, which was **DELETED** in
 * migration 0010, for two reasons that are both still true:
 *
 *   1. It upserted on `clients.laravel_client_id` and
 *      `websites.laravel_project_id`. Those columns were structurally
 *      impossible to populate — Laravel has **no clients table** and no
 *      project id column, only `client_name`/`client_email` denormalised onto
 *      every `maintenances` row — so they were 0% populated and were dropped.
 *   2. It swallowed every write error silently.
 *
 * **THE DIRECTION WAS ALSO WRONG.** The architecture settled on Laravel being
 * PULLED from, not pushing: `apps/web/scripts/sync-laravel.mjs` reads over a
 * cPanel-granted SELECT-only MySQL user. That was deliberate, and the reason
 * is this file — a push design means deploying code into the live Laravel app
 * and needing a Laravel developer for every future schema change. The pull
 * needs neither.
 *
 * Installing this on the Laravel side would POST client data into a 404, log a
 * warning, and look like it was working.
 *
 * Kept rather than deleted so nobody re-derives the idea, the same convention
 * as `docs/ARCHITECTURE.md` and the superseded SLA document. Delete it freely
 * — nothing references it.
 *
 * ---- original header, for the record ----
 *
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
