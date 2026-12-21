import assert from "node:assert/strict";
import test from "node:test";
import {
  parseReferrals,
  serializeReferrals,
  upsertReferral,
  nextNudge,
  buildReferralDraft,
  buildReferralView,
  jobReference,
  looksLikeConnectionsCsv,
  secondDegreeSearchUrl,
  teamSearchUrl,
  CONNECTION_NOTE_LIMIT,
  keepWeakMatch,
  peopleSearches,
  nameFromProfileUrl,
  cleanProfileUrl,
} from "../../src/lib/referrals-core.mjs";

const candidate = {
  name: "Asha Rao",
  headline: "RPA developer",
  years: "6 years",
  proofPoints: [{ name: "Invoice bot", metric: "400 invoices/day automated" }],
};

test("parse/serialize round-trips and reports bad rows instead of dropping them", () => {
  const rows = upsertReferral([], { appNum: "8", company: "Acme", contactName: "Ravi K", status: "asked" }, "2026-12-16");
  const text = serializeReferrals(rows);
  const { rows: back, bad } = parseReferrals(`${text}junk line\n9\tX\tY\t\tmaybe\n`);
  assert.equal(back.length, 1);
  assert.equal(back[0].contactName, "Ravi K");
  assert.equal(back[0].askedOn, "2026-12-16");
  assert.equal(bad.length, 2);
});

test("upsert updates by app # + contact name and stamps dates", () => {
  let rows = upsertReferral([], { appNum: "8", contactName: "Ravi K", status: "asked" }, "2026-12-01");
  rows = upsertReferral(rows, { appNum: "8", contactName: "ravi  k", status: "followed-up" }, "2026-12-08");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].askedOn, "2026-12-01");
  assert.equal(rows[0].followedUpOn, "2026-12-08");
  assert.throws(() => upsertReferral(rows, { appNum: "8", contactName: "A", status: "spam" }, "2026-12-08"));
  assert.throws(() => upsertReferral(rows, { appNum: "", contactName: "A", status: "asked" }, "2026-12-08"));
});

test("cells never carry tabs or newlines into the TSV", () => {
  const rows = upsertReferral([], { appNum: "1", contactName: "A\tB", status: "asked", notes: "x\ny" }, "2026-12-01");
  const line = serializeReferrals(rows).split("\n")[1];
  assert.equal(line.split("\t").length, 9);
});

test("one follow-up after 7 days, then move on", () => {
  assert.deepEqual(nextNudge({ status: "asked", askedOn: "2026-12-01" }, "2026-12-07"), { due: false, on: "2026-12-08", action: "follow-up" });
  assert.equal(nextNudge({ status: "asked", askedOn: "2026-12-01" }, "2026-12-08").due, true);
  assert.equal(nextNudge({ status: "followed-up", followedUpOn: "2026-12-08" }, "2026-12-15").action, "move-on");
  assert.equal(nextNudge({ status: "referred", askedOn: "2026-12-01" }, "2027-01-01").due, false);
});

test("jobReference finds job and requisition IDs", () => {
  assert.equal(jobReference({ notes: "Applied. Job ID 10001" }), "10001");
  assert.equal(jobReference({ notes: "Req 220002 shortlisted" }), "220002");
  assert.equal(jobReference({ url: "https://careers.example.com/job?jobId=330003" }), "330003");
  assert.equal(jobReference({ notes: "", url: "" }), "");
  assert.equal(jobReference({ notes: "Tool X + cert Y required (gap)" }), "");
  assert.equal(jobReference({ notes: "Pune; Req-44004; Power Platform" }), "44004");
  assert.equal(jobReference({ notes: "req JR500005; Hyderabad" }), "JR500005");
  assert.equal(
    jobReference({ notes: "same family as Globex Req 220002; Applied via Globex careers (SmartRecruiters 700000000000006)" }),
    "700000000000006",
  );
});

test("draft uses only candidate facts and respects the note limit", () => {
  const app = { company: "Acme", role: "UiPath Developer", status: "Applied", notes: "Job ID 123", url: "https://acme.jobs/123", location: "Pune" };
  const { connectionNote, message } = buildReferralDraft({ candidate, app, contactName: "Ravi Kumar" });
  assert.ok(connectionNote.length <= CONNECTION_NOTE_LIMIT);
  assert.match(message, /^Hi Ravi,/);
  assert.match(message, /I've applied for UiPath Developer \(123\) at Acme \(Pune\)/);
  assert.match(message, /Invoice bot: 400 invoices\/day automated/);
  assert.match(message, /flagging my application/);
  assert.match(message, /Job link: https:\/\/acme\.jobs\/123/);

  const evaluated = buildReferralDraft({ candidate: { ...candidate, proofPoints: [] }, app: { ...app, status: "Evaluated", url: "" } });
  assert.match(evaluated.message, /^Hi,/);
  assert.match(evaluated.message, /would you be open to referring me\?/);
  assert.doesNotMatch(evaluated.message, /One relevant result/);
  assert.doesNotMatch(evaluated.message, /Job link/);

  const long = buildReferralDraft({ candidate: { ...candidate, headline: "x".repeat(400) }, app });
  assert.ok(long.connectionNote.length <= CONNECTION_NOTE_LIMIT);
});

test("view joins connections by tracker # and company, skips closed rows", () => {
  const applications = [
    { n: "8", company: "Globex", role: "Consultant", status: "Applied", score: "4.0/5" },
    { n: "9", company: "Globex", role: "Analyst", status: "Evaluated", score: "3.0/5" },
    { n: "4", company: "Old Co", role: "Dev", status: "Rejected", score: "3/5" },
    { n: "10", company: "Initech", role: "Automation Consultant", status: "Evaluated", score: "3.5/5" },
  ];
  const joinResult = {
    targets: [{
      company: "Globex", tracker: { num: "8" }, secondDegreeSearch: "https://example/globex",
      connections: [{ name: "Ravi K", title: "Dev", linkedinCompany: "Globex India", match: "strong" }],
    }],
  };
  const referrals = [{ appNum: "8", contactName: "Ravi K", status: "asked", askedOn: "2026-12-01" }];
  const view = buildReferralView({ applications, joinResult, referrals, today: "2026-12-16", secondDegreeUrl: secondDegreeSearchUrl });
  assert.equal(view.cards.length, 3);
  assert.equal(view.cards[0].app.n, "8"); // nudge due sorts first
  assert.equal(view.cards[0].connections[0].tracked, true);
  const globex9 = view.cards.find((c) => c.app.n === "9");
  assert.equal(globex9.connections.length, 1); // same employer, found by company key
  const initech = view.cards.find((c) => c.app.n === "10");
  assert.equal(initech.connections.length, 0);
  assert.match(initech.secondDegreeSearch, /keywords=Initech&network=/);
  assert.equal(view.totals.nudgesDue, 1);
  assert.equal(view.totals.withConnections, 2);
});

test("view works with no LinkedIn export", () => {
  const view = buildReferralView({
    applications: [{ n: "1", company: "Acme", role: "Dev", status: "Applied" }],
    joinResult: null, referrals: [], today: "2026-12-16", secondDegreeUrl: secondDegreeSearchUrl,
  });
  assert.equal(view.cards[0].connections.length, 0);
});

test("Connections.csv detection tolerates LinkedIn's preamble", () => {
  assert.equal(looksLikeConnectionsCsv("Notes:\n\"When exporting...\"\n\nFirst Name,Last Name,URL,Email Address,Company,Position,Connected On\n"), true);
  assert.equal(looksLikeConnectionsCsv("name,email\nA,b"), false);
});

test("team search adds the role's key words", () => {
  assert.equal(
    teamSearchUrl({ company: "Umbrella", role: "Developer - Smart Automation (10001)" }),
    "https://www.linkedin.com/search/results/people/?keywords=Developer%20Smart%20Automation".replace("keywords=", "keywords=Umbrella%20"),
  );
});

test("a loose company match is kept only when the tracked name is contained", () => {
  assert.equal(keepWeakMatch("Globex", "Globex Labs India"), true);
  assert.equal(keepWeakMatch("Initech Motors India", "Globex Labs India"), false);
  assert.equal(keepWeakMatch("India", "Globex Labs India"), false);
});

test("people searches quote the company and drop location and legal words", () => {
  const [team, managers, role] = peopleSearches({ company: "Initech Motors India", role: "Process Automation Engineer" });
  assert.equal(decodeURIComponent(team.url.split("keywords=")[1]), '"Initech Motors" (UiPath OR RPA OR automation)');
  assert.match(decodeURIComponent(managers.url), /"Initech Motors" automation \(manager OR lead OR head\)/);
  assert.match(decodeURIComponent(role.url), /Initech Motors Process Automation Engineer/);
});

test("a pasted profile URL gives a starting name and a clean link", () => {
  assert.equal(nameFromProfileUrl("https://www.linkedin.com/in/priya-sharma-1a2b3c4/?trk=x"), "Priya Sharma");
  assert.equal(nameFromProfileUrl("https://in.linkedin.com/in/ravi-k"), "Ravi K");
  assert.equal(nameFromProfileUrl("https://example.com/in/x"), "");
  assert.equal(cleanProfileUrl("https://in.linkedin.com/in/ravi-k/details?x=1"), "https://www.linkedin.com/in/ravi-k");
  assert.equal(cleanProfileUrl("linkedin.com/in/x"), null);
});
