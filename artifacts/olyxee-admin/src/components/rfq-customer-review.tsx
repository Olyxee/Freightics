import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import { CustomerSearch } from "./customer-search";
import { Button } from "./ui/button";
import { useAuth } from "@/contexts/auth-context";
import { CreateCustomerDialog } from "@/pages/customers";
type Customer={id:string;fullName:string;companyName?:string|null;email:string};
export function RfqCustomerReview({id,onLinked}:{id:string;onLinked:(customer:Customer)=>void}){
 const {user}=useAuth(); const permitted=["owner","admin"].includes(user?.role || "");
 const [candidate,setCandidate]=useState<Customer|null>(null);const [pending,setPending]=useState(false);const [error,setError]=useState("");
 const result=useQuery({queryKey:["rfq-customer-matches",id],queryFn:()=>apiFetch<{attachments?:{name:string}[];originalBody?:string|null;incoming:Record<string,unknown>;matches:{customer:Customer;matchedFields:string[];conflicts:string[]}[]}>(`/api/quotes/requests/${id}/customer-matches`)});
 return <section className="space-y-4 rounded-xl bg-muted/30 p-5"><h3 className="font-semibold">Identify customer</h3>{result.isLoading?<p role="status">Checking existing customers…</p>:result.isError?<p role="alert">Customer matching could not be loaded.</p>:<><div className="text-sm"><p className="text-muted-foreground">Incoming details</p>{["name","companyName","email","phone"].map(key=>result.data?.incoming[key]?<p key={key}>{key}: {String(result.data.incoming[key])}</p>:null)}</div>{!!result.data?.matches.length&&<p className="text-sm">A similar customer already exists. Review before creating a new customer.</p>}{result.data?.matches.map(match=><div key={match.customer.id} className="rounded-lg bg-background p-3 text-sm"><p className="font-medium">{match.customer.companyName || match.customer.fullName}</p><p>{match.customer.email}</p><p className="text-xs text-muted-foreground">Similar: {match.matchedFields.join(", ")}</p>{!!match.conflicts.length&&<p>Different information: {match.conflicts.join(", ")}</p>}<Button disabled={!permitted} variant="outline" onClick={()=>setCandidate(match.customer)}>Review match</Button></div>)}</>}
 {permitted?<><CustomerSearch onSelect={setCandidate}/>{result.isSuccess && user?.businessId && <CreateCustomerDialog key={id} businessId={user.businessId} prefill={result.data.incoming} onSuccess={()=>result.refetch()} onCreated={setCandidate}/>}</>:<p className="text-sm">Ask a workspace administrator to confirm the customer link.</p>}
 {candidate&&<div className="space-y-3 rounded-lg bg-background p-4"><p className="text-sm">Link this RFQ to <strong>{candidate.companyName || candidate.fullName}</strong> ({candidate.email})? Existing customer details will not be overwritten.</p><div className="flex gap-2"><Button disabled={pending} onClick={async()=>{setPending(true);setError("");try{await apiFetch(`/api/quotes/requests/${id}/customer`,{method:"POST",body:{customerId:candidate.id,confirmed:true}});onLinked(candidate)}catch(e){setError(e instanceof Error?e.message:"Unable to link customer")}finally{setPending(false)}}}>{pending?"Linking…":"Confirm customer link"}</Button><Button variant="ghost" disabled={pending} onClick={()=>setCandidate(null)}>Cancel</Button></div></div>}{error&&<p role="alert">{error}</p>}
 {result.data?.incoming.forwarded === true && <p className="text-sm">Forwarded enquiry. Review the original message to identify the customer.</p>}
 {result.data?.originalBody && <details><summary>Original message</summary><p className="whitespace-pre-wrap break-words text-sm">{result.data.originalBody}</p></details>}
 {result.data?.attachments?.map((file, index) => <a key={index} className="block text-sm underline" href={`/api/quotes/requests/${encodeURIComponent(id)}/attachments/${index}`}>{file.name}</a>)}
 </section>;
}
