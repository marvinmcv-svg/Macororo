# Macororó 16 | 17 · City Park

Guided, full-screen visit to **Macororó 16 | 17** (Grupo Macororó), Av. Beni, Santa Cruz de la Sierra. One WebGL camera travels through the project's own photographs and footage: arrival → pick a floor on the real façade → fly in → walk around the home → podium from above → city → WhatsApp visit form. Day and night in every scene.

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static output in dist/
npx wrangler deploy  # Cloudflare Worker "macororo-16-17" (wrangler.jsonc)
```

## Addresses (shareable)

`#/` · `#/torre/16/24?d=3` · `#/hogar/16-24A/living` · `#/podio/piscina` · `#/ciudad` · `#/visita`
Links from the previous site (`#/explorar?...`) still open the matching scene.

## Before selling with it

- `src/data/units.ts`: **inventory and prices are a deterministic demo dataset** (only 16-24A, 3D · 103 m² · piso 24 · $us 165.000, is the public listing). Replace `buildInventory()` with the real inventory.
- Only the 1-dormitorio plan was supplied; 2–4 dorm plans are referential schematics (`src/ui/Plan.tsx`).
- `src/data/project.ts`: copy, contact, amenities, travel times (from macororo.com).

## Code

- `src/stage/Stage.ts`: camera, depth parallax, zoom transitions, day/night blend
- `src/shots.ts`: which picture belongs to each scene, and the doors between rooms
- `src/data/facade.ts`: floor positions on the drone photo (Torre 16 floors 6–10 are hidden behind the podium; choose them in the panel)

## Walking

Every room and amenity can be walked: thumb stick on phones, `W A S D` / arrows / wheel on a computer, drag to turn, tap to walk to a point, dots and the "Pasar a…" button to go through a door. Each room is rebuilt from **one photograph**, so you can turn and move only as far as that photograph shows; what furniture hides is filled in by software. A 360° walk needs a real capture (video or scan) of the apartment.

- `src/stage/Walk.ts`: draws a room (view outside, empty room, furniture in pieces), collisions
- `tools/build_walk.py`: makes `<room>.walk` and its pictures from a photograph; hand corrections in `tools/panes.py`
- Models used by the tools (not shipped): Depth Anything V2 **Small**, Segment Anything, LaMa, all Apache-2.0. The larger Depth Anything models are non-commercial.

## Media

`media-src/` holds the original photos and footage. `public/media/` is what the site serves. `tools/prepare_media.py` derives the retouched, day, night and depth versions, and the drone transition (`living` and similar day photos are only recompressed). Night light is simulated.
