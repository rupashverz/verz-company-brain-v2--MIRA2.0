# The 36 held merges, classified — 2026-08-16

Rupash, 2026-08-16: *"Verz Design and Verz Consulting Same company and those
obvious one can merge"*. This is what "obvious" turned out to mean once each
group was checked against a SECOND signal rather than the shared domain alone.

**Why a second signal at all.** A shared website domain is what flagged these
in the first place, so treating it as confirmation is circular. Name matching
alone is what built the fictional "Ace" client out of three unrelated
businesses. And a shared *free-mail* domain proves nothing — two people both
using gmail is not evidence they are one company, so gmail/outlook/hotmail/
yahoo/singnet and friends are excluded from counting as evidence.

## A — merge: two independent signals agree (15)

| Records | The second signal |
|---|---|
| Lab-Dermaceutical (S) Pte Ltd · Shiela · Sheila Ong | contacts share **@labderm.com**, which is the shared website |
| DIGITAL DENTAL AESTHETICS PTE. LTD. · Alvin | contacts share **@ddaesthetics.com.sg**, which is the shared website |
| Hansin Precision Pte Ltd · Cindy | contacts share **@hansin-pre.com.sg**, which is the shared website |
| IconChannel Pte Ltd · Fonzie | contacts share **@thefonz.com.sg**, which is the shared website |
| MWS · Diana | contacts share **@mws.sg**, which is the shared website |
| IR CORPORATION PTE LTD (Duplicate) · IR CORPORATION PTE LTD | one is literally marked **(Duplicate)** |
| Linkesh Kumar · HSM Marine Engineering · Bushra | contacts share **@hsm-marine.com**, which is the shared website |
| Daniel · Danial · Paris Baguette Singapore Pte Ltd | contacts share **@parisbaguette.com.sg**, which is the shared website |
| Weston Vision Realty PTE LTD · Joey | contacts share **@westonvision.sg**, which is the shared website |
| Rutledge Omni Services · Arise Global Pte Ltd (Duplicate) | one is literally marked **(Duplicate)** |
| Pyrotech Pte Ltd · Sam | contacts share **@pyrotech.com.sg**, which is the shared website |
| Good Buy Flower Pte Ltd & June Florist · Johnny | one name IS the website domain, the other is a person |
| Zion Maintenance Pte Ltd · Jerry | one name IS the website domain, the other is a person |
| Lius Property - 30.05.2018 - 29.05.2019 · [www.liusproperties.com](http://www.liusproperties.com/) | one name IS the website domain, the other is a person |
| ken · Chi Hong Tong TCM (Clinics) Pte. Ltd. | one name IS the website domain, the other is a person |

## B — one signal only, my read is still "merge" (8)

These have a real signal but only one. Each is a person filed against a
company on that company own email domain, or two spellings of one name.

| Records | The signal | Doubt |
|---|---|---|
| MANN+HUMMEL VENTURES PTE. LTD. · Jasmine | contacts share **@mann-hummel.com** | none obvious |
| Jonathon · Jonathon Tong | names are spelling variants of each other | none obvious |
| kelvin · Omni Network Pte Ltd | contacts share **@omni-network.com** | none obvious |
| Ryan · Singapore Chinese Chamber Institute of Business | contacts share **@scciob.edu.sg** | none obvious |
| Shenhao · Shen Hao · Nicole | names are spelling variants of each other | three-way group, so merging pairwise could chain |
| Ichimura Masaki · Juan · Terumo Asia Holdings Pte. Ltd. | contacts share **@terumo.co.jp** | three-way group, so merging pairwise could chain |
| Grace · Toyota Tsusho Asia Pacific | contacts share **@toyotsu.com.sg** | none obvious |
| Carmen · OverArX | contacts share **@iarcs-create.edu.sg** | none obvious |

## C — leave separate, or your call (13)

Only the shared website domain links these, and a shared domain between two
COMPANIES can mean a vendor, parent or agency relationship rather than identity.

| Records | Shared domain | My read |
|---|---|---|
| Whealthfields · Jovi · OUJI (SINGAPORE) PTE. LTD. | wlcentralin.com.sg, walch.com.sg | different firms — Ouji Singapore and Whealthfields are separate companies |
| Verz Design · Verz Consulting Pte Ltd · Rachel | verzdesign.com, verzinc.com | **Rupash says MERGE** — Verz Design and Verz Consulting are the same company |
| Shan · QB NET INTERNATIONAL PTE LTD · Nalli Pte Ltd | qbpremium.sg, nallipteltd.com | three-way chain across QB Net and Nalli — two unrelated businesses |
| NBS Hardware & Houseware Pte Ltd · Daryl | nbsgroup.com.sg | looks like one client (NBS) but the domain is nbsgroup, not nbshardware — your call |
| MultiNine Corporation Pte Ltd · Emporio Team | brandnewland.com.sg | MultiNine vs Emporio Team on brandnewland — could be an agency relationship |
| Nanyang Technological University · Kavitha | eesc.sg | NTU vs a person on eesc.sg — likely one, but NTU is huge and shares nothing else |
| Michelle · Shaun | homegardd.com | two person-names on one domain; Michelle is a known bundle, so merging risks pulling other companies in |
| Sheila · Global Premiums & Gifts Pte Ltd | thegiftsgalleria.com | the domain (thegiftsgalleria) matches neither name |
| OneStop Professional Consultancy · Dr. Mortgage | drmortgage.sg | the documented example of a shared domain that is NOT identity |
| Irene Chiang · Mr Heng · Singapore National Stroke Association · Yen Nee | snef.sg, snsa.org.sg | SNEF and SNSA are two different associations |
| David · Pentagon Group Pte Ltd · Stolz Engineering Pte Ltd | pentagongroup.com.sg, diwei.com.sg | three-way chain across Pentagon and Stolz — two unrelated businesses |
| Special Needs Tutoring · Karyn | specialneedstutoring.com.sg | **looks like one client** — the company name IS the domain and Karyn is a person. My classifier read the name as a person and held it; I think it should merge |
| Janice · THE ESSENCE OF ASIA. LLP | worldtasting.co | the domain (worldtasting.co) matches neither name |

---

Nothing here has been applied. Bucket A is what I would run without asking
further; B and C are the short list that replaces the original 36.

---

## ON HOLD as of 2026-08-16, after the split — do not run this yet

The 15 approvals above were derived from the client graph **before** the
292-client bundle split. Dry-running the merge with them afterwards produced a
proposal that must not be applied:

```
KEEP "Chi Hong Tong TCM (Clinics) Pte. Ltd." (0p/0sl/0t)
  <- DROP "Toppan Forms" (3p/9sl/67t)
     shared: chihongtong.sg, chihongtong.com.sg
```

Toppan Forms and Chi Hong Tong are **different companies**. Checked directly
against the database rather than trusting the report: Toppan Forms owns
`tfs.com.sg` and nothing else, Chi Hong Tong TCM owns `chihongtong.sg` and
`chihongtong.com.sg`, and there is exactly one client called Toppan Forms. They
share no domain at all.

**The script's own figures also do not match the database.** It reports Toppan
Forms as holding 9 service lines; the table says zero. Until that disagreement
is explained, nothing here should be applied — a merge is close to irreversible
and the report is currently describing a client that does not exist as
described.

Two things are established and worth keeping either way:

- **The split left the bundle's contacts on every company it created.** Toppan
  Forms now carries twelve contacts, including `ken@reca.edu.sg`,
  `ken@waywardtours.sg` and `kentan@dessertguru.sg` — one person's addresses at
  five unrelated companies. Plans, websites and service lines were separated;
  contacts were not. That is a real data-quality problem created by the split
  and it needs its own fix.
- **Free-mail is already excluded from the merge evidence** (`gmail.com` and
  friends, merge-duplicate-clients.mjs:184), which matters because 909 clients
  now share `gmail.com`. So the contact spread above is not what produced the
  bad proposal — the cause is still unknown, which is precisely why this is on
  hold.

Next step is to find out why the script's grouping and counts disagree with the
database, not to re-derive the approvals against the new graph — a second
approval file built on a report that is wrong about its own numbers would just
be the same mistake with more confidence.

### CORRECTION, same day — the cause is now known, and one of my claims above was wrong

**I was wrong about the numbers disagreeing.** Above I wrote that the merge
script "reports Toppan Forms as holding 9 service lines; the table says zero."
The table says nine. My verification query asked for `service_lines.domain`,
a column that does not exist, and PostgREST returned an error I did not check —
so I read "no rows" as "no service lines" and reported a discrepancy that was
entirely my own. The script's figures were right.

**The real cause is a second instance of the contact bug.** Toppan Forms holds
nine service lines, and they belong to the whole "ken" bundle:

```
other     PAFA FINANCIAL ADVISORY PTE. LTD.
other     Perfect Pairing Pte Ltd
other     Chi Hong Tong TCM (Clinics) Pte. Ltd.
other     Real Estate & Construction Academy
other     Wayward Tours LLP
domain    Domain : chihongtong.sg          <- points at Chi Hong Tong's website
domain    Domain: chihongtong.com.sg       <-           "
other     LARK EMAIL Hosting
other     Dessert Guru
```

So the merge script was not hallucinating a shared domain. Toppan Forms
genuinely holds two service lines pointing at Chi Hong Tong's websites, because
**the split moved plans correctly and did not move service lines with them.**
It only relocates lines whose website was itself moved (`ownWebsiteIds`); a
service line attached to a website that stayed, or that has no plan of its own,
never moves. The survivor keeps everyone's.

The merge would still have been wrong — Toppan Forms and Chi Hong Tong are
different companies — but it was reasoning from real data that is in the wrong
place, not from nothing. That is a better problem to have: it is fixable at the
source.

**Still on hold**, and now for a reason that can be acted on: fix the service
line assignment the way the contacts were fixed, re-derive the approvals against
the corrected graph, and only then merge.

### RESOLVED, same day — and the answer was not to merge the 15

Fixing the two defects the split introduced changed the question entirely.

Once contacts stopped being copied to every company in a bundle (2,968 removed)
and service lines followed their own websites (77 moved), the merge script was
re-run and found:

```
confident merges: 8
held back for review: 0
```

**Not one of them is from the list of 15 above.** Every one is a person-name or
URL-string record holding zero plans, zero service lines and zero tickets, being
folded into the real company on the same domain:

```
Beatrice Yeo                  -> Yeo Law                      yeolaw.com.sg
Liu Enxi                      -> Ucommune                     ucommune.com.sg
Eugene Tham                   -> JGP ARCHITECTURE (S) PTE LTD jgp-group.com
Dennis Chong                  -> Sylvester Yeo                sentosagolf.com
Praveen                       -> Karrthik Muthu               dashmesh.com.sg
Sheue Ling                    -> Eltron Interconnection       eltronconnect.com
Ash                           -> rhonda                       carpediem.com.sg
https://www.2mprecision.com/  -> 2M Precision Automation      2mprecision.com
```

Applied. All 15 integrity checks pass.

**The 21 groups this document lists for review no longer exist as groups.** The
split separated the companies that were fused, so the ambiguity they represented
is gone rather than resolved by a judgement. Nothing in the list above needs
Rupash's decision any more.

The lesson worth keeping: the approvals were a reasonable answer to the wrong
question. The groups looked ambiguous because two unrelated companies appeared
to share evidence, and they only appeared to share it because the split had put
one company's contacts and service lines onto another. Fixing the cause dissolved
twenty of the twenty-one questions. **When a judgement call keeps being hard,
check whether the data is lying first.**
