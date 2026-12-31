import type { Metadata } from "next";
import GroupFaresList from "./GroupFaresList";

export const metadata: Metadata = {
  alternates: { canonical: "/group-fares" },
  title: "Group fares | ZamraBooking",
  description: "Special group fares on selected flights from ZamraBooking. See the price and availability, then book online.",
};

export default function GroupFaresPage() {
  return <GroupFaresList />;
}
