import { useState } from "react";
import { RfqInboxDetails } from "@/components/rfq-inbox-settings";
import { useTheme } from "@/contexts/theme-context";
import { SiShopify, SiWhatsapp, SiWordpress } from "react-icons/si";
import { Globe, Mail, Copy, Check } from "lucide-react";

const example = JSON.stringify({ source: "website", subject: "Freight enquiry", extractedData: { companyName: "Example Trading", name: "Contact name", email: "contact@example.com", phone: "", origin: "Shanghai", destination: "Durban", transportMode: "SEA", cargoType: "General cargo", weight: "1200 kg", dimensions: "", cargoReadyDate: "", incoterm: "" }, missingInformation: ["dimensions", "cargoReadyDate", "incoterm"] }, null, 2);
export function RfqIntegrations() {
  const { logoUrl } = useTheme();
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
    <div className="space-y-4">
      <section aria-label="RFQ channels" className="grid items-start gap-3 sm:grid-cols-2">
          <article className="rounded-xl bg-muted/40 p-4">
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
          </article>
          {[
            { name: "WordPress", icon: SiWordpress, color: "text-[#21759b]" },
            { name: "Shopify", icon: SiShopify, color: "text-[#6f9530]" },
            { name: "WhatsApp", icon: SiWhatsapp, color: "text-[#168746]" },
          ].map(({ name, icon: Icon, color }) => (
            <article key={name} className="flex items-center gap-3 rounded-xl bg-muted/40 p-4">
              <Icon aria-hidden="true" className={`size-5 shrink-0 ${color}`} />
              <h3 className="flex-1 text-sm font-medium">{name}</h3>
              <span className="text-xs text-muted-foreground">Unavailable</span>
            </article>
          ))}
      </section>
      <section className="space-y-3 rounded-xl bg-muted/40 p-4">
        <h3 className="flex items-center gap-2 text-sm font-medium"><Mail aria-hidden="true" className="size-4" />RFQ inbox</h3>
        <RfqInboxDetails />
      </section>
    </div>
  );
}
