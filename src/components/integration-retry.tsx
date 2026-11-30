"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function IntegrationRetry({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setNote("");
          try {
            const r = await fetch(`/api/integration/events/${id}/retry`, { method: "POST" });
            if (!r.ok) setNote("Nothing to retry");
            router.refresh();
          } finally {
            setBusy(false);
          }
        }}
      >
        Retry
      </Button>
      {note && <span className="text-[12px] text-ink-2">{note}</span>}
    </span>
  );
}
