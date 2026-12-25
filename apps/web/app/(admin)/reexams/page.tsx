"use client";

import { useState } from "react";
import { errorText, useResource } from "@/components/academics";
import { useInstitutionChoice } from "@/components/library";
import {
  Alert,
  Badge,
  Button,
  Field,
  Input,
  PageHeader,
  Select,
} from "@/components/ui";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";

interface Round {
  id: string;
  version: number;
  name: string;
  registrationClosesOn: string;
  open: boolean;
  registrations: number;
  approved: number;
}
interface Attempt {
  id: string;
  version: number;
  studentName: string;
  enrolmentNo: string;
  batchCode: string;
  periodSeq: number;
  subjectCode: string;
  subjectName: string;
  componentName: string;
  kind: "reexam" | "improvement";
  status: "registered" | "entered" | "approved" | "withdrawn";
  attendance: "present" | "absent" | null;
  marks: number | null;
  maxMarks: number;
  earlierAttendance: string;
  earlierMarks: number | null;
  registeredBy: string;
  enteredBy: string | null;
  enteredByMe: boolean;
  approvedBy: string | null;
  inResult: boolean;
}
const STATUS: Record<
  Attempt["status"],
  ["good" | "warn" | "bad" | "neutral", string]
> = {
  registered: ["neutral", "Registered"],
  entered: ["warn", "Marks waiting for approval"],
  approved: ["good", "Approved"],
  withdrawn: ["neutral", "Withdrawn"],
};
const date = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", {
    dateStyle: "medium",
  });

/** Re-exam rounds: registrations for failed papers and improvement attempts, marks and their approval. */
export default function ReexamsPage() {
  const { institutionId, picker } = useInstitutionChoice();
  const { can } = useSession();
  const office = can("exm.result.compute");
  const approver = can("exm.marks.approve");
  const rounds = useResource<{ data: Round[] }>(
    institutionId ? `/reexam-rounds?institutionId=${institutionId}` : null,
  );
  const [roundId, setRoundId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const round = rounds.data?.data.find((r) => r.id === roundId) ?? null;
  const list = useResource<{ data: Attempt[] }>(
    round
      ? `/reexam-attempts?roundId=${round.id}${status ? `&status=${status}` : ""}`
      : null,
  );
  const [draft, setDraft] = useState({ name: "", closes: "" });
  const [entry, setEntry] = useState<{
    id: string;
    attendance: "present" | "absent";
    marks: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rows = list.data?.data ?? [];
  const waitingForResult = rows.filter(
    (a) => a.status === "approved" && a.attendance === "present" && !a.inResult,
  ).length;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const reload = () => {
    rounds.reload();
    list.reload();
  };

  return (
    <div>
      <PageHeader
        title="Re-exams"
        description="Open a round for re-exams and improvement attempts. Students who failed a paper retake it; where their regulation allows, students who passed may try to improve. Students register from the portal until the last day, or you register everyone who failed in one go. Someone other than the person who enters the marks approves them; then revise the period's results under Results."
      />
      <div className="mb-4 flex flex-wrap items-end gap-3">{picker}</div>
      {error ? (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      ) : null}
      {rounds.error ? <Alert>{errorText(rounds.error)}</Alert> : null}
      {institutionId && office ? (
        <form
          aria-label="New round"
          className="mb-4 flex flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await api<Round>("POST", "/reexam-rounds", {
                body: {
                  institutionId,
                  name: draft.name.trim(),
                  registrationClosesOn: draft.closes,
                },
              });
              setDraft({ name: "", closes: "" });
              setRoundId(r.id);
              rounds.reload();
            });
          }}
        >
          <Field label="Round name" required>
            {(id) => (
              <Input
                id={id}
                required
                minLength={2}
                maxLength={120}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Re-exam, June 2027"
                className="w-64"
              />
            )}
          </Field>
          <Field label="Last day to register" required>
            {(id) => (
              <Input
                id={id}
                type="date"
                required
                value={draft.closes}
                onChange={(e) => setDraft({ ...draft, closes: e.target.value })}
              />
            )}
          </Field>
          <Button type="submit" busy={busy}>
            Open round
          </Button>
        </form>
      ) : null}
      {institutionId && rounds.data && !rounds.data.data.length ? (
        <p className="mb-4 text-sm text-muted">No rounds yet.</p>
      ) : null}
      <ul aria-label="Rounds" className="mb-6 flex flex-wrap gap-2">
        {(rounds.data?.data ?? []).map((r) => (
          <li key={r.id}>
            <button
              type="button"
              aria-pressed={r.id === roundId}
              onClick={() => setRoundId(r.id)}
              className={`rounded-lg border px-3 py-2 text-left text-sm ${r.id === roundId ? "border-brand bg-brand/5" : "border-line bg-white"}`}
            >
              <span className="block font-medium">{r.name}</span>
              <span className="block text-muted">
                {r.open
                  ? `Registration open until ${date(r.registrationClosesOn)}`
                  : `Registration closed ${date(r.registrationClosesOn)}`}{" "}
                · {r.registrations} registered · {r.approved} approved
              </span>
            </button>
          </li>
        ))}
      </ul>
      {round ? (
        <section aria-label={round.name}>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            {office ? (
              <Button
                busy={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await api<{ added: number }>(
                      "POST",
                      `/reexam-rounds/${round.id}/register-failed`,
                      { body: {} },
                    );
                    setNotice(
                      r.added
                        ? `Registered ${r.added} failed paper${r.added === 1 ? "" : "s"}.`
                        : "Everyone who failed a paper is already registered.",
                    );
                    reload();
                  })
                }
              >
                Register everyone who failed
              </Button>
            ) : null}
            <label className="text-sm">
              <span className="mb-1 block text-muted">Show</span>
              <Select
                aria-label="Status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="">All</option>
                <option value="registered">Registered</option>
                <option value="entered">Marks waiting for approval</option>
                <option value="approved">Approved</option>
                <option value="withdrawn">Withdrawn</option>
              </Select>
            </label>
          </div>
          {list.error ? <Alert>{errorText(list.error)}</Alert> : null}
          {waitingForResult ? (
            <div className="mb-4">
              <Alert tone="warning">
                {waitingForResult} approved attempt
                {waitingForResult === 1 ? " is" : "s are"} not in a published
                result yet. Revise the period&apos;s results under Results.
              </Alert>
            </div>
          ) : null}
          {list.data && !rows.length ? (
            <p className="text-sm text-muted">No registrations.</p>
          ) : null}
          <ul aria-label="Registrations" className="space-y-3">
            {rows.map((a) => (
              <li
                key={a.id}
                aria-label={`${a.studentName} ${a.subjectCode}`}
                className="rounded-lg border border-line bg-white p-4 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">
                      {a.studentName} · {a.enrolmentNo} · {a.batchCode}
                    </p>
                    <p className="text-muted">
                      {a.kind === "reexam" ? "Re-exam" : "Improvement"} · period{" "}
                      {a.periodSeq} · {a.subjectCode} {a.subjectName} ·{" "}
                      {a.componentName} · registered by {a.registeredBy}
                    </p>
                  </div>
                  <Badge tone={STATUS[a.status][0]}>
                    {STATUS[a.status][1]}
                  </Badge>
                </div>
                <p className="mt-2">
                  Original marks:{" "}
                  {a.earlierAttendance === "absent"
                    ? "absent"
                    : `${a.earlierMarks}/${a.maxMarks}`}
                  {a.status === "entered" || a.status === "approved"
                    ? ` · this attempt: ${a.attendance === "absent" ? "absent" : `${a.marks}/${a.maxMarks}`}${a.enteredBy ? ` (entered by ${a.enteredBy}` : ""}${
                        a.approvedBy
                          ? `, approved by ${a.approvedBy})`
                          : a.enteredBy
                            ? ")"
                            : ""
                      }${a.status === "approved" && a.attendance === "present" ? (a.inResult ? " · in the published result" : " · result not revised yet") : ""}`
                    : ""}
                </p>
                {(a.status === "registered" || a.status === "entered") &&
                entry?.id !== a.id ? (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button
                      variant={a.status === "entered" ? "secondary" : "primary"}
                      onClick={() =>
                        setEntry({
                          id: a.id,
                          attendance: a.attendance ?? "present",
                          marks: a.marks === null ? "" : String(a.marks),
                        })
                      }
                    >
                      {a.status === "entered" ? "Correct marks" : "Enter marks"}
                    </Button>
                    {a.status === "entered" ? (
                      !approver ? null : a.enteredByMe ? (
                        <span className="text-muted">
                          You entered these marks, so someone else must approve
                          them.
                        </span>
                      ) : (
                        <Button
                          busy={busy}
                          onClick={() =>
                            void run(
                              async () => (
                                await api(
                                  "POST",
                                  `/reexam-attempts/${a.id}/approve`,
                                  { ifMatch: a.version },
                                ),
                                reload()
                              ),
                            )
                          }
                        >
                          Approve marks
                        </Button>
                      )
                    ) : !office ? null : (
                      <Button
                        variant="secondary"
                        busy={busy}
                        onClick={() =>
                          void run(
                            async () => (
                              await api(
                                "POST",
                                `/reexam-attempts/${a.id}/withdraw`,
                                { ifMatch: a.version },
                              ),
                              reload()
                            ),
                          )
                        }
                      >
                        Withdraw
                      </Button>
                    )}
                  </div>
                ) : null}
                {entry?.id === a.id ? (
                  <form
                    className="mt-3 flex flex-wrap items-end gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        await api("POST", `/reexam-attempts/${a.id}/marks`, {
                          body:
                            entry.attendance === "present"
                              ? {
                                  attendance: "present",
                                  marks: Number(entry.marks),
                                }
                              : { attendance: "absent" },
                          ifMatch: a.version,
                        });
                        setEntry(null);
                        reload();
                      });
                    }}
                  >
                    <Field label="Sat the exam">
                      {(id) => (
                        <Select
                          id={id}
                          value={entry.attendance}
                          onChange={(e) =>
                            setEntry({
                              ...entry,
                              attendance: e.target.value as
                                | "present"
                                | "absent",
                            })
                          }
                        >
                          <option value="present">Present</option>
                          <option value="absent">Absent</option>
                        </Select>
                      )}
                    </Field>
                    {entry.attendance === "present" ? (
                      <Field label={`Marks (out of ${a.maxMarks})`} required>
                        {(id) => (
                          <Input
                            id={id}
                            type="number"
                            min={0}
                            max={a.maxMarks}
                            step="0.01"
                            required
                            value={entry.marks}
                            onChange={(e) =>
                              setEntry({ ...entry, marks: e.target.value })
                            }
                            className="w-32"
                          />
                        )}
                      </Field>
                    ) : null}
                    <Button type="submit" busy={busy}>
                      Save marks
                    </Button>
                    <Button variant="secondary" onClick={() => setEntry(null)}>
                      Cancel
                    </Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
