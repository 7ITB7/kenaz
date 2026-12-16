# Kenaz ᚲ

**A torch held to the past.** Kenaz is the old Norse rune for "torch." A satellite globe overlaid with old maps, photographs, drawings, newspaper clippings, historic events and strange accounts pulled live from free public archives. Zoom into any town and it becomes a museum you can walk through in time.

## What's on the map
- **Old maps**: georeferenced maps from David Rumsey, NYPL, Library of Congress, Harvard, Yale and others (via [Allmaps](https://allmaps.org)), draped over the satellite with a see-through slider.
- **Photos & drawings**: Wikimedia Commons files near the map center; Europeana across Europe.
- **Newspapers**: Library of Congress *Chronicling America* (1770–1963), searched by topic in period wording and pinned on the town that printed each page. "Trace reprints" finds every paper that ran the same story.
- **Strange**: 85 hand-picked case files plus ~4,000 hoaxes, sightings, ghost towns, meteorite falls and lost places from Wikidata.
- **Events** and **Ancient sites**: ~10,000 dated battles, disasters and fairs; ~17,000 megaliths, mounds, petroglyphs, hillforts and ancient cities.
- **Historic places**: Wikipedia articles about old buildings and sites near the center.

## The museum
Tap the columns icon anywhere to open the museum of that place: Gallery, Map room, Library, Newspapers, and Oddities & events, each arranged room by room, decade by decade, following the time dial.

## The Torchbearer (optional AI)
Tap the flame at the top. Paste an [OpenRouter](https://openrouter.ai/keys) key and pick a model (Thrifty, Sharpest or Free). The key stays in this browser and is only sent to OpenRouter. Kenaz works fully without it.
- **Era words**: search "ufo" and the museum also looks for "airship" and "strange light", the words printed at the time. A built-in list works offline; with a key the AI handles any word. You can also make your own newspaper topic this way in the layers sheet.
- **Read it**: on a newspaper page, the AI reads the scanned clipping, fixes the machine-read text, explains old words, scores how strange it is, and can draw the places in the story on the globe.
- **Look closer**: on a photo or map, it dates the picture from visual clues and checks the catalog date.
- **Rumor trail**: after "Trace reprints", see every printing in date order, replay how the story spread across the map, and have the AI compare the printings to show what changed.
- **Guided tour**: in any museum wing, a curator walks you through what loaded, citing each piece by number.
- **Investigate**: in your case file, the AI plans its own newspaper searches, pulls the passages, and writes a dossier where every claim links to a clipping.
- Readings are saved on the device, so opening the same item again is free. There is a monthly spending limit (default $3).

## Older version
The version before the redesign and the Torchbearer is kept on the `v1-classic` branch of this repository.

## Notes
- No build step and no backend. The only key is your own optional OpenRouter key for the Torchbearer. Static files served by GitHub Pages.
- `data/strange.json`, `data/events.json` and `data/ancient.json` are snapshots of Wikidata (CC0) taken November 2026. `data/cases.json` is hand-written.
- Saved items ("case file") stay in the browser's local storage on each device.
- Satellite imagery © Esri, Maxar, Earthstar Geographics. Map library: MapLibre GL JS (BSD-3).
