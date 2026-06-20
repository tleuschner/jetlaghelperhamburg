# Hamburg-Specific Implementation Guide

This document describes the remaining changes needed to make the app Hamburg-only with zero Overpass API calls. The static data files have already been generated in `public/hamburg/`.

## Generated Data Summary

| File | Contents | Count |
|------|----------|-------|
| `boundary.geojson` | Hamburg city boundary polygon | 1 polygon |
| `admin9.geojson` | Bezirke boundaries | 7 |
| `admin10.geojson` | Stadtteile boundaries | 104 |
| `pois.json` | POIs keyed by type | museum:112, cinema:30, hospital:32, library:149, zoo:5, aquarium:1, golf_course:6 |
| `airports.json` | Commercial airports within 100km | 2 (HAM, XFW) |
| `stations.json` | Rail/ferry stations (Overpass element format) | 552 |
| `lines.json` | Station-to-line-nodes mapping | 850 node mappings |

## Step 1: Replace Overpass Data Layer

Replace the implementations in `src/maps/api/overpass.ts`. Keep the same exported function signatures so all downstream code works without import changes.

### Create `src/maps/api/hamburg-data.ts` (new file)

This module lazily loads and caches the static JSON files:

```typescript
import * as turf from "@turf/turf";
import type { FeatureCollection, MultiPolygon } from "geojson";
import osmtogeojson from "osmtogeojson";

// Lazy-loaded caches
let boundaryData: FeatureCollection | null = null;
let admin9Data: FeatureCollection | null = null;
let admin10Data: FeatureCollection | null = null;
let poisData: Record<string, Array<{ lat: number; lon: number; name: string; nameEn?: string }>> | null = null;
let airportsData: Array<{ lat: number; lon: number; iata: string; name: string }> | null = null;
let stationsData: any | null = null;
let linesData: Record<string, number[]> | null = null;

async function loadJSON(path: string) {
    const response = await fetch(import.meta.env.BASE_URL + path);
    return response.json();
}

export async function getBoundary(): Promise<FeatureCollection> {
    if (!boundaryData) boundaryData = await loadJSON("/hamburg/boundary.geojson");
    return boundaryData!;
}

export async function getAdmin(level: 9 | 10): Promise<FeatureCollection> {
    if (level === 9) {
        if (!admin9Data) admin9Data = await loadJSON("/hamburg/admin9.geojson");
        return admin9Data!;
    }
    if (!admin10Data) admin10Data = await loadJSON("/hamburg/admin10.geojson");
    return admin10Data!;
}

export async function getPOIs(): Promise<Record<string, Array<{ lat: number; lon: number; name: string; nameEn?: string }>>> {
    if (!poisData) poisData = await loadJSON("/hamburg/pois.json");
    return poisData!;
}

export async function getAirports() {
    if (!airportsData) airportsData = await loadJSON("/hamburg/airports.json");
    return airportsData!;
}

export async function getStations() {
    if (!stationsData) stationsData = await loadJSON("/hamburg/stations.json");
    return stationsData!;
}

export async function getLines(): Promise<Record<string, number[]>> {
    if (!linesData) linesData = await loadJSON("/hamburg/lines.json");
    return linesData!;
}
```

### Modify `src/maps/api/overpass.ts`

Replace each exported function with a static-data equivalent. Keep the same function names and signatures.

#### `getOverpassData` - remove or make it throw
No longer needed. Can throw an error if called accidentally.

#### `determineGeoJSON(osmId, osmTypeLetter)` 
Load `boundary.geojson` directly (only Hamburg boundary is ever needed):
```typescript
export const determineGeoJSON = async (osmId: string, osmTypeLetter: "W" | "R" | "N") => {
    return getBoundary();
};
```

#### `findAdminBoundary(latitude, longitude, adminLevel)`
Load admin9 or admin10 GeoJSON, iterate features with `turf.booleanPointInPolygon()`:
```typescript
export const findAdminBoundary = async (latitude: number, longitude: number, adminLevel: 2|3|4|5|6|7|8|9|10) => {
    if (adminLevel !== 9 && adminLevel !== 10) return undefined;
    const data = await getAdmin(adminLevel as 9 | 10);
    const point = turf.point([longitude, latitude]);
    return data.features.find((feature: any) =>
        turf.booleanPointInPolygon(point, feature)
    );
};
```

#### `findTentacleLocations(question, text)`
Load POIs from `pois.json`, filter by distance, return turf points FeatureCollection:
```typescript
export const findTentacleLocations = async (question: EncompassingTentacleQuestionSchema, text?: string) => {
    const pois = await getPOIs();
    const poiList = pois[question.locationType] ?? [];
    const center = turf.point([question.lng, question.lat]);
    const radiusMeters = turf.convertLength(question.radius, question.unit, "meters");
    
    const response = turf.points([]);
    for (const poi of poiList) {
        const dist = turf.distance(center, turf.point([poi.lon, poi.lat]), { units: "meters" });
        if (dist > radiusMeters) continue;
        const name = poi.nameEn ?? poi.name;
        if (response.features.find((f: any) => f.properties.name === name)) continue;
        response.features.push(turf.point([poi.lon, poi.lat], { name }));
    }
    return response;
};
```

#### `findPlacesInZone(filter, loadingText, searchType, outType, alternatives, timeoutDuration)`
Parse the filter string to determine data source, return in `{elements: [...]}` format:
```typescript
export const findPlacesInZone = async (filter: string, loadingText?: string, ...rest: any[]) => {
    // Airport query
    if (filter.includes("aeroway") && filter.includes("iata")) {
        const airports = await getAirports();
        return { elements: airports.map(a => ({ type: "node" as const, tags: { iata: a.iata, name: a.name, "name:en": a.name }, lat: a.lat, lon: a.lon })) };
    }
    
    // Railway station query
    if (filter.includes("railway")) {
        return getStations();
    }
    
    // Admin boundary query
    if (filter.includes("admin_level")) {
        const match = filter.match(/admin_level=(\d+)/);
        const level = match ? parseInt(match[1]) : 9;
        const data = await getAdmin(level === 10 ? 10 : 9);
        // Return raw Overpass-like data for osmtogeojson compatibility
        // Actually, the callers that use admin_level queries (letter-zone in matching.ts) 
        // call osmtogeojson on the result, so we need to return the GeoJSON directly
        // and update the calling code. But simpler: the admin boundary queries go through
        // findAdminBoundary(), not findPlacesInZone(). The letter-zone query is the exception.
        // For letter-zone: return the GeoJSON features as-is wrapped for osmtogeojson compatibility.
        return data; // This needs special handling - see note below
    }
    
    // POI queries - parse the filter to extract POI type
    const poiMatch = filter.match(/\["?(\w+)"?="?(\w+)"?\]/);
    if (poiMatch) {
        const [, tag, value] = poiMatch;
        const pois = await getPOIs();
        // Map tag=value to POI type
        const typeMap: Record<string, string> = {
            "tourism=museum": "museum",
            "tourism=zoo": "zoo", 
            "tourism=aquarium": "aquarium",
            "amenity=cinema": "cinema",
            "amenity=hospital": "hospital",
            "amenity=library": "library",
            "leisure=golf_course": "golf_course",
        };
        const poiType = typeMap[`${tag}=${value}`];
        if (poiType && pois[poiType]) {
            return {
                elements: pois[poiType].map(p => ({
                    type: "node" as const,
                    tags: { name: p.name, "name:en": p.nameEn ?? p.name, [tag]: value },
                    lat: p.lat,
                    lon: p.lon,
                    center: { lat: p.lat, lon: p.lon },
                })),
            };
        }
    }
    
    return { elements: [] };
};
```

#### `trainLineNodeFinder(node)`
Load `lines.json`, look up node ID:
```typescript
export const trainLineNodeFinder = async (node: string): Promise<number[]> => {
    const lines = await getLines();
    const nodeId = node.split("/")[1];
    return lines[nodeId] ?? [];
};
```

#### `nearestToQuestion(question)`
Load all POIs of the requested type, use `turf.nearestPoint()` directly:
```typescript
export const nearestToQuestion = async (question: HomeGameMatchingQuestions | HomeGameMeasuringQuestions) => {
    const pois = await getPOIs();
    const poiList = pois[question.type] ?? [];
    const points = turf.featureCollection(
        poiList.map(p => turf.point([p.lon, p.lat], { name: p.nameEn ?? p.name }))
    );
    const questionPoint = turf.point([question.lng, question.lat]);
    return turf.nearestPoint(questionPoint, points as any);
};
```

#### `determineMapBoundaries()`
Load `boundary.geojson`, return as `FeatureCollection<MultiPolygon>`:
```typescript
export const determineMapBoundaries = async () => {
    const boundary = await getBoundary();
    return turf.combine(boundary) as FeatureCollection<MultiPolygon>;
};
```

#### `fetchCoastline()` - keep as-is (already loads from static file)

#### `findPlacesSpecificInZone()` - remove or return empty (McDonald's/7-Eleven not supported)

### Special case: letter-zone matching query

In `src/maps/questions/matching.ts` lines 186-213, the `letter-zone` case calls `findPlacesInZone()` with an admin_level filter and then calls `osmtogeojson()` on the result. Since our static data is already GeoJSON, this path needs adjustment.

The static `findPlacesInZone` for admin_level queries should return the admin GeoJSON data directly. The `osmtogeojson()` call in matching.ts should be conditionally skipped when data is already GeoJSON. The simplest fix: have `findPlacesInZone` return the data in a format where `osmtogeojson()` is a no-op, or modify the matching.ts code to skip the `osmtogeojson` call for the static path.

**Recommended approach**: Wrap the admin GeoJSON in a fake Overpass response format that `osmtogeojson` can handle, OR modify `matching.ts` line 197 to check if the data already has `features` property and skip `osmtogeojson` if so.

---

## Step 2: Schema Restrictions

Modify `src/maps/schema.ts`:

### Remove `tentacleLocationsFifteen` (lines 118-122)
Delete this entirely. Only tentacle locations supported are museum, hospital, cinema, library.

### Update `tentacleQuestionSchema` (line 195-199)
Remove the `tentacleQuestionSpecificSchemaFifteen` variant. Keep only custom and the "1 Mile" group:
```typescript
export const tentacleQuestionSchema = z.union([
    customTentacleQuestionSchema.describe(NO_GROUP),
    tentacleQuestionSpecificSchemaOne.describe("1 Mile (Typically)"),
]);
```

### Update `apiLocationSchema` (lines 131-138)
Remove `consulate`, `park`, `peak`, `theme_park`:
```typescript
const apiLocationSchema = z.union([
    z.literal("golf_course"),
    tentacleLocationsOne, // museum, hospital, cinema, library
    z.literal("zoo"),
    z.literal("aquarium"),
]);
```

### Update `ordinaryMeasuringQuestionSchema` (lines 324-370)
Keep only: `airport`, `zoo-full`, `aquarium-full`, `golf_course-full`, `museum-full`, `hospital-full`, `cinema-full`, `library-full`.
Remove: `coastline`, `city`, `highspeed-measure-shinkansen`, `theme_park-full`, `peak-full`, `consulate-full`, `park-full`.

### Update `hidingZoneMeasuringQuestionsSchema` (lines 372-378)
Keep only `rail-measure`. Remove `mcdonalds`, `seven11`.

### Update `homeGameMeasuringQuestionsSchema` (lines 380-394)
Remove: `theme_park`, `peak`, `consulate`, `park`.

### Update `ordinaryMatchingQuestionSchema` (lines 206-248)
Same removals as measuring. Also remove `major-city`.

### Update `homeGameMatchingQuestionsSchema` (lines 274-288)
Remove: `theme_park`, `peak`, `consulate`, `park`.

### Update `zoneMatchingQuestionsSchema` (lines 250-272)
Restrict `adminLevel` to:
```typescript
adminLevel: z.union([z.literal(9), z.literal(10)]),
```

### Remove `customMeasuringQuestionSchema` and `customMatchingQuestionSchema`
Remove these and their entries from the parent union schemas.

### Update `measuringQuestionSchema` (lines 401-406)
Remove `customMeasuringQuestionSchema` variant.

### Update `matchingQuestionSchema` (lines 312-318)
Remove `customMatchingQuestionSchema` variant.

---

## Step 3: Update Question Logic

### `src/maps/questions/measuring.ts`

In `determineMeasuringBoundary()` switch statement:
- Remove cases: `highspeed-measure-shinkansen`, `coastline`, `city`, `custom-measure`, `mcdonalds`, `seven11`
- Remove cases for: `theme_park-full`, `peak-full`, `consulate-full`, `park-full` (and corresponding non-full variants)
- Keep: `airport`, `zoo-full`, `aquarium-full`, `golf_course-full`, `museum-full`, `hospital-full`, `cinema-full`, `library-full`, `rail-measure`

In `hiderifyMeasuring()`:
- Update the POI type array (line 301-312) to remove `theme_park`, `peak`, `consulate`, `park`
- Remove the `mcdonalds`/`seven11` branch (lines 363-386)

### `src/maps/questions/matching.ts`

In `findMatchingPlaces()` switch:
- Remove `major-city` case
- Remove cases for: `theme_park-full`, `peak-full`, `consulate-full`, `park-full`
- Keep: `airport`, `zoo-full`, `aquarium-full`, `golf_course-full`, `museum-full`, `hospital-full`, `cinema-full`, `library-full`

In `determineMatchingBoundary()`:
- Remove `theme_park`, `peak`, `consulate`, `park` from the hiding-zone-mode list
- Remove `custom-zone`, `custom-points` cases
- Keep `zone`, `letter-zone` (with admin level restriction handled by schema)

In `hiderifyMatching()`:
- Update the POI type array (line 282-294) to remove `theme_park`, `peak`, `consulate`, `park`

### `src/maps/api/constants.ts`

Update `LOCATION_FIRST_TAG` to remove entries for `consulate`, `park`, `peak`, `theme_park`:
```typescript
export const LOCATION_FIRST_TAG: { [key in APILocations]: ... } = {
    aquarium: "tourism",
    hospital: "amenity",
    museum: "tourism",
    zoo: "tourism",
    cinema: "amenity",
    library: "amenity",
    golf_course: "leisure",
};
```

Remove `OVERPASS_API` and `OVERPASS_API_FALLBACK` constants.

---

## Step 4: UI Changes

### Hardcode Hamburg in `src/lib/context.ts`

Change `mapGeoLocation` default from Japan to Hamburg:
```typescript
export const mapGeoLocation = persistentAtom<OpenStreetMap>(
    "mapGeoLocation",
    {
        geometry: { coordinates: [10.0, 53.55], type: "Point" },
        type: "Feature",
        properties: {
            osm_type: "R",
            osm_id: 28738,
            extent: [53.3949, 8.4213, 53.9644, 10.3242],
            country: "Germany",
            state: "Hamburg",
            osm_key: "place",
            countrycode: "DE",
            osm_value: "state",
            name: "Hamburg",
            type: "state",
        },
    },
    // keep existing serialization
);
```

Also set `additionalMapGeoLocations` default to `[]`.

### Replace PlacePicker

Find where `<PlacePicker />` is used (likely in a layout component or sidebar) and replace it with a static label like:
```tsx
<div className="font-medium text-center py-2">Hamburg, Germany</div>
```

### Admin level selector in `src/components/cards/matching.tsx`

The admin level `<Select>` dropdown currently shows levels 2-10. Restrict to only 9 and 10:
```tsx
<SelectContent>
    <SelectItem value="9">Bezirk (Admin Level 9)</SelectItem>
    <SelectItem value="10">Stadtteil (Admin Level 10)</SelectItem>
</SelectContent>
```

### ZoneSidebar station type selector

In `src/components/ZoneSidebar.tsx`, the MultiSelect for station types uses generic Overpass filter strings. Pre-configure it for Hamburg's transit types or simplify.

---

## Step 5: Cleanup

1. Remove `OVERPASS_API`, `OVERPASS_API_FALLBACK` from `src/maps/api/constants.ts`
2. The cache layer (`src/maps/api/cache.ts`) can stay - it's used by `fetchCoastline()` and the static file fetches can benefit from browser caching
3. Handle localStorage: Users with old `mapGeoLocation` stored as Japan will see stale data. Either:
   - Change the localStorage key from `"mapGeoLocation"` to `"mapGeoLocationHamburg"` (forces fresh start)
   - Or add an init check that resets to Hamburg if the stored value isn't Hamburg

---

## Verification

1. `npm run dev` - start dev server
2. Add one of each measuring question type - verify map updates
3. Add zone matching question with admin level 9 and 10 - verify Bezirk/Stadtteil polygons render
4. Add tentacle questions for museum/cinema/hospital/library - verify POIs appear in selector
5. Enable hiding zone mode - verify stations load, train-line matching works
6. Open DevTools Network tab, filter for `overpass` - confirm zero Overpass API requests
7. `npm run build` - verify build succeeds with no TypeScript errors
