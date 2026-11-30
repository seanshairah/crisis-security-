"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/form";

/** Supervisor correction: adds a note and may fix descriptive fields. Readings and the original record are never edited. */
export function VehicleAnnotate({
  id,
  driverName,
  transportCompany,
  destination,
}: {
  id: string;
  driverName: string;
  transportCompany: string;
  destination: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = e.currentTarget;
    const d = Object.fromEntries(new FormData(f)) as Record<string, string>;
    setBusy(true);
    setMessage("");
    try {
      const r = await fetch(`/api/vehicles/visits/${id}/annotate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(d),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(b.error ?? "Could not save");
      f.reset();
      setMessage("Saved to the audit trail.");
      router.refresh();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Note or reason for the correction">
        <Textarea name="note" required maxLength={1000} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Driver">
          <Input name="driverName" defaultValue={driverName} />
        </Field>
        <Field label="Transport company">
          <Input name="transportCompany" defaultValue={transportCompany} />
        </Field>
        <Field label="Destination">
          <Input name="destination" defaultValue={destination} />
        </Field>
      </div>
      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={busy}>
          Add to audit trail
        </Button>
        {message && (
          <span role="status" className="text-[13px] text-ink-2">
            {message}
          </span>
        )}
      </div>
    </form>
  );
}
