import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiFetch } from "@/lib/api";

export function DeleteClientDialog({ id, name, open, onClose, onDeleted }: {
  id: string;
  name: string;
  open: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const cache = useQueryClient();
  const remove = useMutation({
    mutationFn: () => apiFetch(`/api/customers/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      onClose();
      onDeleted?.();
      toast.success("Client and linked jobs deleted");
      await cache.invalidateQueries({ predicate: query =>
        /^(customer|order|invoice|quote|finance|dashboard|shipment-documents|workspace-notifications)/.test(String(query.queryKey[0])),
      });
    },
  });
  return (
    <Dialog open={open} onOpenChange={value => { if (!value && !remove.isPending) { remove.reset(); onClose(); } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>This permanently deletes the client, their jobs, invoices, quotations, and shipment history.</DialogDescription>
        </DialogHeader>
        {remove.error && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={remove.isPending} onClick={() => { remove.reset(); onClose(); }}>Cancel</Button>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>{remove.isPending ? "Deleting…" : "Delete client and jobs"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
