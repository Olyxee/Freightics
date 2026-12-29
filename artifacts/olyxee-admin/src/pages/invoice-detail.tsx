import { ArrowLeft, Ellipsis, Pencil, Printer, Trash2 } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Link, useLocation, useParams } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { InvoiceDocument } from "@/components/invoice-document";
import { toast } from "sonner";

export default function InvoiceDetailPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["invoice", id], queryFn: () => apiFetch<any>(`/api/invoices/${id}`) });
  const [editOpen,setEditOpen]=useState(false);const [editForm,setEditForm]=useState({subtotal:"",additionalCharges:"",dueDate:"",notes:""});
  const action = useMutation({
    mutationFn: (name: string) => apiFetch<{ recordingWarning?: string }>(`/api/invoices/${id}/${name}`, { method: "POST" }),
    onSuccess: (data, name) => {
      queryClient.invalidateQueries({ queryKey: ["invoice", id] });
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({ queryKey: ["finance"] });
      // After confirming payment, jump straight to the Job so the admin can
      // carry on with the shipment (which just unlocked for prepaid Jobs).
      if (name === "pay") {
        toast.success("Payment confirmed - opening the Job");
        const orderId = query.data?.orderId;
        if (orderId) navigate(`/orders/${orderId}`);
      } else {
        if (data.recordingWarning) toast.warning(data.recordingWarning);
        else toast.success("Invoice sent");
      }
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const deleteInvoice = useMutation({ mutationFn: () => apiFetch(`/api/invoices/${id}`, { method: "DELETE" }), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["invoices"] }); await queryClient.invalidateQueries({ queryKey: ["finance"] }); toast.success("Invoice deleted"); navigate("/finance"); }, onError: (error: Error) => toast.error(error.message) });
  const editInvoice=useMutation({mutationFn:()=>apiFetch(`/api/invoices/${id}`,{method:"PUT",body:{...editForm,dueDate:editForm.dueDate||null}}),onSuccess:()=>{toast.success("Invoice updated");setEditOpen(false);query.refetch();},onError:(error:Error)=>toast.error(error.message)});
  if (query.isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-52"/><Skeleton className="h-[700px] w-full"/></div>;
  if (!query.data) return <p>Invoice not found.</p>;
  const invoice = query.data;
  const canManage = user?.role === "owner" || user?.role === "admin";
  const canEdit = canManage && invoice.status !== "paid";
  const canDelete = canManage && invoice.status !== "paid";
  const primaryAction = canManage && (invoice.status === "draft" ? "send" : ["sent", "overdue"].includes(invoice.status) ? "pay" : null);
  const busy = action.isPending || deleteInvoice.isPending || editInvoice.isPending;
  const openEdit=()=>{setEditForm({subtotal:String(invoice.subtotal),additionalCharges:String(invoice.additionalCharges),dueDate:invoice.dueDate?String(invoice.dueDate).slice(0,10):"",notes:invoice.notes??""});setEditOpen(true);};

  return <div className="mx-auto max-w-4xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
      <Button asChild variant="ghost" size="sm">
        <Link href={invoice.orderId ? `/orders/${invoice.orderId}` : "/finance"}>
          <ArrowLeft aria-hidden="true" className="size-4" />{invoice.orderId ? "Job" : "Finance"}
        </Link>
      </Button>
      <div className="flex items-center gap-2">
        {primaryAction && <Button size="sm" disabled={busy} onClick={() => action.mutate(primaryAction)}>
          {action.isPending ? (primaryAction === "send" ? "Sending…" : "Confirming…") : (primaryAction === "send" ? "Send invoice" : "Confirm payment")}
        </Button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="outline" aria-label="Invoice actions" title="Invoice actions" disabled={busy}>
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => window.print()}><Printer className="size-4" /> Print or save as PDF</DropdownMenuItem>
            {canEdit && <DropdownMenuItem onSelect={openEdit}><Pencil className="size-4" /> Edit invoice</DropdownMenuItem>}
            {canDelete && <>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => {
                if (window.confirm(`Permanently delete invoice ${invoice.invoiceNumber}? The job will remain.`)) deleteInvoice.mutate();
              }}><Trash2 className="size-4" /> Delete invoice</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
    <Sheet open={editOpen} onOpenChange={setEditOpen}><SheetContent className="w-full sm:w-[400px] overflow-y-auto"><SheetHeader><SheetTitle>Edit invoice</SheetTitle></SheetHeader><form className="mt-6 space-y-4" onSubmit={e=>{e.preventDefault();editInvoice.mutate();}}><div className="space-y-2"><Label>Subtotal</Label><Input type="number" min="0" step="0.01" value={editForm.subtotal} onChange={e=>setEditForm(f=>({...f,subtotal:e.target.value}))}/></div><div className="space-y-2"><Label>Additional charges</Label><Input type="number" min="0" step="0.01" value={editForm.additionalCharges} onChange={e=>setEditForm(f=>({...f,additionalCharges:e.target.value}))}/></div><div className="space-y-2"><Label>Due date</Label><Input type="date" value={editForm.dueDate} onChange={e=>setEditForm(f=>({...f,dueDate:e.target.value}))}/></div><div className="space-y-2"><Label>Notes</Label><Input value={editForm.notes} onChange={e=>setEditForm(f=>({...f,notes:e.target.value}))}/></div><Button className="w-full" disabled={editInvoice.isPending}>{editInvoice.isPending?'Saving...':'Save invoice changes'}</Button></form></SheetContent></Sheet>

    <InvoiceDocument invoice={invoice} />
  </div>;
}
