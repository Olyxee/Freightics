import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/auth-context";
import { apiFetch } from "@/lib/api";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

export function ConnectRfqWebsite({ mode, enabled = true }: { mode: "prompt" | "settings"; enabled?: boolean }) {
  const { user } = useAuth();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [method, setMethod] = useState("website");
  const owner = user?.role === "owner";
  const key = ["rfq-inbox", user?.businessId, user?.id];
  const inbox = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<{ address: string | null; verified: boolean; preference: string | null }>("/api/quotes/inbox"),
    enabled: enabled && owner,
    refetchInterval: query => open && code && !query.state.data?.verified ? 3000 : false,
  });
  const setup = useMutation({
    mutationFn: (action: "test" | "dismissed") => apiFetch<{ code: string | null }>("/api/quotes/inbox/setup", { method: "POST", body: { action } }),
    onSuccess: (data, action) => {
      if (action === "test") setCode(data.code);
      else cache.setQueryData(key, { ...inbox.data, preference: "dismissed" });
    },
    onError: error => toast.error(error.message),
  });
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toast.success("Copied"); }
    catch { toast.error("Select the text to copy it."); }
  }
  if (!owner || !enabled) return null;
  const data = inbox.data;
  const showPrompt = data?.address && !data.verified && !["manual", "dismissed"].includes(data.preference ?? "");
  return <>
    {mode === "settings" ? <Button variant="outline" onClick={() => setOpen(true)}><Globe className="size-4" />{data?.verified ? "View connection" : "Connect website"}</Button>
      : showPrompt && <aside className="fixed inset-x-3 bottom-3 z-30 ml-auto max-w-sm rounded-xl border bg-popover p-4 shadow-lg sm:inset-x-auto sm:right-5">
        <p className="font-semibold">Connect your website</p>
        <p className="mt-1 text-sm text-muted-foreground">Receive freight enquiries directly in Freightics instead of entering them from email.</p>
        <div className="mt-3 flex gap-2">
          <Button size="sm" onClick={() => setOpen(true)}>Connect website</Button>
          <Button size="sm" variant="ghost" disabled={setup.isPending} onClick={() => setup.mutate("dismissed")}>Not now</Button>
        </div>
      </aside>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[90dvh] overflow-auto">
        <DialogHeader><DialogTitle>Connect your website</DialogTitle><DialogDescription>Direct freight enquiries to your workspace.</DialogDescription></DialogHeader>
        {inbox.isError ? <Button variant="outline" onClick={() => inbox.refetch()}>Retry loading RFQ inbox</Button> : !data?.address ? <p role="status">{inbox.isPending ? "Loading your RFQ inbox…" : "Your RFQ address is unavailable."}</p> : <>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">1. Copy your RFQ email address</h3>
            <div className="flex flex-wrap items-center gap-2"><span className="min-w-0 flex-1 select-all break-all text-sm">{data.address}</span><Button size="sm" variant="outline" onClick={() => void copy(data.address!)}>Copy address</Button></div>
          </section>
          <section className="space-y-2">
            <label htmlFor="rfq-connection-method" className="block text-sm font-semibold">2. Choose how to connect</label>
            <select id="rfq-connection-method" value={method} onChange={event => setMethod(event.target.value)} className="w-full rounded-md border bg-background p-2 text-sm">
              <option value="website">Website enquiry form</option><option value="mailbox">Company email</option>
            </select>
            <p className="text-sm text-muted-foreground">{method === "website"
              ? "Open your website form settings. Add the RFQ address to the list that receives new enquiries, then save."
              : "In your company mailbox, create a rule that forwards freight enquiries to the RFQ address. Follow any confirmation instructions from your email provider."}</p>
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">3. Test your connection</h3>
            {data.verified ? <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-300">Connected. Your test enquiry reached this workspace.</p>
              : code ? <>
                <p className="text-sm">Submit a test enquiry through your website. Paste this code into the message.</p>
                <p className="select-all break-all font-mono text-xs">{code}</p>
                <Button size="sm" variant="outline" onClick={() => void copy(code)}>Copy test code</Button>
                <p role="status" className="text-sm text-muted-foreground">Waiting for your test enquiry…</p>
              </> : <Button size="sm" disabled={setup.isPending} onClick={() => setup.mutate("test")}>{setup.isPending ? "Starting…" : "Start connection test"}</Button>}
          </section>
        </>}
      </DialogContent>
    </Dialog>
  </>;
}
