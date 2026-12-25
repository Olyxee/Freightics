import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useCustomers, useCreateCustomer } from "@/hooks/use-supabase-queries";
import { useAuth } from "@/contexts/auth-context";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Building2, Mail, MapPin, MoreHorizontal, Phone, Plus, ReceiptText, Search, Trash2, UserRound, Users } from "lucide-react";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { toast } from "sonner";
import { safeFormatDate } from "@/lib/date-utils";

function CustomerAvatar({ name, size = "sm" }: { name: string; size?: "sm" | "lg" }) {
  const dim = size === "lg" ? "h-16 w-16" : "h-8 w-8";

  return (
    <Avatar className={`${dim} shrink-0`} aria-label={name}><AvatarImage src="/avatar-placeholder.png" alt="" /><AvatarFallback><UserRound className="h-4 w-4" /></AvatarFallback></Avatar>
  );
}

export function CreateCustomerDialog({ onSuccess, businessId, prefill, onCreated }: { onSuccess: () => void; businessId: string; prefill?: Record<string, unknown>; onCreated?: (customer: {id:string;fullName:string;email:string;companyName?:string|null})=>void }) {
  const [open, setOpen] = useState(false);
  const emptyForm = { fullName: "", email: "", phone: "", companyName: "", street: "", suburb: "", city: "", province: "", postalCode: "", country: "South Africa" };
  const [form, setForm] = useState(() => ({...emptyForm,fullName:String(prefill?.fullName || prefill?.name || ""),email:String(prefill?.email || ""),phone:String(prefill?.phone || ""),companyName:String(prefill?.companyName || ""),street:String(prefill?.address || "")}));
  const createMutation = useCreateCustomer();

  const billingAddress = [form.street, form.suburb, form.city, form.province, form.postalCode, form.country]
    .map(value => value.trim())
    .filter(Boolean)
    .join(", ");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate(
      { business_id: businessId, full_name: form.fullName.trim(), email: form.email.trim(), phone: form.phone.trim() || undefined, company_name: form.companyName.trim() || undefined, address: billingAddress || undefined },
      {
        onSuccess: (customer) => {
          toast.success("Customer created successfully");
          setOpen(false);
          setForm(emptyForm);
          onSuccess();
          onCreated?.({id:customer.id,fullName:customer.full_name,email:customer.email,companyName:customer.company_name});
        },
        onError: () => toast.error("Failed to create customer"),
      }
    );
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="gap-2"><Plus className="h-4 w-4" /> New Customer</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[94vh] overflow-y-auto p-0 sm:max-w-[680px]">
        <div className="border-b border-border px-5 py-5 sm:px-6">
        <DialogHeader className="text-left">
          <DialogTitle className="text-xl">Add a customer</DialogTitle>
          <p className="text-sm leading-6 text-muted-foreground">Add the contact once. We’ll reuse it on orders, invoices, and customer updates.</p>
        </DialogHeader>
        </div>
        <form onSubmit={handleSubmit} className="space-y-0">
          <section className="px-5 py-5 sm:px-6">
            <div className="mb-4 flex items-start gap-3"><div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted"><UserRound className="h-4 w-4" /></div><div><h3 className="text-sm font-semibold">Primary contact</h3><p className="mt-0.5 text-xs text-muted-foreground">The person receiving invoices and shipment updates.</p></div></div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="fullName">Full name *</Label><Input id="fullName" autoFocus autoComplete="name" placeholder="Lethabo Scofield" value={form.fullName} onChange={e => setForm(f => ({ ...f, fullName: e.target.value }))} required /></div>
              <div className="space-y-2"><Label htmlFor="email">Email address *</Label><div className="relative"><Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/><Input id="email" className="pl-9" type="email" autoComplete="email" placeholder="name@company.co.za" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} required /></div></div>
              <div className="space-y-2"><Label htmlFor="phone">Phone number</Label><div className="relative"><Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/><Input id="phone" className="pl-9" type="tel" autoComplete="tel" inputMode="tel" placeholder="071 234 5678" value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} /></div></div>
            </div>
          </section>

          <section className="border-t border-border px-5 py-5 sm:px-6">
            <div className="mb-4 flex items-start gap-3"><div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted"><ReceiptText className="h-4 w-4" /></div><div><h3 className="text-sm font-semibold">Company and billing</h3><p className="mt-0.5 text-xs text-muted-foreground">Shown in the Bill To section of generated invoices.</p></div></div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="companyName">Company name <span className="font-normal text-muted-foreground">(optional)</span></Label><div className="relative"><Building2 className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"/><Input id="companyName" className="pl-9" autoComplete="organization" placeholder="Pentagon Trading (Pty) Ltd" value={form.companyName} onChange={e => setForm(f => ({ ...f, companyName: e.target.value }))} /></div></div>
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="street">Street address</Label><div className="relative"><MapPin className="absolute left-3 top-3 h-4 w-4 text-muted-foreground"/><Input id="street" className="pl-9" autoComplete="street-address" placeholder="73 Nugget Street" value={form.street} onChange={e => setForm(f => ({ ...f, street: e.target.value }))} /></div></div>
              <div className="space-y-2"><Label htmlFor="suburb">Suburb</Label><Input id="suburb" placeholder="Hillbrow" value={form.suburb} onChange={e => setForm(f => ({ ...f, suburb: e.target.value }))} /></div>
              <div className="space-y-2"><Label htmlFor="city">City</Label><Input id="city" autoComplete="address-level2" placeholder="Johannesburg" value={form.city} onChange={e => setForm(f => ({ ...f, city: e.target.value }))} /></div>
              <div className="space-y-2"><Label htmlFor="province">Province</Label><select id="province" autoComplete="address-level1" value={form.province} onChange={e => setForm(f => ({ ...f, province: e.target.value }))} className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"><option value="">Select province</option>{["Eastern Cape","Free State","Gauteng","KwaZulu-Natal","Limpopo","Mpumalanga","Northern Cape","North West","Western Cape"].map(province=><option key={province}>{province}</option>)}</select></div>
              <div className="space-y-2"><Label htmlFor="postalCode">Postal code</Label><Input id="postalCode" autoComplete="postal-code" inputMode="numeric" maxLength={10} placeholder="2001" value={form.postalCode} onChange={e => setForm(f => ({ ...f, postalCode: e.target.value }))} /></div>
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="country">Country</Label><Input id="country" autoComplete="country-name" value={form.country} onChange={e => setForm(f => ({ ...f, country: e.target.value }))} /></div>
            </div>
            {billingAddress && <div className="mt-4 rounded-xl bg-muted/40 px-4 py-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Invoice preview</p><p className="mt-1 text-sm leading-5">{billingAddress}</p></div>}
          </section>

          <div className="sticky bottom-0 flex items-center justify-between gap-4 border-t border-border bg-background/95 px-5 py-4 backdrop-blur sm:px-6"><p className="hidden text-xs text-muted-foreground sm:block">Only name and email are required.</p><Button type="submit" size="lg" className="h-11 w-full rounded-xl sm:w-auto sm:min-w-36" disabled={createMutation.isPending}>{createMutation.isPending ? "Adding customer..." : "Add customer"}</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Tri-state filter values:
//   "any"  → don't send the param
//   "yes"  → hasX=true
//   "no"   → hasX=false
function CustomerActions({ id, name }: { id: string; name: string }) {
  const [, navigate] = useLocation();
  const cache = useQueryClient();
  const remove = useMutation({
    mutationFn: () => apiFetch(`/api/customers/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ["customers"] });
      toast.success("Customer deleted");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <div onClick={event => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={`Actions for ${name}`}><MoreHorizontal aria-hidden="true" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => navigate(`/customers/${id}`)}>View customer</DropdownMenuItem>
          <DropdownMenuItem disabled={remove.isPending} onSelect={() => {
            if (window.confirm(`Permanently delete ${name}?`)) remove.mutate();
          }}><Trash2 aria-hidden="true" className="mr-2 h-4 w-4" /> Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export default function CustomersPage() {
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [querySearch, setQuerySearch] = useState("");

  const { data, isLoading, refetch } = useCustomers(user?.businessId, {
    search: querySearch || undefined,
    limit: 20,
    page,
  });

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setQuerySearch(search);
    setPage(1);
  };

  const { data: workspaceCustomers } = useCustomers(user?.businessId, { limit: 1, page: 1 });

  return (
    <div className="space-y-6 pb-8">
      <div
        className="relative flex min-h-44 flex-col justify-end gap-4 overflow-hidden rounded-3xl border border-black/10 bg-cover bg-center p-6 shadow-sm sm:flex-row sm:items-end sm:justify-between"
        style={{ backgroundImage: "url('/customer-port-background.jpg')" }}
      >
        <div className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/55 to-black/15" />
        <div className="relative z-10 max-w-xl">
          <h1 className="flex flex-wrap items-baseline gap-x-3 font-bold tracking-tight text-white">
            {workspaceCustomers && <span className="text-5xl tabular-nums sm:text-6xl">{workspaceCustomers.total.toLocaleString()}</span>}
            <span className="text-2xl sm:text-3xl">{workspaceCustomers?.total === 1 ? "Customer" : "Customers"}</span>
          </h1>
        </div>
        <div className="relative z-10">
          <CreateCustomerDialog onSuccess={() => refetch()} businessId={user?.businessId ?? ""} />
        </div>
      </div>

      <Card className="overflow-hidden rounded-3xl border-border/70 shadow-sm">
        <CardHeader className="space-y-3 border-b border-border/60 bg-muted/20 p-4 sm:p-5">
          {querySearch && data && <p className="text-sm text-muted-foreground">{data.total} {data.total === 1 ? "match" : "matches"}</p>}
          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="h-11 rounded-xl bg-background pl-9" placeholder="Search name, email, or company" value={search} onChange={e => setSearch(e.target.value)} />
            </div>
            <Button type="submit" className="h-11 rounded-xl" variant="secondary">Search</Button>
          </form>

        </CardHeader>

        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 flex-shrink-0" />
                  <Skeleton className="h-5 flex-1" />
                </div>
              ))}
            </div>
          ) : !data?.customers.length ? (
            <div className="px-5 py-16 text-center"><div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary"><Users className="h-8 w-8" /></div><h3 className="mt-5 text-lg font-semibold">{querySearch ? "No matching customers" : "Add your first customer"}</h3><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">{querySearch ? "Try another name, email address, or company." : "Customer information will be reused when you create orders and generate invoices."}</p></div>
          ) : (
            <>
              <div className="hidden md:block"><Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10 pl-5"></TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Contact</TableHead>
                    <TableHead>Company</TableHead>
                    <TableHead>Since</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.customers.map((customer) => (
                    <TableRow
                      key={customer.id}
                      className="cursor-pointer hover:bg-muted/40 group"
                      onClick={() => navigate(`/customers/${customer.id}`)}
                    >
                      <TableCell className="pl-5">
                        <CustomerAvatar name={customer.full_name} />
                      </TableCell>
                      <TableCell><p className="font-semibold">{customer.full_name}</p><p className="mt-1 text-xs text-muted-foreground">{customer.email}</p></TableCell>
                      <TableCell><p className="flex items-center gap-1.5 text-sm text-muted-foreground"><Phone className="h-3.5 w-3.5" />{customer.phone ?? "No phone"}</p></TableCell>
                      <TableCell className="text-muted-foreground">{customer.company_name ? <span className="flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5" />{customer.company_name}</span> : "-"}</TableCell>
                      <TableCell className="text-muted-foreground text-sm">
                        {safeFormatDate(customer.created_at, "MMM d, yyyy")}
                      </TableCell>
                      <TableCell><CustomerActions id={customer.id} name={customer.full_name} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table></div>
              <div className="divide-y divide-border/60 md:hidden">{data.customers.map(customer => (
                <div key={customer.id} className="flex items-center gap-2 p-4">
                  <Link href={`/customers/${customer.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                    <CustomerAvatar name={customer.full_name} />
                    <div className="min-w-0"><p className="truncate font-semibold">{customer.full_name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{customer.company_name || customer.email}</p></div>
                  </Link>
                  <CustomerActions id={customer.id} name={customer.full_name} />
                </div>
              ))}</div>

              {data.total > 20 && (
                <div className="flex items-center justify-between px-6 py-4 border-t">
                  <span className="text-sm text-muted-foreground">Page {page} of {Math.ceil(data.total / 20)}</span>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</Button>
                    <Button variant="outline" size="sm" disabled={page >= Math.ceil(data.total / 20)} onClick={() => setPage(p => p + 1)}>Next</Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
