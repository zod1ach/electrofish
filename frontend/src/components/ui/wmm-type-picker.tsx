import { Grid3x3, Route } from "lucide-react";
import { TypeMenu, type TypeMenuOption } from "@/components/ui/cable-type-picker";

const WMM_OPTIONS: TypeMenuOption<"grid" | "line">[] = [
  { id: "grid", label: "WMM grid", hint: "Earth field over a lat/lon area", icon: Grid3x3, tip: "Add the Earth's field at every point of a latitude and longitude box. Needed for an area map." },
  { id: "line", label: "WMM line", hint: "Earth field along a route", icon: Route, tip: "Add the Earth's field along a cable route of waypoints. Needed for a route profile." },
];

interface WMMTypePickerProps {
  onSelect: (mode: "grid" | "line") => void;
  tabIndex?: number;
}

/** "+" on the WMM models section: choose a grid or a line transect. */
export function WMMTypePicker({ onSelect, tabIndex }: WMMTypePickerProps) {
  return (
    <TypeMenu
      label="New WMM model"
      options={WMM_OPTIONS}
      onSelect={onSelect}
      tabIndex={tabIndex}
      tip="Add the Earth's magnetic field over an area (a grid) or along a route (a line)"
      dataTour="add-wmm"
    />
  );
}
