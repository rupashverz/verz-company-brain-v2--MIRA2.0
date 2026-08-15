-- Verz Company Brain — 0030: record that someone used the Brain
--
-- The admin console needs "who actually uses this, and when did they last"
-- — both to spot a role that is too tight (someone stopped asking) and as the
-- adoption measure the programme plan asks for. A Brain nobody questions is a
-- failed project however good the schema is.
--
-- A function rather than an UPDATE from the app for one reason: incrementing
-- a counter by reading it, adding one and writing it back is a lost-update
-- race the moment two questions arrive together — which they do, since Lark
-- retries and several people ask at once. `question_count + 1` inside the
-- statement is atomic; a read-modify-write from Node is not.

create or replace function touch_employee(p_employee_id uuid)
  returns void
  language sql
  volatile
  security invoker
  set search_path = public
as $$
  update employees
     set last_seen_at   = now(),
         first_seen_at  = coalesce(first_seen_at, now()),
         question_count = question_count + 1
   where id = p_employee_id;
$$;

comment on function touch_employee(uuid) is
  'Records a use of the Brain: last_seen_at, first_seen_at on the first one, and an atomically incremented question_count. Called fire-and-forget — failing to update a counter must never stop an answer.';

grant execute on function touch_employee(uuid) to authenticated, service_role;
