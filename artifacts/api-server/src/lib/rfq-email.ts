import { randomUUID } from "node:crypto";

export function newRfqInbox(businessId: string) {
  const id = randomUUID();
  return { id, businessId, inboundAddress: `${id}@inbound.freightics.olyxee.com` };
}
