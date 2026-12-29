import { z } from "zod";

const labels: Record<string, string> = {
  name: "name", "full name": "name", "contact name": "name", "customer name": "name",
  "first name": "firstName", "last name": "lastName",
  email: "email", "email address": "email", "contact email": "email", "customer email": "email", "work email": "email",
  "billing party": "billingParty", "billing name": "billingParty", "billing company": "billingParty", "bill to": "billingParty",
  company: "companyName", "company name": "companyName", "business name": "companyName",
  phone: "phone", telephone: "phone", "phone number": "phone", "contact number": "phone", mobile: "phone",
  origin: "origin", "pickup location": "origin", destination: "destination", "delivery location": "destination",
  "cargo description": "goods", goods: "goods", cargo: "goods", "goods description": "goods", "cargo type": "cargoType",
  mode: "transportMode", "mode of transport": "transportMode", "shipping mode": "transportMode", "transport mode": "transportMode", "freight mode": "transportMode", "service type": "transportMode",
  "gross weight": "weight", "total gross weight": "weight", "gross weight (kg)": "weight", weight: "weight",
  dimensions: "dimensions", "dimensions (cm)": "dimensions", "package count": "packageCount", "number of packages": "packageCount", pieces: "packageCount",
  "cargo ready date": "cargoReadyDate", "ready date": "cargoReadyDate", incoterm: "incoterm",
  "service required": "serviceRequired", "load type": "loadType",
};
const modes: Record<string, string> = { air: "AIR", "air freight": "AIR", sea: "SEA", "sea freight": "SEA", ocean: "SEA", "ocean freight": "SEA", road: "ROAD", "road freight": "ROAD" };
const validEmail = z.string().email();

export function extractEnquiryDetails(body: string, contact: { email?: string; name?: string; phone?: string; companyName?: string; forwarded?: boolean; replyToEmail?: string; replyToName?: string; transportMode?: string; mode?: string; billingParty?: string }, subject?: string | null) {
  const fields: Record<string, string> = {};
  const lines = body.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*([\w ()/-]{1,45})(?:\s*:\s*(.*))?$/.exec(lines[index]);
    if (!match) continue;
    const key = labels[match[1].trim().toLowerCase()];
    if (!key || fields[key]) continue;
    const value = (match[2]?.trim() || lines[index + 1]?.trim() || "").slice(0, 500);
    if (!value || /^[\w ()/-]+:\s*/.test(value)) continue;
    if (key === "email" && !validEmail.safeParse(value).success) continue;
    fields[key] = value;
  }
  const { firstName, lastName, goods, ...details } = fields;
  const name = details.name || [firstName, lastName].filter(Boolean).join(" ");
  const form = Boolean(Object.keys(fields).length);
  return {
    ...details,
    cargoType: goods || details.cargoType,
    replyToEmail: contact.replyToEmail, replyToName: contact.replyToName,
    name: name || (!contact.forwarded ? contact.replyToName || (!form && !contact.replyToEmail ? contact.name : undefined) : undefined),
    email: details.email || (!contact.forwarded ? contact.replyToEmail || (!form ? contact.email : undefined) : undefined),
    phone: details.phone || (!contact.forwarded ? contact.phone : undefined),
    companyName: details.billingParty || contact.billingParty || details.companyName || (!contact.forwarded ? contact.companyName : undefined) || name || undefined,
    transportMode: [details.transportMode, contact.transportMode, contact.mode, subject?.match(/\((air|sea|road) freight\)\s*$/i)?.[1]].map(value => typeof value === "string" && modes[value.trim().toLowerCase().replace(/\s+/g, " ")]).find(Boolean),
    forwarded: contact.forwarded || undefined,
  };
}


export function enquiryEmailSource(subject: string | null | undefined, body: string): "website" | "email" {
  const declaredWebsite = /^\s*(?:RFQ Source|Source):\s*Website\s*$/im.test(body);
  const freightShiftForm = /^(?:(?:fw|fwd):\s*)*new freightshift quote request\s*$/i.test(subject?.trim() ?? "");
  const quoteForm = /^(?:(?:fw|fwd):\s*)*new quote request\s+[—–-].+\((?:sea|air) freight\)$/i.test(subject?.trim() ?? "");
  return declaredWebsite || freightShiftForm || quoteForm ? "website" : "email";
}
