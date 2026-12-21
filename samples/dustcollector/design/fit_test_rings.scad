// Caliper3D phase 1 fit-test rings
// Export two STL files: set part to "miter", export; then "hose", export.

part = "miter";        // "miter" or "hose"

ring_h       = 10;     // height, mm
wall         = 2;      // wall thickness, mm
miter_bore   = 40.5;   // slides over the DWS779 dust port (typed 40 mm + clearance)
hose_outside = 53.4;   // plugs inside the dust collector hose (typed 53.9 mm inner, minus clearance)
chamfer      = 1;      // lead-in chamfer on the mating end
$fn = 180;

module miter_ring() {
  difference() {
    cylinder(h = ring_h, d = miter_bore + 2*wall);
    translate([0, 0, -0.01]) cylinder(h = ring_h + 0.02, d = miter_bore);
    translate([0, 0, -0.01]) cylinder(h = chamfer + 0.01,
      d1 = miter_bore + 2*chamfer, d2 = miter_bore);
  }
}

module hose_ring() {
  difference() {
    union() {
      cylinder(h = chamfer, d1 = hose_outside - 2*chamfer, d2 = hose_outside);
      translate([0, 0, chamfer]) cylinder(h = ring_h - chamfer, d = hose_outside);
    }
    translate([0, 0, -0.01]) cylinder(h = ring_h + 0.02, d = hose_outside - 2*wall);
  }
}

if (part == "miter") miter_ring();
else hose_ring();
