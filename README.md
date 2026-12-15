# Rivendell — an explorable three.js fan tribute

**Live:** https://piyaster11.github.io/rivendell-threejs/

![Balcony view](preview.jpg)

Fan-made tribute, not affiliated with the Tolkien Estate, Middle-earth Enterprises or Warner Bros.

A golden late-afternoon walk through an original, procedurally built elven valley: glacial cliffs, tall waterfalls with mist,
the river below, cream-stone pavilions with patina domes, railing-less arch bridges, autumn trees and drifting leaves.
Everything is procedural or CC0 (see [CREDITS.md](CREDITS.md)); code is MIT.

## Controls
| Key | Action |
|---|---|
| Click | lock mouse / look |
| W A S D | walk (with collision) · Shift = run |
| F | toggle fly (E / Space up, Q / C down) |
| T | auto tour: rim → waterfalls → bridge → terraces & pavilions → balcony |
| H | hide help |
| Touch | starts in the tour; drag to look |

Quality: `?q=low|med|high|ultra` (auto: med on desktop, low on touch). `ultra` = 8K shadows, 8× MSAA, full-res reflections.

Run locally: `python3 -m http.server` in this folder, then open http://localhost:8000/.
