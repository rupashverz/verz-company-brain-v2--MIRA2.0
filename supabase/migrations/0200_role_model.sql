-- Verz Company Brain — 0200: the role set Rupash specified.
--
-- Roadmap 2.8.7, open since the console was built and marked **RUPASH'S CALL,
-- not touched unilaterally** because role rows carry real people. He made the
-- call on 2026-09-02:
--
--   "we can make the staffs roles - Staffs, SG Staffs, Team Leaders, Admin,
--    Super Admin. Default Role is Staff"
--
-- ── WHAT THIS DOES AND, MORE IMPORTANTLY, WHAT IT DOES NOT ───────────────
--
-- It creates the three roles that do not exist and gives each a capability
-- set. **It moves NOBODY.** All 126 employees keep the role they have — 112 on
-- `staff`, 8 on `maintenance`, 5 `suspended`, 1 `super_admin` — so nothing any
-- person can see changes on the day this lands.
--
-- That separation is deliberate. Creating a role is reversible and affects
-- nobody; ASSIGNING 78 people to one changes what 78 people can read, and the
-- rule for who counts as SG staff is a decision about employment rather than a
-- database fact. The evidence exists — 51 `@verzdesign.com`, 27
-- `@verzconsulting.com`, 43 personal-mail offshore, 5 outside agency — and
-- evidence is not authority.
--
-- ── THE CAPABILITY SETS, AND WHY EACH IS WHAT IT IS ──────────────────────
--
-- `sg_staff`    = `staff` + `portfolio`, and that ONE difference is the point.
--                 The role was named without saying what it should see, so it
--                 starts one capability above Staff rather than being guessed
--                 into something wide. `portfolio` is book-of-business COUNTS,
--                 not contract values.
--                 **`client.money` is deliberately NOT included.** Handing
--                 contract values to 78 people is precisely the decision 2.8.7
--                 was reserved for.
--
-- `team_leader` = `sg_staff` + `client.money`. A lead answers commercial
--                 questions about their own book; that is what makes the role
--                 worth having, and it matches what `project_manager` holds.
--
-- `admin`       = `team_leader` + `admin` (manage people, roles, assistants,
--                 settings). **Not Super Admin**, which is a system role a
--                 database trigger protects (0055): with two super admins
--                 either could demote the other, which is why
--                 `guard_last_super_admin` exists and why this is a separate,
--                 lesser role.
--
-- `staff` stays the default and is not touched, exactly as instructed.
--
-- ── THE EXISTING ROLES ARE LEFT ALONE, NOT DELETED ───────────────────────
--
-- `maintenance` (8 people), `project_manager`, `sales`, `support`,
-- `digital_marketing` and `viewer` stay. Deleting a role with people on it
-- moves them by side effect; deleting an empty one buys tidiness at the cost
-- of a decision nobody made. If the five-role set is meant to REPLACE them
-- that is a second migration with a stated mapping — and it should be, because
-- `maintenance` holds the eight people MIRA was built for.

insert into public.roles (key, name, description, is_system, is_default, max_approval_tier) values
  (
    'sg_staff',
    'SG Staff',
    'Singapore-based staff. Everything Staff sees, plus book-of-business counts. Commercial values are deliberately NOT included — see migration 0200.',
    false,
    false,
    'none'
  ),
  (
    'team_leader',
    'Team Leader',
    'Leads a team and answers commercial questions about their book. SG Staff plus contract values and plan prices.',
    false,
    false,
    'none'
  ),
  (
    'admin',
    'Admin',
    'Manages people, roles, assistants and settings. Everything a Team Leader sees, plus the console. NOT Super Admin, which is a system role a database trigger protects (0055).',
    false,
    false,
    'none'
  )
on conflict (key) do update
  set name = excluded.name,
      description = excluded.description;

-- ── Capabilities, built UP from `staff` rather than listed from scratch ───
--
-- Derived from what `staff` actually holds when this runs, not from a
-- hardcoded copy. A literal list would silently diverge the first time
-- somebody edits Staff in the console, and then "SG Staff is Staff plus
-- portfolio" would stop being true while still reading that way.
insert into public.role_capabilities (role_key, capability_key)
select 'sg_staff', capability_key from public.role_capabilities where role_key = 'staff'
union
select 'sg_staff', 'portfolio'
on conflict do nothing;

insert into public.role_capabilities (role_key, capability_key)
select 'team_leader', capability_key from public.role_capabilities where role_key = 'sg_staff'
union
select 'team_leader', 'client.money'
on conflict do nothing;

insert into public.role_capabilities (role_key, capability_key)
select 'admin', capability_key from public.role_capabilities where role_key = 'team_leader'
union
select 'admin', 'admin'
on conflict do nothing;

do $$
declare
  v_default int;
  v_moved   int;
  v_sg      int;
  v_tl      int;
  v_ad      int;
begin
  -- 1. STAFF IS STILL THE DEFAULT, and the only one. Rupash said so in as many
  -- words, and two default rows would make "what does a new joiner get"
  -- answerable two ways.
  select count(*) into v_default from public.roles where is_default;
  if v_default <> 1 then
    raise exception '0200: there are % default roles, expected exactly 1', v_default;
  end if;
  if not exists (select 1 from public.roles where key = 'staff' and is_default) then
    raise exception '0200: staff is no longer the default role';
  end if;

  -- 2. NOBODY MOVED — the safety property of this migration, asserted rather
  -- than promised.
  select count(*) into v_moved from public.employees
   where role_key in ('sg_staff', 'team_leader', 'admin');
  if v_moved <> 0 then
    raise exception '0200: % employee(s) sit on a role created here — this migration must not assign anybody', v_moved;
  end if;

  -- 3. The ladder is strictly increasing. If SG Staff ever lacked something
  -- Staff holds, or Team Leader dropped something SG Staff has, the three
  -- descriptions above would be lying about the relationship.
  if exists (
    select 1 from public.role_capabilities s
     where s.role_key = 'staff'
       and not exists (select 1 from public.role_capabilities t
                        where t.role_key = 'sg_staff' and t.capability_key = s.capability_key)
  ) then
    raise exception '0200: sg_staff does not contain everything staff holds';
  end if;
  if exists (
    select 1 from public.role_capabilities s
     where s.role_key = 'sg_staff'
       and not exists (select 1 from public.role_capabilities t
                        where t.role_key = 'team_leader' and t.capability_key = s.capability_key)
  ) then
    raise exception '0200: team_leader does not contain everything sg_staff holds';
  end if;

  -- 4. And the one that would be quietly dangerous: `admin` must not have
  -- acquired super-admin powers by being built up from a chain.
  if exists (select 1 from public.role_capabilities where role_key = 'admin' and capability_key = 'super_admin') then
    raise exception '0200: admin must never hold super_admin';
  end if;

  select count(*) into v_sg from public.role_capabilities where role_key = 'sg_staff';
  select count(*) into v_tl from public.role_capabilities where role_key = 'team_leader';
  select count(*) into v_ad from public.role_capabilities where role_key = 'admin';
  raise notice '0200: sg_staff % caps, team_leader %, admin % — 0 people assigned, staff still default', v_sg, v_tl, v_ad;
end
$$;
