"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, Search, Upload, UserPlus, Users, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CompanyLogo } from "@/components/company-logo";
import { PageFrame } from "@/components/page-frame";
import { scoreTone } from "@/lib/format";
import { cn } from "@/lib/cn";
import {
  buildReferralDraft,
  cleanProfileUrl,
  CONNECTION_NOTE_LIMIT,
  nameFromProfileUrl,
  REFERRAL_STATUSES,
  STATUS_LABELS,
} from "@/lib/referrals-core.mjs";

type Connection = {
  name: string; title: string; linkedinCompany: string; linkedin: string;
  connectedOn: string; match: string; tracked: boolean;
};
type Ask = {
  appNum: string; company: string; contactName: string; contactLinkedin: string; status: string;
  askedOn: string; followedUpOn: string; updatedOn: string; notes: string;
  nudge: { due: boolean; on: string | null; action: "follow-up" | "move-on" | null };
};
type CardData = {
  app: { n: string; company: string; role: string; status: string; score: string; location: string; url: string; notes: string };
  jobRef: string;
  connections: Connection[];
  asks: Ask[];
  secondDegreeSearch: string;
  teamSearch: string;
  peopleSearches: { id: string; label: string; hint: string; url: string }[];
  referred: boolean;
  nudgesDue: number;
};
type Candidate = { name: string; headline: string; years: string; proofPoints: { name: string; metric: string }[] };
type Payload = {
  cards: CardData[];
  totals: { applications: number; withConnections: number; asks: number; referred: number; nudgesDue: number };
  candidate: Candidate;
  hasExport: boolean;
  connectionCount: number;
  exportUpdated: string | null;
  joinError: string;
  badRows: { line: number; text: string }[];
  error?: string;
};

type Contact = { name: string; linkedin: string };

const statusTone = (s: string) =>
  s === "referred" ? "good" : s === "declined" ? "bad" : s === "asked" || s === "followed-up" ? "info" : "muted";

export function ReferralsView() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "known" | "due">("all");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/referrals", { cache: "no-store" });
      const json = (await res.json()) as Payload;
      if (!res.ok) throw new Error(json.error || "Could not load referrals.");
      setData(json);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const saveStatus = useCallback(async (card: CardData, contact: Contact, status: string) => {
    const res = await fetch("/api/referrals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "status", appNum: card.app.n, company: card.app.company,
        contactName: contact.name, contactLinkedin: contact.linkedin, status,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Could not save.");
    await load();
  }, [load]);

  const cards = useMemo(() => {
    const all = data?.cards ?? [];
    if (filter === "known") return all.filter((c) => c.connections.length);
    if (filter === "due") return all.filter((c) => c.nudgesDue);
    return all;
  }, [data, filter]);

  return (
    <PageFrame width="wide">
      <header className="mb-6">
        <h1 className="font-display text-2xl tracking-tight text-landing">Referrals</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Find the right person inside each company you applied to, send a short ask, and track the answer. Drafts
          use only your profile. You send every message yourself on LinkedIn; nothing is sent from here.
        </p>
      </header>

      {error && <p className="mb-4 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-400">{error}</p>}

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <HowItWorks />
        <WhoToAsk />
      </div>

      {data && (
        <div className="mt-6 flex flex-wrap items-center gap-2 text-sm">
          <Stat label="Active applications" value={data.totals.applications} />
          {data.hasExport && <Stat label="With people you know" value={data.totals.withConnections} />}
          <Stat label="Asks sent" value={data.totals.asks} />
          <Stat label="Referred" value={data.totals.referred} />
          <Stat label="Follow-ups due" value={data.totals.nudgesDue} warn={data.totals.nudgesDue > 0} />
          <div className="ml-auto flex gap-1" role="group" aria-label="Filter">
            {(data.hasExport
              ? ([["all", "All"], ["known", "People I know"], ["due", "Follow-ups due"]] as const)
              : ([["all", "All"], ["due", "Follow-ups due"]] as const)
            ).map(([k, label]) => (
              <Button key={k} size="sm" variant={filter === k ? "primary" : "outline"} onClick={() => setFilter(k)}>
                {label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {data?.badRows.length ? (
        <p className="mt-3 text-xs text-amber-800 dark:text-amber-400">
          {data.badRows.length} line(s) in data/referrals.tsv could not be read and were left as they are.
        </p>
      ) : null}

      <div className="mt-4 space-y-4">
        {loading && !data && (
          <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading…</p>
        )}
        {data && cards.length === 0 && (
          <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted">
            {filter === "all" ? "No Evaluated or Applied roles in your tracker yet." : "Nothing here for this filter."}
          </p>
        )}
        {data && cards.map((card) => (
          <ReferralCard key={card.app.n} card={card} candidate={data.candidate} hasExport={data.hasExport} onStatus={saveStatus} />
        ))}
      </div>

      <details className="mt-8 rounded-2xl border border-border bg-surface/30 p-4" open={Boolean(data?.hasExport)}>
        <summary className="cursor-pointer text-sm font-medium">Optional: also show people you already know (LinkedIn connections export)</summary>
        <div className="mt-3"><ImportPanel data={data} onImported={load} /></div>
      </details>
    </PageFrame>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <span className={cn("rounded-lg border border-border bg-surface px-3 py-1.5", warn && "border-amber-500/50")}>
      <span className="font-semibold tabular-nums">{value}</span> <span className="text-muted">{label}</span>
    </span>
  );
}

function ImportPanel({ data, onImported }: { data: Payload | null; onImported: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setMsg("");
    try {
      const csv = await file.text();
      const res = await fetch("/api/referrals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "import", csv }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Import failed.");
      await onImported();
      setMsg("Imported. Your connections are matched to your tracker below.");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <section className="rounded-2xl border border-border bg-surface/50 p-5">
      <h2 className="flex items-center gap-2 font-medium"><Users className="size-4" /> Your LinkedIn network</h2>
      {data?.hasExport ? (
        <p className="mt-1 text-sm text-muted">
          {data.connectionCount.toLocaleString()} connections, imported {data.exportUpdated}. Re-import every few weeks
          to pick up new connections.
        </p>
      ) : (
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">
          <li>
            On LinkedIn, open Settings → Data privacy → <em>Get a copy of your data</em>, choose <em>Connections</em>,
            and request the archive. LinkedIn emails a link, usually within minutes.
          </li>
          <li>Unzip it and upload <span className="font-mono">Connections.csv</span> here.</li>
        </ol>
      )}
      {data?.joinError && <p className="mt-2 text-sm text-red-700 dark:text-red-400">{data.joinError}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
        <Button onClick={() => input.current?.click()} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
          {data?.hasExport ? "Re-import Connections.csv" : "Upload Connections.csv"}
        </Button>
        <span className="text-xs text-muted">Stays on this computer, in data/ (never pushed to the code repo).</span>
      </div>
      {msg && <p className="mt-2 text-sm">{msg}</p>}
    </section>
  );
}

function HowItWorks() {
  return (
    <section className="rounded-2xl border border-border bg-surface/50 p-5 text-sm">
      <h2 className="font-medium">How it works</h2>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
        <li>Sign in to LinkedIn in this browser once.</li>
        <li>On a role below, open <strong className="text-foreground">Automation team</strong> (or Managers &amp; leads). LinkedIn shows the people at that company.</li>
        <li>Pick one or two people in the team, copy their profile link, and paste it in <strong className="text-foreground">Ask someone</strong>.</li>
        <li>Copy the connection note and the message, send them from LinkedIn, then mark the ask as sent. The page reminds you to follow up once after a week.</li>
      </ol>
    </section>
  );
}

function WhoToAsk() {
  return (
    <section className="rounded-2xl border border-border bg-surface/50 p-5 text-sm">
      <h2 className="font-medium">Who to ask</h2>
      <ul className="mt-2 space-y-1 text-muted">
        <li><strong className="text-foreground">Best:</strong> someone in the team doing the work.</li>
        <li><strong className="text-foreground">Good:</strong> a manager, or a former colleague or alumnus there.</li>
        <li><strong className="text-foreground">Skip:</strong> HR, recruiters and interns. They receive referrals; they don&apos;t make them.</li>
        <li>Connect first, ask after they accept. Follow up once after a week, then ask someone else.</li>
        <li>Never pay for a referral.</li>
      </ul>
    </section>
  );
}

function ReferralCard({
  card, candidate, hasExport, onStatus,
}: {
  card: CardData;
  candidate: Candidate;
  hasExport: boolean;
  onStatus: (card: CardData, contact: Contact, status: string) => Promise<void>;
}) {
  const [draftFor, setDraftFor] = useState<Contact | null>(null);
  const [adding, setAdding] = useState(false);
  const fresh = card.connections.filter((c) => !c.tracked);

  return (
    <section className="rounded-2xl border border-border bg-surface/50 p-5">
      <div className="flex flex-wrap items-start gap-3">
        <CompanyLogo name={card.app.company} size={28} />
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">
            {card.app.company} <span className="text-muted">· {card.app.role}</span>
          </h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>#{card.app.n}</span>
            <Badge tone={card.app.status === "Applied" ? "info" : "muted"}>{card.app.status}</Badge>
            {card.app.score && <Badge tone={scoreTone(card.app.score)}>{card.app.score}</Badge>}
            {card.jobRef && <span>Job ID {card.jobRef}</span>}
            {card.app.location && <span>{card.app.location}</span>}
            {card.referred && <Badge tone="good">Referred</Badge>}
          </p>
        </div>
      </div>

      <div className="mt-4">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Find the right person on LinkedIn</h4>
        <div className="mt-2 flex flex-wrap gap-2">
          {card.peopleSearches.map((q, i) => (
            <a
              key={q.id}
              className={cn(linkBtn, i === 0 && "border-brand/60 bg-brand/10")}
              href={q.url}
              target="_blank"
              rel="noreferrer"
              title={q.hint}
            >
              <Search className="size-3.5" /> {q.label}
            </a>
          ))}
          <Button size="sm" onClick={() => setAdding((v) => !v)}>
            <UserPlus className="size-3.5" /> Ask someone
          </Button>
        </div>
        <p className="mt-1 text-xs text-muted">{card.peopleSearches[0]?.hint} Found someone? Copy their profile link and use Ask someone.</p>
      </div>

      {adding && (
        <AddContact
          onCancel={() => setAdding(false)}
          onAdd={(c) => { setAdding(false); setDraftFor(c); }}
        />
      )}

      {card.asks.length > 0 && (
        <div className="mt-4">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Asks</h4>
          <ul className="mt-1 divide-y divide-border">
            {card.asks.map((a) => (
              <AskRow key={a.contactName} ask={a} onStatus={(s) => onStatus(card, { name: a.contactName, linkedin: a.contactLinkedin }, s)}
                onDraft={() => setDraftFor({ name: a.contactName, linkedin: a.contactLinkedin })} />
            ))}
          </ul>
        </div>
      )}

      {hasExport && (
      <div className="mt-4">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">People you know here</h4>
        {fresh.length === 0 ? (
          <p className="mt-1 text-sm text-muted">
            {card.connections.length
              ? "Everyone you know here is already in your asks."
              : "No 1st-degree connections found. Use the searches above."}
          </p>
        ) : (
          <ul className="mt-1 divide-y divide-border">
            {fresh.map((c) => (
              <li key={c.name + c.linkedin} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="font-medium">{c.name}</span>
                <span className="text-muted">{c.title}{c.linkedinCompany && ` · ${c.linkedinCompany}`}</span>
                {c.match !== "exact" && <Badge tone="warn" title="Company names differ; check it is the same employer">check company</Badge>}
                <span className="ml-auto flex gap-2">
                  {c.linkedin && (
                    <a className={linkBtn} href={c.linkedin} target="_blank" rel="noreferrer">
                      <ExternalLink className="size-3.5" /> Profile
                    </a>
                  )}
                  <Button size="sm" onClick={() => setDraftFor({ name: c.name, linkedin: c.linkedin })}>Draft ask</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      )}

      {draftFor && (
        <DraftPanel
          key={draftFor.name}
          card={card}
          candidate={candidate}
          contact={draftFor}
          alreadyAsked={card.asks.some((a) => a.contactName.toLowerCase() === draftFor.name.toLowerCase() && a.status !== "not-asked")}
          onClose={() => setDraftFor(null)}
          onMarkAsked={async () => { await onStatus(card, draftFor, "asked"); setDraftFor(null); }}
        />
      )}
    </section>
  );
}

const linkBtn =
  "inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1.5 text-xs font-medium hover:bg-surface-hover";

function AskRow({ ask, onStatus, onDraft }: { ask: Ask; onStatus: (s: string) => Promise<void>; onDraft: () => void }) {
  const [busy, setBusy] = useState(false);
  const change = async (s: string) => {
    setBusy(true);
    try { await onStatus(s); } finally { setBusy(false); }
  };
  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-sm">
      <span className="font-medium">{ask.contactName}</span>
      {ask.contactLinkedin && (
        <a href={ask.contactLinkedin} target="_blank" rel="noreferrer" className="text-muted hover:text-foreground" aria-label="LinkedIn profile">
          <ExternalLink className="size-3.5" />
        </a>
      )}
      <Badge tone={statusTone(ask.status)}>{STATUS_LABELS[ask.status as keyof typeof STATUS_LABELS]}</Badge>
      {ask.askedOn && <span className="text-xs text-muted">asked {ask.askedOn}</span>}
      {ask.followedUpOn && <span className="text-xs text-muted">· followed up {ask.followedUpOn}</span>}
      {ask.nudge.action && (
        <span className={cn("text-xs", ask.nudge.due ? "font-medium text-amber-800 dark:text-amber-400" : "text-muted")}>
          {ask.nudge.action === "follow-up"
            ? ask.nudge.due ? "· Follow up once now" : `· Follow up on ${ask.nudge.on}`
            : ask.nudge.due ? "· No answer: ask someone else" : `· Wait until ${ask.nudge.on}`}
        </span>
      )}
      <span className="ml-auto flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onDraft}>Draft</Button>
        <select
          aria-label={`Status for ${ask.contactName}`}
          className="rounded-md border border-border bg-surface px-2 py-1 text-xs"
          value={ask.status}
          disabled={busy}
          onChange={(e) => void change(e.target.value)}
        >
          {REFERRAL_STATUSES.map((s: string) => (
            <option key={s} value={s}>{STATUS_LABELS[s as keyof typeof STATUS_LABELS]}</option>
          ))}
        </select>
      </span>
    </li>
  );
}

function AddContact({ onAdd, onCancel }: { onAdd: (c: Contact) => void; onCancel: () => void }) {
  const [linkedin, setLinkedin] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const clean = cleanProfileUrl(linkedin);
  const urlBad = linkedin.trim() !== "" && !clean;
  const ok = name.trim().length > 1 && !urlBad;
  const onUrl = (v: string) => {
    setLinkedin(v);
    if (!nameTouched) setName(nameFromProfileUrl(v.trim()));
  };
  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-2 rounded-xl border border-dashed border-border p-3"
      onSubmit={(e) => { e.preventDefault(); if (ok) onAdd({ name: name.trim(), linkedin: clean ?? "" }); }}
    >
      <label className="min-w-72 flex-[2] text-xs text-muted">
        Their LinkedIn profile link
        <input className={inputCls} value={linkedin} onChange={(e) => onUrl(e.target.value)} placeholder="https://www.linkedin.com/in/…" autoFocus />
        {urlBad && <span className="mt-1 block text-red-700 dark:text-red-400">Paste a profile link that starts with https://www.linkedin.com/in/</span>}
      </label>
      <label className="min-w-48 flex-1 text-xs text-muted">
        Name (check it)
        <input className={inputCls} value={name} onChange={(e) => { setNameTouched(true); setName(e.target.value); }} placeholder="Priya Sharma" />
      </label>
      <Button size="sm" type="submit" disabled={!ok}>Draft ask</Button>
      <Button size="sm" variant="ghost" type="button" onClick={onCancel}>Cancel</Button>
    </form>
  );
}

const inputCls = "mt-1 block w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-foreground";

function DraftPanel({
  card, candidate, contact, alreadyAsked, onClose, onMarkAsked,
}: {
  card: CardData;
  candidate: Candidate;
  contact: Contact;
  alreadyAsked: boolean;
  onClose: () => void;
  onMarkAsked: () => Promise<void>;
}) {
  const [proofIndex, setProofIndex] = useState(0);
  const initial = useMemo(
    () => buildReferralDraft({ candidate, app: card.app, contactName: contact.name, proofIndex }),
    [candidate, card.app, contact.name, proofIndex],
  );
  const [note, setNote] = useState(initial.connectionNote);
  const [message, setMessage] = useState(initial.message);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { setNote(initial.connectionNote); setMessage(initial.message); }, [initial]);

  const missing = !candidate.name || !candidate.headline;

  return (
    <div className="mt-4 rounded-xl border border-brand/40 bg-surface p-4">
      <div className="flex items-center gap-2">
        <h4 className="font-medium">Ask {contact.name}</h4>
        {contact.linkedin && (
          <a className={linkBtn} href={contact.linkedin} target="_blank" rel="noreferrer">
            <ExternalLink className="size-3.5" /> Open profile
          </a>
        )}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose} aria-label="Close draft"><X className="size-4" /></Button>
      </div>
      {missing && (
        <p className="mt-2 text-xs text-amber-800 dark:text-amber-400">
          Add your name and headline in config/profile.yml (candidate.full_name, narrative.headline) for a complete draft.
        </p>
      )}
      {candidate.proofPoints.length > 1 && (
        <label className="mt-3 block text-xs text-muted">
          Proof point
          <select className={inputCls} value={proofIndex} onChange={(e) => setProofIndex(Number(e.target.value))}>
            {candidate.proofPoints.map((p, i) => <option key={p.name} value={i}>{p.name}: {p.metric}</option>)}
          </select>
        </label>
      )}
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <DraftBox
          label="1. Connection note (if you're not connected yet)"
          value={note}
          onChange={setNote}
          rows={5}
          limit={CONNECTION_NOTE_LIMIT}
        />
        <DraftBox label="2. Referral message (after they accept, or now if already connected)" value={message} onChange={setMessage} rows={12} />
      </div>
      <p className="mt-2 text-xs text-muted">Attach your tailored CV for this role when you send it.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          disabled={busy || alreadyAsked}
          onClick={async () => {
            setBusy(true); setErr("");
            try { await onMarkAsked(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
          }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          {alreadyAsked ? "Already in your asks" : "I sent it: mark as asked"}
        </Button>
        {err && <span className="text-sm text-red-700 dark:text-red-400">{err}</span>}
      </div>
    </div>
  );
}

function DraftBox({
  label, value, onChange, rows, limit,
}: { label: string; value: string; onChange: (v: string) => void; rows: number; limit?: number }) {
  const [copied, setCopied] = useState(false);
  const over = limit !== undefined && value.length > limit;
  return (
    <div>
      <div className="flex items-center justify-between text-xs text-muted">
        <span>{label}</span>
        {limit !== undefined && <span className={cn("tabular-nums", over && "font-semibold text-red-700 dark:text-red-400")}>{value.length}/{limit}</span>}
      </div>
      <textarea
        className="mt-1 block w-full rounded-md border border-border bg-background p-2 font-sans text-sm leading-relaxed"
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button
        size="sm"
        variant="outline"
        className="mt-1"
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
