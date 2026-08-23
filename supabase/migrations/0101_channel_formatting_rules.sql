-- 0101 — §15.2.3 step 2. Formatting becomes channel-owned.
--
-- ── WHAT MOVES, AND WHAT MUST NOT CHANGE ────────────────────────────────────
--
-- The system prompt carries a block that opens:
--
--     FORMATTING — these answers are read in a Lark chat, not on a web page:
--
-- and then forbids markdown tables and headings. Every word of that is a fact
-- about LARK. It sits in the prompt all three channels share, so the web
-- console — which renders HTML, and as of the previous commit renders tables
-- and headings perfectly well — is constrained by somebody else's limitation.
--
-- THE 597 BYTES BELOW ARE THE BLOCK VERBATIM, seeded onto ALL THREE channels.
-- Nothing about any answer changes today: the model still receives exactly the
-- same instruction it received yesterday, from a different place. That is the
-- point of doing it in two steps — 15.2.3 says "byte-identical output on both
-- channels" first, and "only then relax the web channel".
--
-- ── WHY api GETS THE LARK RULES TOO ─────────────────────────────────────────
--
-- Slightly odd on its face: an API caller reads JSON, not a chat. But all 522
-- api conversations have been answered under these rules since day one, and
-- dropping them here would change what those callers receive — a behaviour
-- change smuggled in under a refactor. 15.2.3 relaxes the WEB channel and says
-- nothing about api, so api keeps what it has. **Worth revisiting on its own
-- merits**, which is a different sentence from "worth quietly doing now".
--
-- ── THE POSITION CHANGES, AND THIS IS THE ONE HONEST CAVEAT ─────────────────
--
-- In the constant, the block sits in the MIDDLE of the prompt, above "Rules:".
-- Appended at request time it lands at the END, beside the escalation block.
-- The bytes are identical; where they sit is not.
--
-- Accepted deliberately, for the reason the escalation block already gives:
-- appended content sits at the end of the stable prefix, so it caches, and the
-- alternative is templating a marker into the middle of a prompt an
-- administrator can edit — which makes the assembly depend on text somebody
-- can delete without knowing what it was for. Stated rather than glossed,
-- because "byte-identical" is a claim about the bytes and not about the layout.

update channels
set config = config || jsonb_build_object(
  'formatting_rules',
  'FORMATTING — these answers are read in a Lark chat, not on a web page:
- Use **bold** for the things that matter: client names, dates, and figures someone will act on. It renders.
- NEVER use markdown tables. They do not render in Lark and arrive as a wall of pipe characters. Use a short bulleted list with a bold label per line instead.
- No headings (#, ##). Bold a short line if you need a section break.
- Keep it tight. A chat reply that needs scrolling has usually buried its own answer — lead with the direct response, then the supporting detail.
- Bare URLs are fine; Lark linkifies them.'
)
where assistant_key = 'mira';

comment on column channels.config is
  'Per-channel behaviour. Every key here has a reader in the commit that added it (the rule adopted in 15.2.2, after three keys sat unread since 0029). formatting_rules arrived in 0101 carrying the Lark block verbatim on ALL channels, so nothing changed on the day it moved out of the shared prompt; 15.2.3 step 3 is what relaxes the web channel.';
