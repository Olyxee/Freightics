import { Boxes, CircleCheck, ClipboardCheck, Container, CreditCard, MapPin, Plane, ShieldCheck, Ship, Truck, Warehouse } from "lucide-react";
import { normalizeLogisticsStatus } from "@workspace/order-statuses";
import { getStatusVisual } from "./order-statuses";

export function milestoneIcon(stage: string, mode: string | null) {
  const status = normalizeLogisticsStatus(stage.toUpperCase());
  if (status.includes("DELIVERED")) return CircleCheck;
  if (status.includes("ARRIVED")) return MapPin;
  if (status.includes("CUSTOMS")) return ShieldCheck;
  if (status.includes("WAREHOUSE") || status === "RECEIVED_FROM_SUPPLIER") return Warehouse;
  if (status === "LOADING") return Container;
  if (status === "PREPARING_FOR_SHIPMENT") return Boxes;
  if (status.includes("COLLECT")) return Truck;
  if (status.includes("TRANSIT") || status === "DEPARTED") return mode === "SEA" ? Ship : mode === "AIR" ? Plane : Truck;
  if (status.includes("PAYMENT") || status === "VAT_DUTY_PAID") return CreditCard;
  if (status.includes("CONFIRMED")) return ClipboardCheck;
  return getStatusVisual(stage).icon;
}
