/**
 * A very small IMAP client — enough to ask a mailbox one question.
 *
 * ── WHY NOT A LIBRARY ──────────────────────────────────────────────────────
 *
 * The obvious answer is imapflow, and for a general mail client it would be
 * the right one. What this needs is narrower than a library by a wide margin,
 * and the narrowness is the design:
 *
 *   THE SERVER DOES THE MATCHING. `SEARCH TEXT "<ref>"` asks the mail server
 *   whether any message contains the reference. That removes the entire hard
 *   half of reading mail — MIME multiparts, quoted-printable and base64
 *   bodies, charset conversion — which is where a hand-rolled client would
 *   actually break, and where a library would in turn need mailparser on top.
 *
 * What is left is two commands whose replies are a bare list of numbers and a
 * quoted date. That is a small enough surface to own, and owning it keeps a
 * dependency tree out of a repository whose scripts run unattended.
 *
 * ── AND WHY IT LOOKS IN SPAM ───────────────────────────────────────────────
 *
 * Gmail's "All Mail" deliberately excludes Spam and Trash, so a search that
 * only looked there would report a message quarantined as spam as MISSING —
 * turning the single most likely real-world failure into the wrong diagnosis.
 * Folders are searched in order and the first hit wins, so a message found in
 * Spam is reported as found IN SPAM rather than as found.
 */
import tls from "node:tls";

const PORT = 993;
const TIMEOUT_MS = 20_000;

/** One IMAP conversation. Commands are tagged and awaited in order. */
class Imap {
  constructor(socket) {
    this.socket = socket;
    this.buffer = "";
    this.tag = 0;
    this.waiters = [];
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      this.buffer += chunk;
      this.drain();
    });
  }

  drain() {
    // Responses end with the tagged line: `a3 OK ...`, `a3 NO ...`, `a3 BAD`.
    for (const w of [...this.waiters]) {
      const re = new RegExp(`^${w.tag} (OK|NO|BAD)([^\r\n]*)\r?\n`, "m");
      const m = this.buffer.match(re);
      if (!m) continue;
      const end = this.buffer.indexOf(m[0]) + m[0].length;
      const body = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end);
      this.waiters.splice(this.waiters.indexOf(w), 1);
      if (m[1] === "OK") w.resolve(body);
      // The command text is NOT echoed into the error. A LOGIN that fails
      // would otherwise put the app password into a log.
      else w.reject(new Error(`IMAP ${m[1]}:${m[2]}`));
    }
  }

  send(command) {
    const tag = `a${++this.tag}`;
    return new Promise((resolve, reject) => {
      this.waiters.push({ tag, resolve, reject });
      this.socket.write(`${tag} ${command}\r\n`);
      setTimeout(() => reject(new Error(`IMAP timed out: ${command.split(" ")[0]}`)), TIMEOUT_MS).unref?.();
    });
  }
}

/** Quote a string for an IMAP command. */
const q = (s) => `"${String(s).replace(/([\\"])/g, "\$1")}"`;

/**
 * Open a mailbox and look for each reference in each folder.
 *
 * @param {object} cfg  { host, user, pass, folders }
 * @param {string[]} refs the check references to look for
 * @returns {Promise<Record<string, {folder:string, uid:string, date:string|null}>>}
 *          keyed by reference; missing keys were not found anywhere
 */
export async function findRefs(cfg, refs) {
  const host = cfg.host || "imap.gmail.com";
  const folders = cfg.folders && cfg.folders.length ? cfg.folders : ["INBOX", "[Gmail]/Spam"];
  const found = {};
  if (!refs.length) return found;

  const socket = await new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: PORT, servername: host }, () => resolve(s));
    s.setTimeout(TIMEOUT_MS, () => s.destroy(new Error("IMAP connect timed out")));
    s.once("error", reject);
  });

  const imap = new Imap(socket);
  // The server greets before any command; wait for it rather than racing it.
  await new Promise((r) => setTimeout(r, 200));

  try {
    await imap.send(`LOGIN ${q(cfg.user)} ${q(cfg.pass)}`);

    for (const folder of folders) {
      const outstanding = refs.filter((r) => !found[r]);
      if (!outstanding.length) break;
      try {
        await imap.send(`SELECT ${q(folder)}`);
      } catch (err) {
        // A missing folder is not a failure of the check. Gmail localises
        // `[Gmail]/Spam`, and a Workspace account may not expose it at all.
        console.warn(`[mail] folder ${folder} could not be opened: ${err.message}`);
        continue;
      }

      for (const ref of outstanding) {
        // UID SEARCH so the number is stable if the mailbox is expunged
        // between the search and the fetch.
        // TEXT first: it is the standard and works on any IMAP server.
        // X-GM-RAW second, because Gmail maps IMAP SEARCH onto its own
        // engine and the two do not always agree about what counts as a
        // word inside a message body -- an 8-character hex reference is
        // exactly the token that can fall between them. Trying only one and
        // reporting NOT FOUND would blame a client's website for a search
        // quirk, which is the most expensive kind of wrong answer here.
        let uids = [];
        for (const cmd of [`UID SEARCH TEXT ${q(ref)}`, `UID SEARCH X-GM-RAW ${q(ref)}`]) {
          const res = await imap.send(cmd).catch(() => "");
          const line = String(res).match(/^\* SEARCH([^\r\n]*)/m);
          uids = line ? line[1].trim().split(/\s+/).filter(Boolean) : [];
          if (uids.length) break;
          if (!/gmail/i.test(host)) break;
        }
        if (!uids.length) continue;
        const uid = uids[uids.length - 1];

        let date = null;
        const fetched = await imap.send(`UID FETCH ${uid} (INTERNALDATE)`).catch(() => "");
        const d = String(fetched).match(/INTERNALDATE "([^"]+)"/);
        if (d) {
          const parsed = new Date(d[1].replace(/^(\d{2})-(\w{3})-(\d{4}) /, "$1 $2 $3 "));
          if (!Number.isNaN(parsed.getTime())) date = parsed.toISOString();
        }
        found[ref] = { folder: folder === "INBOX" ? "inbox" : "spam", uid, date };
      }
    }

    await imap.send("LOGOUT").catch(() => {});
  } finally {
    socket.destroy();
  }

  return found;
}

/**
 * WHAT IS IN THE MAILBOX AT ALL.
 *
 * "0 of 5 references found" reads identically whether a site is silently
 * failing to deliver or this search is asking the wrong question -- and those
 * need opposite responses. One is a client emergency; the other is a bug in
 * here. A report that cannot tell them apart is the vacuous pass this
 * repository keeps writing about, and it produced exactly that on the first
 * live run: five NOT FOUND with no way to know which kind of wrong it was.
 *
 * So when nothing matches, count what the folder actually holds. Messages
 * present and recognisably ours, but no reference matched, means the SEARCH
 * is wrong. No health-check messages at all means the MAIL is not arriving,
 * which is the finding R40 exists to produce.
 */
export async function probeMailbox(cfg, phrase = "Automated health check") {
  const host = cfg.host || "imap.gmail.com";
  const folders = cfg.folders && cfg.folders.length ? cfg.folders : ["INBOX", "[Gmail]/Spam"];
  const out = [];

  const socket = await new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: PORT, servername: host }, () => resolve(s));
    s.setTimeout(TIMEOUT_MS, () => s.destroy(new Error("IMAP connect timed out")));
    s.once("error", reject);
  });
  const imap = new Imap(socket);
  await new Promise((r) => setTimeout(r, 200));

  try {
    await imap.send(`LOGIN ${q(cfg.user)} ${q(cfg.pass)}`);
    for (const folder of folders) {
      const row = { folder, exists: null, recent24h: null, ours: null, error: null };
      try {
        const sel = await imap.send(`SELECT ${q(folder)}`);
        row.exists = Number(String(sel).match(/^\* (\d+) EXISTS/m)?.[1] ?? 0);
        const d = new Date(Date.now() - 86_400_000);
        const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
        const since = String(d.getUTCDate()).padStart(2, "0") + "-" + MON[d.getUTCMonth()] + "-" + d.getUTCFullYear();
        const count = async (cmd) => {
          const r = await imap.send(cmd).catch(() => "");
          const line = String(r).match(/^\* SEARCH([^\r\n]*)/m);
          return line ? line[1].trim().split(/\s+/).filter(Boolean).length : 0;
        };
        row.recent24h = await count(`UID SEARCH SINCE ${since}`);
        row.ours = await count(`UID SEARCH TEXT ${q(phrase)}`);
      } catch (err) {
        row.error = err.message;
      }
      out.push(row);
    }
    await imap.send("LOGOUT").catch(() => {});
  } finally {
    socket.destroy();
  }
  return out;
}

/**
 * READ ONE OF OUR OWN TEST MESSAGES AND SAY WHAT IS ACTUALLY IN IT.
 *
 * The probe established that the mail arrives and the reference search does
 * not find it. That still leaves two possibilities with opposite fixes: the
 * reference is not IN the delivered message (the site's mail template drops
 * the body), or it is there and the server's search will not match it.
 *
 * Guessing between those is how a monitoring tool acquires a second bug on
 * top of its first, so this fetches a message and reports what it finds.
 *
 * DELIBERATELY NARROW OUTPUT. It returns the reference it can see, the
 * transfer encoding, and whether the literal words "Check ref" appear -- not
 * the message. These are our own test enquiries today, but this function will
 * outlive that assumption, and a diagnostic that prints mailbox contents into
 * a build log is one configuration change away from printing a client's.
 */
export async function inspectOurMessage(cfg, phrase = "Automated health check") {
  const host = cfg.host || "imap.gmail.com";
  const folder = (cfg.folders && cfg.folders[0]) || "INBOX";

  const socket = await new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: PORT, servername: host }, () => resolve(s));
    s.setTimeout(TIMEOUT_MS, () => s.destroy(new Error("IMAP connect timed out")));
    s.once("error", reject);
  });
  const imap = new Imap(socket);
  await new Promise((r) => setTimeout(r, 200));

  try {
    await imap.send(`LOGIN ${q(cfg.user)} ${q(cfg.pass)}`);
    await imap.send(`SELECT ${q(folder)}`);
    const r = await imap.send(`UID SEARCH TEXT ${q(phrase)}`).catch(() => "");
    const line = String(r).match(/^\* SEARCH([^\r\n]*)/m);
    const uids = line ? line[1].trim().split(/\s+/).filter(Boolean) : [];
    if (!uids.length) return { found: false };
    const uid = uids[uids.length - 1];
    const body = await imap.send(`UID FETCH ${uid} (BODY.PEEK[])`).catch(() => "");
    const raw = String(body);
    // ── DECODE EVERYTHING, DO NOT TRUST THE HEADER ──────────────────────
    //
    // The first version read Content-Transfer-Encoding and branched on it.
    // It captured "mime-version" -- the NEXT header's name, because s* had
    // eaten the line break past an empty value -- so neither decoder ran, the
    // raw bytes were searched, and the report confidently said the reference
    // was absent. A base64 body produces byte-for-byte that same output.
    //
    // A diagnostic that cannot tell "absent" from "encoded" is worse than no
    // diagnostic, because it is believed. So this decodes every plausible
    // representation and searches all of them: quoted-printable applied to
    // the whole message, plus every base64-looking run decoded on its own.
    // Cheap, and it cannot produce a false 'absent'.
    const enc = (raw.match(/Content-Transfer-Encoding:[ \t]*([A-Za-z0-9-]+)/i) || [])[1] || "none declared";
    const parts = [raw];
    parts.push(
      raw.replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    );
    for (const run of raw.match(/(?:[A-Za-z0-9+/]{60,}={0,2}\r?\n?){2,}/g) || []) {
      try {
        parts.push(Buffer.from(run.replace(/[^A-Za-z0-9+/=]/g, ""), "base64").toString("utf8"));
      } catch {
        /* not base64 after all */
      }
    }
    const text = parts.join("\n---\n");
    const m = text.match(/Check\s*ref\s*:?\s*([A-Za-z0-9-]{4,40})/i);
    return {
      found: true,
      uid,
      encoding: enc,
      hasCheckRefWords: /Check\s*ref/i.test(text),
      ref: m ? m[1] : null,
      // WHAT THE BODY ACTUALLY CARRIES, from our own sentence onward. This is
      // the sentence this checker submits, so printing what follows it prints
      // our text and nobody else's -- and it is the only thing that settles
      // whether the reference is missing or merely unfindable.
      afterOurSentence: (() => {
        const at = text.search(/Please ignore this message/i);
        if (at < 0) return null;
        return text.slice(at, at + 160).replace(/\s+/g, " ").trim();
      })(),
      carriesOurSentence: /Please ignore this message/i.test(text),
      bytes: raw.length,
    };
  } finally {
    socket.destroy();
  }
}
