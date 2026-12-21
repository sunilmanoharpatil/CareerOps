/**
 * referrals-core.mjs: the Referrals page's rules, as plain functions.
 *
 * Plain .mjs taking values, not paths, so `node --test` can assert on them
 * (see web/AGENTS.md, "Testing"). The route handlers in app/api/referrals do
 * the file I/O and call in here.
 *
 * WHAT THIS PAGE IS. A referral helper built from the user's OWN network:
 *   - first-degree connections from their LinkedIn Connections.csv export,
 *     joined to tracker companies by the core's linkedin-join.mjs (the web app
 *     orchestrates that script; it does not re-implement company matching);
 *   - a prefilled LinkedIn people search the USER opens for second degree;
 *   - a draft ask built from config/profile.yml facts the user wrote;
 *   - a small status log, data/referrals.tsv (user layer).
 *
 * WHAT IT IS NOT. Nothing here fetches LinkedIn, harvests emails, or sends a
 * message. Drafts are copied by the user and sent by the user (web/AGENTS.md
 * rule 3: nothing is ever submitted automatically).
 */

export const REFERRAL_STATUSES = ["not-asked", "asked", "followed-up", "referred", "declined"];

export const STATUS_LABELS = {
  "not-asked": "Not asked",
  asked: "Asked",
  "followed-up": "Followed up",
  referred: "Referred",
  declined: "Declined",
};

/** Tracker states where a referral can still help. */
export const REFERRAL_APP_STATES = new Set([
  "evaluated", "speculative", "applied", "responded", "assessment", "interview",
]);

/** Days after an ask (or follow-up) before the page nudges once more. */
export const FOLLOW_UP_DAYS = 7;

/** LinkedIn's limit for a connection-request note. */
export const CONNECTION_NOTE_LIMIT = 300;

export const REFERRALS_HEADER =
  "# appNum\tcompany\tcontactName\tcontactLinkedin\tstatus\taskedOn\tfollowedUpOn\tupdatedOn\tnotes";

const COLUMNS = ["appNum", "company", "contactName", "contactLinkedin", "status", "askedOn", "followedUpOn", "updatedOn", "notes"];

/** One TSV cell: single line, tab-free, trimmed. */
export function tsvCell(value, max = 500) {
  return String(value ?? "").replace(/[\t\r\n]+/g, " ").trim().slice(0, max);
}

export function contactKey(name) {
  return String(name ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function rowKey(row) {
  return `${String(row.appNum).trim()}::${contactKey(row.contactName)}`;
}

/**
 * Parse data/referrals.tsv. `#` lines and blank lines are skipped. A row with
 * an unknown status or no contact name is reported in `bad`, never dropped
 * silently and never thrown on.
 */
export function parseReferrals(text) {
  const rows = [];
  const bad = [];
  String(text ?? "").split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.startsWith("#")) return;
    const cells = line.split("\t");
    const row = Object.fromEntries(COLUMNS.map((c, j) => [c, (cells[j] ?? "").trim()]));
    if (!row.appNum || !row.contactName || !REFERRAL_STATUSES.includes(row.status)) {
      bad.push({ line: i + 1, text: line.slice(0, 120) });
      return;
    }
    rows.push(row);
  });
  return { rows, bad };
}

export function serializeReferrals(rows) {
  return [REFERRALS_HEADER, ...rows.map((r) => COLUMNS.map((c) => tsvCell(r[c])).join("\t"))].join("\n") + "\n";
}

/**
 * Insert or update one ask (keyed by application # + contact name) and stamp
 * the dates that the new status implies. Returns a new array.
 */
export function upsertReferral(rows, entry, today) {
  if (!REFERRAL_STATUSES.includes(entry.status)) throw new Error(`unknown status: ${entry.status}`);
  if (!String(entry.appNum ?? "").trim()) throw new Error("appNum required");
  if (!String(entry.contactName ?? "").trim()) throw new Error("contactName required");
  const key = rowKey(entry);
  const prev = rows.find((r) => rowKey(r) === key);
  const next = {
    appNum: tsvCell(entry.appNum, 10),
    company: tsvCell(entry.company ?? prev?.company, 120),
    contactName: tsvCell(entry.contactName, 120),
    contactLinkedin: tsvCell(entry.contactLinkedin ?? prev?.contactLinkedin, 300),
    status: entry.status,
    askedOn: prev?.askedOn ?? "",
    followedUpOn: prev?.followedUpOn ?? "",
    updatedOn: today,
    notes: tsvCell(entry.notes ?? prev?.notes, 500),
  };
  if (entry.status === "asked" && !next.askedOn) next.askedOn = today;
  if (entry.status === "followed-up") {
    if (!next.askedOn) next.askedOn = today;
    next.followedUpOn = today;
  }
  return prev ? rows.map((r) => (rowKey(r) === key ? next : r)) : [...rows, next];
}

function addDays(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The one nudge rule: an ask with no answer gets ONE follow-up a week later;
 * after the follow-up the page suggests moving on, not a third message.
 * Returns { due: boolean, on: "YYYY-MM-DD" | null, action: "follow-up" | "move-on" | null }.
 */
export function nextNudge(row, today, days = FOLLOW_UP_DAYS) {
  if (row.status === "asked" && row.askedOn) {
    const on = addDays(row.askedOn, days);
    return { due: on !== null && on <= today, on, action: "follow-up" };
  }
  if (row.status === "followed-up" && row.followedUpOn) {
    const on = addDays(row.followedUpOn, days);
    return { due: on !== null && on <= today, on, action: "move-on" };
  }
  return { due: false, on: null, action: null };
}

/** True when the text looks like LinkedIn's Connections.csv (any preamble). */
export function looksLikeConnectionsCsv(text) {
  const head = String(text ?? "").split(/\r?\n/).slice(0, 15);
  return head.some((l) => /first name/i.test(l) && /last name/i.test(l) && /company/i.test(l));
}

/**
 * Job reference for the ask: the posting's own ID from the tracker notes or URL.
 * The ATS posting ID wins over a "Req" mentioned in passing (a note can cite a
 * different requisition, e.g. an earlier shortlisting). An ID must contain a
 * digit, so words like "required" never match.
 */
export function jobReference(app) {
  const text = `${app.notes ?? ""} ${app.url ?? ""}`;
  const patterns = [
    /\bSmartRecruiters\s+(\d{6,})/i,
    /\bjobId=(\d+)/i,
    /\bJob\s*ID\b[\s:#-]*([A-Z]{0,4}\d[\w-]{2,})/i,
    /\bReq(?:uisition)?(?:\s*(?:Number|No\.?|ID))?\b[\s:#-]*([A-Z]{0,4}\d[\w-]{2,})/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  return "";
}

function firstName(name) {
  return String(name ?? "").trim().split(/\s+/)[0] || "";
}

function plainUrl(u) {
  const m = String(u ?? "").match(/\((https?:[^)\s]+)\)/) || String(u ?? "").match(/https?:\/\/\S+/);
  return m ? m[1] ?? m[0] : "";
}

/**
 * Draft the two messages for one contact. Facts come ONLY from `candidate`
 * (built from config/profile.yml by the route) and the tracker row; the draft
 * never adds a claim. `applied` changes the ask from "refer me" to "flag my
 * application", which is the honest ask once the user has already applied.
 */
export function buildReferralDraft({ candidate, app, contactName = "", proofIndex = 0 }) {
  const hello = firstName(contactName) ? `Hi ${firstName(contactName)},` : "Hi,";
  const ref = jobReference(app);
  const roleRef = ref ? `${app.role} (${ref})` : app.role;
  const proof = candidate.proofPoints?.[proofIndex] ?? candidate.proofPoints?.[0] ?? null;
  const proofLine = proof ? `${proof.name}: ${proof.metric}` : "";
  const applied = String(app.status).toLowerCase() !== "evaluated" && String(app.status).toLowerCase() !== "speculative";
  const link = plainUrl(app.url);

  const noteParts = [
    hello,
    `I'm ${candidate.name}, ${candidate.headline}.`,
    `I ${applied ? "applied" : "am applying"} for ${roleRef} at ${app.company} and would value connecting.`,
  ];
  let connectionNote = noteParts.join(" ");
  if (connectionNote.length > CONNECTION_NOTE_LIMIT) {
    connectionNote = `${hello} I'm ${candidate.name}. I ${applied ? "applied" : "am applying"} for ${roleRef} at ${app.company} and would value connecting.`;
  }
  connectionNote = connectionNote.slice(0, CONNECTION_NOTE_LIMIT);

  const lines = [
    hello,
    "",
    `I'm ${candidate.name}, ${candidate.headline}${candidate.years ? ` with ${candidate.years}` : ""}.`,
    applied
      ? `I've applied for ${roleRef} at ${app.company}${app.location ? ` (${app.location})` : ""}.`
      : `I'm applying for ${roleRef} at ${app.company}${app.location ? ` (${app.location})` : ""}.`,
  ];
  if (proofLine) lines.push(`One relevant result: ${proofLine}.`);
  lines.push(
    applied
      ? "If you think I'm a fit, would you be open to referring me or flagging my application to the hiring team? Completely fine if not."
      : "If you think I'm a fit, would you be open to referring me? Completely fine if not.",
  );
  if (link) lines.push(`Job link: ${link}`);
  lines.push("My CV is attached.", "", "Thank you,", candidate.name);
  return { connectionNote, message: lines.join("\n") };
}

const GENERIC_COMPANY_WORDS = new Set([
  "india", "pvt", "private", "ltd", "limited", "inc", "llc", "llp", "corp", "corporation",
  "co", "company", "gmbh", "ag", "se", "plc", "group", "the", "and",
]);

function companyWords(name) {
  return normalizeCompanyKey(name).split(" ").filter((w) => w && !GENERIC_COMPANY_WORDS.has(w));
}

/**
 * The core's matcher calls a pair "weak" when the names share any distinctive
 * word, which pairs "Globex Labs India" with "Initech Motors India". A weak match
 * is kept here only when every word of the tracked company's name appears in
 * the connection's employer ("Globex" in "Globex Labs India"). The page still badges
 * it "check company", because containment can join two different employers.
 */
export function keepWeakMatch(trackedCompany, connectionCompany) {
  const want = companyWords(trackedCompany);
  const have = new Set(companyWords(connectionCompany));
  return want.length > 0 && want.every((w) => have.has(w));
}

export function normalizeCompanyKey(name) {
  return String(name ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Join everything into one card per active application.
 *
 * `joinResult` is linkedin-join.mjs's JSON (or null when no export exists).
 * The core dedupes targets per employer, so two rows for one employer share one target:
 * look up by tracker # first, then by company key.
 */
export function buildReferralView({ applications, joinResult, referrals, today, secondDegreeUrl }) {
  const byNum = new Map();
  const byCompany = new Map();
  for (const t of joinResult?.targets ?? []) {
    if (t.tracker?.num) byNum.set(String(t.tracker.num).trim(), t);
    byCompany.set(normalizeCompanyKey(t.company), t);
  }
  const cards = applications
    .filter((a) => REFERRAL_APP_STATES.has(String(a.status).toLowerCase()))
    .map((app) => {
      const target = byNum.get(String(app.n).trim()) ?? byCompany.get(normalizeCompanyKey(app.company)) ?? null;
      const asks = referrals
        .filter((r) => String(r.appNum).trim() === String(app.n).trim())
        .map((r) => ({ ...r, nudge: nextNudge(r, today) }));
      const askedKeys = new Set(asks.map((r) => contactKey(r.contactName)));
      const connections = (target?.connections ?? [])
        .filter((c) => c.match !== "weak" || keepWeakMatch(app.company, c.linkedinCompany))
        .map((c) => ({
        name: c.name,
        title: c.title ?? "",
        linkedinCompany: c.linkedinCompany ?? "",
        linkedin: c.linkedin ?? "",
        connectedOn: c.connectedOn ?? "",
        match: c.match,
        tracked: askedKeys.has(contactKey(c.name)),
      }));
      return {
        app: {
          n: app.n, company: app.company, role: app.role, status: app.status, score: app.score,
          location: app.location ?? "", url: app.url ?? "", notes: app.notes ?? "",
        },
        jobRef: jobReference(app),
        connections,
        asks,
        secondDegreeSearch: target?.secondDegreeSearch ?? secondDegreeUrl(app.company),
        teamSearch: teamSearchUrl(app),
        peopleSearches: peopleSearches(app),
        referred: asks.some((r) => r.status === "referred"),
        nudgesDue: asks.filter((r) => r.nudge.due).length,
      };
    })
    .sort((a, b) =>
      Number(b.nudgesDue > 0) - Number(a.nudgesDue > 0) ||
      Number(b.connections.length > 0) - Number(a.connections.length > 0) ||
      (Number(b.app.n) || 0) - (Number(a.app.n) || 0));
  return {
    cards,
    totals: {
      applications: cards.length,
      withConnections: cards.filter((c) => c.connections.length).length,
      asks: cards.reduce((n, c) => n + c.asks.length, 0),
      referred: cards.filter((c) => c.referred).length,
      nudgesDue: cards.reduce((n, c) => n + c.nudgesDue, 0),
    },
  };
}

/** Same people-search URL shape the core builds (linkedin-join.mjs). */
export function secondDegreeSearchUrl(company) {
  const q = encodeURIComponent(String(company || "").trim());
  return `https://www.linkedin.com/search/results/people/?keywords=${q}&network=%5B%22S%22%5D`;
}

const ROLE_STOPWORDS = new Set(["senior", "sr", "junior", "jr", "lead", "the", "and", "of", "for", "t1", "t2", "t3", "-"]);

/**
 * People search for the TEAM, any degree: company plus the role's key words
 * (e.g. "Acme Smart Automation"). The user opens it; nothing is fetched.
 */
export function teamSearchUrl(app) {
  const roleWords = String(app.role ?? "")
    .replace(/\(.*?\)/g, " ")
    .split(/[\s,/–-]+/)
    .filter((w) => w && !ROLE_STOPWORDS.has(w.toLowerCase()))
    .slice(-3);
  const q = encodeURIComponent([app.company, ...roleWords].join(" ").trim());
  return `https://www.linkedin.com/search/results/people/?keywords=${q}`;
}

function peopleUrl(keywords) {
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(keywords.replace(/\s+/g, " ").trim())}`;
}

/** The company name as people write it on LinkedIn: no "(Pune)" or legal suffix. */
function searchCompany(company) {
  return String(company ?? "").replace(/\(.*?\)/g, " ").replace(/\b(India|Pvt\.?|Private|Ltd\.?|Limited)\b/gi, " ").replace(/\s+/g, " ").trim();
}

/**
 * Who to look for, best first. Each is a LinkedIn people search the user opens
 * while signed in; career-ops builds the link and never fetches it.
 *   team     people doing this kind of work at the company (best referrers)
 *   managers leads and managers of that work (strong, but busier)
 *   role     anyone whose profile mentions this role's own words
 * LinkedIn keyword search understands quoted company names and OR.
 */
export function peopleSearches(app) {
  const company = `"${searchCompany(app.company)}"`;
  return [
    {
      id: "team",
      label: "Automation team",
      hint: "Developers and consultants doing this work. Best people to ask.",
      url: peopleUrl(`${company} (UiPath OR RPA OR automation)`),
    },
    {
      id: "managers",
      label: "Managers & leads",
      hint: "Can push your CV to the hiring manager. Keep the ask short.",
      url: peopleUrl(`${company} automation (manager OR lead OR head)`),
    },
    {
      id: "role",
      label: "Same role title",
      hint: "People whose profile matches this job's title.",
      url: teamSearchUrl({ ...app, company: searchCompany(app.company) }),
    },
  ];
}

/**
 * A readable name from a pasted LinkedIn profile URL, as a starting value the
 * user can correct: /in/priya-sharma-1a2b3c → "Priya Sharma". "" when the URL
 * is not a linkedin.com/in/ profile.
 */
export function nameFromProfileUrl(url) {
  const m = String(url ?? "").match(/^https?:\/\/([a-z]+\.)?linkedin\.com\/in\/([^/?#]+)/i);
  if (!m) return "";
  let slug;
  try { slug = decodeURIComponent(m[2]); } catch { slug = m[2]; }
  return slug
    .split("-")
    .filter((w) => w && !/\d/.test(w))
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/** A profile link reduced to https://www.linkedin.com/in/{slug}, or null. */
export function cleanProfileUrl(url) {
  const m = String(url ?? "").trim().match(/^https?:\/\/([a-z]+\.)?linkedin\.com\/in\/([^/?#\s]+)/i);
  return m ? `https://www.linkedin.com/in/${m[2]}` : null;
}
