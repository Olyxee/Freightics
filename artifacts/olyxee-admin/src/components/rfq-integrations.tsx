import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/contexts/auth-context";
import { useTheme } from "@/contexts/theme-context";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Globe, Mail, Copy, Check } from "lucide-react";

const example = JSON.stringify({ source: "website", subject: "Freight enquiry", extractedData: { companyName: "Example Trading", name: "Contact name", email: "contact@example.com", phone: "", origin: "Shanghai", destination: "Durban", transportMode: "SEA", cargoType: "General cargo", weight: "1200 kg", dimensions: "", cargoReadyDate: "", incoterm: "" }, missingInformation: ["dimensions", "cargoReadyDate", "incoterm"] }, null, 2);
export function RfqIntegrations({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { logoUrl } = useTheme();
  const { user } = useAuth();
  const inbox = useQuery({
    queryKey: ["rfq-inbox", user?.businessId],
    queryFn: () => apiFetch<{ address: string | null }>("/api/quotes/inbox"),
    enabled: open && !!user?.businessId,
  });
  const [copyStatus, setCopyStatus] = useState("");

  async function copyExample() {
    try {
      await navigator.clipboard.writeText(example);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus("Select the example to copy it manually.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={value => { if (!value) { setCopyStatus(""); onClose(); } }}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>RFQ integrations</DialogTitle>
          <DialogDescription>Website enquiries and quotation email delivery.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <section className="rounded-xl bg-muted/40 p-4">
            <div className="flex items-center gap-3">
              {logoUrl ? <img src={logoUrl} alt="" className="h-8 w-8 object-contain" /> : <Globe className="h-5 w-5" />}
              <h3 className="flex-1 text-sm font-medium">Custom website</h3>
              <span className="text-xs text-muted-foreground">Setup pending</span>
            </div>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-muted-foreground">Website payload example</summary>
              <p className="my-3 text-xs text-muted-foreground">For developer reference. Public website submissions are not available yet.</p>
              <button type="button" onClick={copyExample} className="mb-2 inline-flex items-center gap-2 rounded-md bg-background px-3 py-2 text-xs">
                {copyStatus === "Copied" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} Copy JSON
              </button>
              <span role="status" className="ml-2 text-xs">{copyStatus}</span>
              <pre tabIndex={0} className="max-h-52 overflow-auto rounded-lg bg-background p-3 text-xs"><code>{example}</code></pre>
            </details>
          </section>
          <div className="flex items-center gap-3 px-4 py-2 text-sm">
            <Mail className="h-4 w-4" />
            <span className="flex-1">Quotation inbox</span>
          </div>
          <div className="space-y-2 px-4 text-sm">
            {inbox.data?.address ? <>
              <p className="select-all break-all font-medium">{inbox.data.address}</p>
              <p className="text-muted-foreground">Once inbound email is activated, set a forwarding rule in your existing mailbox for freight enquiries. Forward a test enquiry and check Quotations.</p>
            </> : <p className="text-muted-foreground">{inbox.isPending ? "Loading inbox…" : "Inbox address unavailable."}</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
