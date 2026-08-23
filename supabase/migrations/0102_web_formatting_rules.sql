-- 0102 — §15.2.3 step 3. The web channel gets its own formatting rules.
--
-- The last step of the three, and the only one that changes an answer. The
-- order was the point:
--
--   1. the renderer learned tables and headings, and was verified by looking
--      at it (2 tables parsed, 3 heading levels, an 8-column table scrolling
--      in its own box while the page did not)
--   2. the rule moved out of the shared prompt into per-channel config,
--      byte-identical on all three channels, so nothing changed when it moved
--   3. only now is the web channel told it may use what the page can display
--
-- Reversing 1 and 3 would have told the model it may emit tables before the
-- page could render one — producing a wall of pipe characters on the web,
-- which is precisely the Lark failure the original rule existed to prevent,
-- reproduced on the surface that was supposed to be fixed.
--
-- ── WHAT CHANGES, AND WHAT DELIBERATELY DOES NOT ────────────────────────────
--
-- ONLY `mira-web`. `mira-lark` keeps the original text verbatim, because every
-- word of it is still true about Lark: tables really do arrive there as pipes.
-- `mira-api` keeps it too — see 0101; those callers have been answered under
-- these rules since day one and changing that belongs in its own decision.
--
-- ── THE GUIDANCE IS A THRESHOLD, NOT A PERMISSION ───────────────────────────
--
-- "You may use tables" would be a worse instruction than the prohibition it
-- replaces. A two-row table is harder to read than two bullets, and a model
-- given a new capability tends to reach for it. So the rule names the case
-- that earns one — three or more records compared across the same fields —
-- and says what to do otherwise.
--
-- Headings are capped at `##`/`###`. The renderer accepts `#` too, but a
-- top-level heading inside a chat bubble is louder than anything in an answer
-- deserves, and the eval asserts `####` is not a heading at all.

update channels
set config = config || jsonb_build_object(
  'formatting_rules',
  'FORMATTING — these answers are read in a web console that renders HTML:
- Use **bold** for the things that matter: client names, dates, and figures someone will act on.
- Markdown tables render here. Use one when comparing THREE OR MORE records across the same fields — renewals, expiries, hours. For one or two records a short bulleted list reads better, so use that instead.
- Headings (##, ###) render. Use them only when an answer genuinely has sections; most answers do not.
- Keep it tight. A reply that needs scrolling has usually buried its own answer — lead with the direct response, then the supporting detail.
- Bare URLs are fine.'
)
where key = 'mira-web';
