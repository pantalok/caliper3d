// Phase 1 fit-test ring: plugs inside the dust collector hose.
// Outside 53.4 mm = typed 53.9 mm hose inner diameter - 0.5 mm (0.25 mm per side).

ring_h     = 10;     // ring height, mm (fit-test size from BRIEF)
wall       = 2;      // wall thickness, mm (minimum from BRIEF)
hose_id    = 53.9;   // typed by me: dust collector hose inner diameter, mm
clearance  = 0.25;   // slip-fit clearance per side, mm (tune after test)
chamfer    = 1;      // lead-in chamfer on the mating end, mm
plug_od    = hose_id - 2*clearance;

$fn = 180;

difference() {
  union() {
    // lead-in chamfer at the mating (bottom) end
    cylinder(h = chamfer, d1 = plug_od - 2*chamfer, d2 = plug_od);
    translate([0, 0, chamfer]) cylinder(h = ring_h - chamfer, d = plug_od);
  }
  // open bore through the middle
  translate([0, 0, -0.01]) cylinder(h = ring_h + 0.02, d = plug_od - 2*wall);
}
