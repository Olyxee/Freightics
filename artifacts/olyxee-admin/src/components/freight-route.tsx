import { Anchor, MapPin, PlaneLanding, PlaneTakeoff, Ship, Truck } from "lucide-react";

export function FreightRoute({ origin, destination, mode }: { origin?: string; destination?: string; mode?: string }) {
  const freightMode = mode?.trim().toUpperCase();
  const [Departure, Arrival] = freightMode === "AIR" ? [PlaneTakeoff, PlaneLanding]
    : freightMode === "SEA" ? [Ship, Anchor]
    : freightMode === "ROAD" ? [Truck, MapPin] : [MapPin, MapPin];

  return (
    <span className="flex flex-wrap items-start gap-x-4 gap-y-2 text-sm">
      {origin && <span className="inline-flex min-w-0 items-start gap-1.5"><Departure aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-words"><span className="sr-only">Origin </span>{origin}</span></span>}
      {destination && <span className="inline-flex min-w-0 items-start gap-1.5"><Arrival aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-words"><span className="sr-only">Destination </span>{destination}</span></span>}
    </span>
  );
}
