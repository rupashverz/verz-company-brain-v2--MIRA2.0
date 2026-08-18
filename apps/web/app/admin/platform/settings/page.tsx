import { Lock } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { refreshSettings, settingOrEnv, settingSource } from "@/lib/settings";
import { PageHeader } from "@/components/ui/section";
import { Panel, Callout } from "@/components/ui/panel";
import { SettingsForm, type SettingRow } from "./settings-form";

export const dynamic = "force-dynamic";

/**
 * Settings — the policy this system runs on, without a deploy. §2.12.2.
 *
 * Open since 2026-08-16 as §2.5.6, and the reason it moved to the top of the
 * list is that changing who may use MIRA was a git push. It took minutes, it
 * needed somebody who can deploy, and nothing anywhere recorded that it had
 * happened. Every other decision in this console has been audited since day
 * one; the one that decides who reaches client data was not.
 *
 * WHAT IS NOT HERE IS AS DELIBERATE AS WHAT IS. Secrets stay in the
 * environment: this table is safe to read in a database backup, which is the
 * same rule `model_providers` follows by storing the NAME of an env var and
 * never its value.
 */
export default async function SettingsPage() {
  await requireAdmin();

  const supabase = supabaseService();
  // Force, because this page must show what is true now rather than what was
  // true up to thirty seconds ago — somebody is here to change something.
  await refreshSettings(true);

  const { data: rows, error } = await supabase
    .from("settings")
    .select("key, value, value_type, allowed_values, category, label, description, is_security, sort_order, updated_at, updated_by")
    .order("sort_order");

  const editorIds = [...new Set((rows ?? []).map((r) => r.updated_by).filter(Boolean))];
  const { data: editors } = editorIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", editorIds)
    : { data: [] };
  const editorName = Object.fromEntries((editors ?? []).map((e) => [e.id, e.full_name]));

  const settings: SettingRow[] = (rows ?? []).map((r) => ({
    key: r.key,
    value: r.value,
    value_type: r.value_type,
    allowed_values: r.allowed_values,
    category: r.category,
    label: r.label,
    description: r.description,
    is_security: r.is_security,
    updated_at: r.updated_at,
    updated_by_name: editorName[r.updated_by ?? ""] ?? null,
    // Resolved through the SAME functions the running application uses, so this
    // screen cannot tell you one thing while the reasoner does another.
    effective: settingOrEnv(r.key),
    source: settingSource(r.key),
  }));

  return (
    <>
      <PageHeader
        title="Settings"
        description="The policy this system runs on. Every change here takes effect within thirty seconds, on every channel, and is recorded in the audit log with your name against it."
      />

      {error && (
        <Callout tone="danger" className="mb-4">
          Could not read the settings table: {error.message}. If this says the relation does not
          exist, migration 0061 has not been applied yet.
        </Callout>
      )}

      {!error && !settings.length && (
        <Callout tone="warning" className="mb-4">
          The settings table is empty. Migration 0061 seeds it, so this usually means the migration
          ran but its seed did not.
        </Callout>
      )}

      <SettingsForm settings={settings} />

      <Panel className="mt-4" title="Managed in the environment, on purpose" bodyClassName="p-3">
        <div className="flex items-start gap-2">
          <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="space-y-2 text-[13px] leading-relaxed text-muted-foreground">
            <p>
              <code className="text-foreground">BRAIN_ALLOWED_EMAIL_DOMAINS</code> decides which
              inbox domains may sign in, and it is deliberately not on this page. It is read by{" "}
              <code>isAllowedEmail</code>, which <code>middleware.ts</code> imports, and middleware
              runs on the Edge on every single request. Serving it from Postgres would mean a
              database round trip per request, or a cache that can be stale about who may sign in.
              The same reasoning keeps the admin capability check out of middleware.
            </p>
            <p>
              Every API key is also environment-only. This table is safe to read in a database
              backup, and it stays that way by never holding a secret.
            </p>
          </div>
        </div>
      </Panel>
    </>
  );
}
