-- 0036 — every prompt change, kept.
--
-- WHY
--
-- MIRA's system prompt and its introduction both live in TypeScript
-- (`lib/brain/reasoner.ts`, `lib/brain/introduction.ts`), so changing a single
-- sentence is a deploy. Rupash asked for the console to cover this: "Backend
-- should have more features and you need to think throughly to cover
-- everything."
--
-- But making a prompt editable without keeping history would be a downgrade,
-- not an upgrade. Right now every wording change is a git commit — attributable,
-- diffable, revertable. Move it to a database column and all three properties
-- vanish: a bad edit silently degrades every answer, nobody can say what
-- changed or when, and the only way back is remembering what it used to say.
--
-- A prompt regression is invisible in a way a code regression is not. Nothing
-- throws. The answers just get worse.
--
-- So: one row per save, with who and when. `assistants.system_prompt` holds the
-- CURRENT value and this holds the trail.
--
-- NULL IN `assistants` MEANS "USE THE BUILT-IN". The TypeScript constants stay
-- as the fallback rather than being migrated into the table and deleted, which
-- gives a guaranteed-working baseline that no database edit can break — the
-- console's "Revert to built-in" is a NULL, not a restore-from-backup.

create table if not exists assistant_prompt_versions (
  id             uuid primary key default gen_random_uuid(),
  assistant_key  text not null references assistants(key) on delete cascade,
  -- Both captured together on every save, so a version is a complete snapshot
  -- of how the assistant spoke rather than a field-level diff that has to be
  -- replayed in order to mean anything.
  system_prompt  text,
  introduction   text,
  changed_by     uuid references employees(id) on delete set null,
  changed_at     timestamptz not null default now(),
  note           text
);

create index if not exists idx_prompt_versions_assistant
  on assistant_prompt_versions (assistant_key, changed_at desc);

comment on table assistant_prompt_versions is
  'One row per prompt save. A bad prompt is a silent quality regression — nothing throws, the answers just get worse — so the trail matters more here than for most editable settings.';
comment on column assistant_prompt_versions.system_prompt is
  'The value AFTER this save. NULL means the save reverted to the built-in TypeScript constant.';
