import { useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { apiFetch } from "@/lib/api";
import { ConnectRfqWebsite } from "./connect-rfq-website";

/** One workspace-scoped address shared by Settings and Quotations. */
export function RfqInboxDetails({ enabled = true }: { enabled?: boolean }) {
  const { user } = useAuth();
  const inbox = useQuery({
    queryKey: ["rfq-inbox", user?.businessId, user?.id],
    queryFn: () => apiFetch<{ address: string | null }>("/api/quotes/inbox"),
    enabled: enabled && !!user?.businessId,
  });

  const address = inbox.data?.address;

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      toast.success("RFQ address copied");
    } catch {
      toast.error("Select the address and copy it manually.");
    }
  }

  return (
    <section className="space-y-4">
      <ConnectRfqWebsite mode="settings" enabled={enabled} />
      {inbox.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">Loading RFQ inbox…</p>
      ) : inbox.isError || !address ? (
        <div className="space-y-2" role="status">
          <p className="text-sm text-muted-foreground">
            {inbox.isError ? "Could not load your RFQ inbox." : "Your RFQ inbox is not available yet. Contact your workspace administrator if this persists."}
          </p>
          <Button type="button" size="sm" variant="outline" disabled={inbox.isFetching} onClick={() => void inbox.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <p className="text-sm font-medium">Workspace RFQ email address</p>
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-muted/30 p-3">
              <p className="min-w-0 flex-1 select-all break-all text-sm font-medium">{address}</p>
              <Button type="button" size="sm" variant="outline" onClick={copyAddress}>
                <Copy className="mr-1.5 h-4 w-4" /> Copy
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Only freight enquiries sent to this address are routed to this workspace. This is a receiving address, not a mailbox or a replacement for your company's email.</p>
          </div>
          <div className="space-y-2 text-sm">
            <h3 className="font-medium">Connect your existing email</h3>
            <ol className="list-decimal space-y-2 pl-5 text-muted-foreground">
              <li>In your company's email service, create a rule to forward incoming freight enquiries to the address above. Alternatively, configure your website's enquiry form to send to this address.</li>
              <li>Send a test freight enquiry to the address.</li>
              <li>Open Quotations to check that the request for quotation (RFQ) has arrived. Review the details and match or add the customer before preparing a quotation.</li>
            </ol>
            <p className="text-xs text-muted-foreground">An allocated address does not by itself confirm live email delivery. Use the test enquiry to verify your connection.</p>
          </div>
        </>
      )}
    </section>
  );
}
