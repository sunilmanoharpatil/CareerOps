import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { careerOpsRoot, readApplications } from "@/lib/career-ops";
import { runCoreCli } from "@/lib/core-cli";
import { atomicWrite } from "@/lib/core/safe-write";
import { localISODate } from "@/lib/followups";
import { readJsonObject } from "@/lib/json-body";
import {
  buildReferralView,
  looksLikeConnectionsCsv,
  parseReferrals,
  secondDegreeSearchUrl,
  serializeReferrals,
  upsertReferral,
  REFERRAL_STATUSES,
} from "@/lib/referrals-core.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The Referrals page: who in the user's OWN network works where they applied.
// Reads data/Connections.csv (the user's LinkedIn export, matched by the core's
// linkedin-join.mjs) and data/referrals.tsv (this page's status log). Both are
// user layer and git-ignored. Nothing here contacts LinkedIn or sends anything.

const MAX_CSV_BYTES = 15 * 1024 * 1024;

function connectionsPath(root: string) {
  return path.join(root, "data", "Connections.csv");
}
function referralsPath(root: string) {
  return path.join(root, "data", "referrals.tsv");
}

function readOptional(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

type Candidate = { name: string; headline: string; years: string; proofPoints: { name: string; metric: string }[] };

/** Only facts the user wrote in config/profile.yml; nothing is inferred. */
function readCandidate(root: string): Candidate {
  const text = readOptional(path.join(root, "config", "profile.yml"));
  const doc = (text ? yaml.load(text) : null) as Record<string, any> | null;
  const proof = Array.isArray(doc?.narrative?.proof_points) ? doc!.narrative.proof_points : [];
  return {
    name: String(doc?.candidate?.full_name ?? "").trim(),
    headline: String(doc?.narrative?.headline ?? "").trim(),
    years: "",
    proofPoints: proof
      .filter((p: any) => p?.name && p?.hero_metric)
      .map((p: any) => ({ name: String(p.name), metric: String(p.hero_metric) })),
  };
}

export async function GET() {
  try {
    const root = careerOpsRoot();
    const csv = connectionsPath(root);
    const hasExport = fs.existsSync(csv);
    let joinResult: unknown = null;
    let joinError = "";
    if (hasExport) {
      const r = await runCoreCli("linkedin-join", ["--tracker-only", "--include-weak", "--csv", csv], { maxBuffer: 32 * 1024 * 1024 });
      if (r.code === 0) {
        try {
          joinResult = JSON.parse(r.stdout);
        } catch {
          joinError = "Could not read the connection matcher's output.";
        }
      } else {
        joinError = (r.stderr || r.stdout).trim().split("\n")[0] || "The connection matcher failed.";
      }
    }
    const { rows, bad } = parseReferrals(readOptional(referralsPath(root)) ?? "");
    const view = buildReferralView({
      applications: readApplications(),
      joinResult,
      referrals: rows,
      today: localISODate(),
      secondDegreeUrl: secondDegreeSearchUrl,
    });
    const totals = (joinResult as { totals?: { connections?: number } } | null)?.totals;
    return Response.json({
      ...view,
      candidate: readCandidate(root),
      hasExport,
      connectionCount: totals?.connections ?? 0,
      exportUpdated: hasExport ? fs.statSync(csv).mtime.toISOString().slice(0, 10) : null,
      joinError,
      badRows: bad,
    });
  } catch (err) {
    return Response.json({ error: (err as Error).message || "Could not load referrals." }, { status: 500 });
  }
}

type PostBody = {
  action?: string;
  csv?: string;
  appNum?: string | number;
  company?: string;
  contactName?: string;
  contactLinkedin?: string;
  status?: string;
  notes?: string;
};

export async function POST(req: Request) {
  const body = await readJsonObject<PostBody>(req, { maxBytes: MAX_CSV_BYTES + 4096 });
  if (!body) return Response.json({ error: "Expected a JSON body (an export over 15 MB is too large)." }, { status: 400 });
  const root = careerOpsRoot();

  if (body.action === "import") {
    if (typeof body.csv !== "string" || !looksLikeConnectionsCsv(body.csv)) {
      return Response.json(
        { error: "That isn't LinkedIn's Connections.csv. It needs the First Name, Last Name and Company columns." },
        { status: 400 },
      );
    }
    atomicWrite(connectionsPath(root), body.csv);
    return Response.json({ ok: true });
  }

  if (body.action === "status") {
    if (!REFERRAL_STATUSES.includes(String(body.status))) {
      return Response.json({ error: `status must be one of ${REFERRAL_STATUSES.join(", ")}` }, { status: 400 });
    }
    try {
      const file = referralsPath(root);
      // Read, update and write with no await in between: one request at a time.
      const existing = readOptional(file) ?? "";
      const { rows, bad } = parseReferrals(existing);
      const next = upsertReferral(rows, {
        appNum: String(body.appNum ?? ""),
        company: body.company,
        contactName: body.contactName,
        contactLinkedin: body.contactLinkedin,
        status: body.status,
        notes: body.notes,
      }, localISODate());
      // Rows the parser could not read are kept verbatim, never dropped.
      const lines = existing.split(/\r?\n/);
      const badLines = bad.map((b) => lines[b.line - 1]);
      atomicWrite(file, serializeReferrals(next) + (badLines.length ? badLines.join("\n") + "\n" : ""));
      return Response.json({ ok: true });
    } catch (err) {
      return Response.json({ error: (err as Error).message }, { status: 400 });
    }
  }

  return Response.json({ error: "action must be import or status" }, { status: 400 });
}
