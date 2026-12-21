// Phase 1 fit-test ring: slides over the DeWalt DWS779 miter saw dust port.
// Bore 40.5 mm = typed 40 mm port + 0.25 mm clearance per side.

ring_h     = 10;     // ring height, mm (fit-test size from BRIEF)
wall       = 2;      // wall thickness, mm (minimum from BRIEF)
port_od    = 40;     // typed by me: Miter Hose outer diameter, mm
clearance  = 0.25;   // slip-fit clearance per side, mm (tune after test)
chamfer    = 1;      // lead-in chamfer on the mating end, mm
bore_d     = port_od + 2*clearance;

$fn = 180;

difference() {
  cylinder(h = ring_h, d = bore_d + 2*wall);
  // bore
  translate([0, 0, -0.01]) cylinder(h = ring_h + 0.02, d = bore_d);
  // lead-in chamfer at the mating (bottom) end
  translate([0, 0, -0.01]) cylinder(h = chamfer + 0.01,
    d1 = bore_d + 2*chamfer, d2 = bore_d);
}
