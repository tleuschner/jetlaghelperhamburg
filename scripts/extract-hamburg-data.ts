import * as turf from "@turf/turf";
import * as fs from "fs";
import osmtogeojson from "osmtogeojson";
import * as path from "path";

const OVERPASS_APIS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
];
const OUTPUT_DIR = path.resolve(import.meta.dirname, "../public/hamburg");

const HAMBURG_RELATION_ID = 28738;
// Hamburg bounding box (south, west, north, east)
const HH_BBOX = "53.3949,8.4213,53.9644,10.3242";
// Name-based area query for Hamburg (more reliable than numeric area IDs)
const HH_AREA = `area[name="Hamburg"]["admin_level"="4"]`;

const POI_TYPES: Record<string, { tag: string; value: string }> = {
    museum: { tag: "tourism", value: "museum" },
    cinema: { tag: "amenity", value: "cinema" },
    hospital: { tag: "amenity", value: "hospital" },
    library: { tag: "amenity", value: "library" },
    zoo: { tag: "tourism", value: "zoo" },
    aquarium: { tag: "tourism", value: "aquarium" },
    golf_course: { tag: "leisure", value: "golf_course" },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function queryOverpass(query: string): Promise<any> {
    for (const api of OVERPASS_APIS) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            if (attempt > 1) {
                const delay = attempt * 15000;
                console.log(`    Retry ${attempt}/3 on ${new URL(api).hostname} after ${delay / 1000}s...`);
                await sleep(delay);
            }
            try {
                const body = new URLSearchParams();
                body.set("data", query);
                const response = await fetch(api, {
                    method: "POST",
                    headers: {
                        "User-Agent":
                            "JetLagHideAndSeek/1.0 (data extraction script)",
                    },
                    body,
                });
                if (response.ok) {
                    const json = await response.json();
                    await sleep(3000);
                    return json;
                }
                const text = await response.text().catch(() => "");
                console.log(
                    `    ${new URL(api).hostname}: ${response.status} ${response.statusText}`,
                );
                if (response.status !== 429 && response.status !== 504) break;
            } catch (err: any) {
                console.log(
                    `    ${new URL(api).hostname}: ${err.message}`,
                );
                break;
            }
        }
    }
    throw new Error("All Overpass API endpoints failed");
}

function writeJSON(filename: string, data: any) {
    const filepath = path.join(OUTPUT_DIR, filename);
    fs.writeFileSync(filepath, JSON.stringify(data));
    const size = fs.statSync(filepath).size;
    console.log(`  Written: ${filename} (${(size / 1024).toFixed(1)} KB)`);
}

async function extractBoundary() {
    console.log("Fetching Hamburg boundary...");
    const data = await queryOverpass(
        `[out:json][timeout:60];relation(${HAMBURG_RELATION_ID});out geom;`,
    );
    const geo = osmtogeojson(data);
    const filtered = {
        ...geo,
        features: geo.features.filter(
            (f: any) => f.geometry.type !== "Point",
        ),
    };
    writeJSON("boundary.geojson", filtered);
}

async function extractAdminBoundaries(level: 9 | 10) {
    console.log(`Fetching admin_level=${level} boundaries...`);
    const data = await queryOverpass(
        `[out:json][timeout:120];${HH_AREA}->.searchArea;relation["admin_level"="${level}"](area.searchArea);out geom;`,
    );
    const geo = osmtogeojson(data);
    const filtered = {
        ...geo,
        features: geo.features.filter(
            (f: any) => f.geometry.type !== "Point",
        ),
    };

    const sizeEstimate = JSON.stringify(filtered).length;
    if (sizeEstimate > 1_000_000) {
        console.log(
            `  Simplifying admin${level} (${(sizeEstimate / 1024).toFixed(0)} KB raw)...`,
        );
        try {
            turf.simplify(filtered, {
                tolerance: 0.0001,
                highQuality: true,
                mutate: true,
            });
        } catch {
            console.log(`  Simplification failed, writing raw data`);
        }
    }

    writeJSON(`admin${level}.geojson`, filtered);
    console.log(`  Found ${filtered.features.length} boundaries`);
}

async function extractPOIs() {
    console.log("Fetching POIs...");
    const result: Record<
        string,
        Array<{ lat: number; lon: number; name: string; nameEn?: string }>
    > = {};

    for (const [type, { tag, value }] of Object.entries(POI_TYPES)) {
        console.log(`  Fetching ${type}...`);
        const data = await queryOverpass(
            `[out:json][timeout:60];${HH_AREA}->.searchArea;nwr["${tag}"="${value}"](area.searchArea);out center;`,
        );

        result[type] = data.elements
            .map((el: any) => {
                const lat = el.center?.lat ?? el.lat;
                const lon = el.center?.lon ?? el.lon;
                const name = el.tags?.["name:en"] ?? el.tags?.name;
                if (!lat || !lon) return null;
                return {
                    lat,
                    lon,
                    name: name ?? `Unnamed ${type}`,
                    ...(el.tags?.["name:en"] &&
                    el.tags?.name !== el.tags?.["name:en"]
                        ? { nameEn: el.tags["name:en"] }
                        : {}),
                };
            })
            .filter(Boolean);

        console.log(`    Found ${result[type].length} ${type}(s)`);
    }

    writeJSON("pois.json", result);
}

async function extractAirports() {
    console.log("Fetching airports (100km buffer around Hamburg)...");
    const data = await queryOverpass(
        `[out:json][timeout:60];nwr["aeroway"="aerodrome"]["iata"](around:100000,53.55,10.0);out center;`,
    );

    const airports = data.elements
        .map((el: any) => {
            const lat = el.center?.lat ?? el.lat;
            const lon = el.center?.lon ?? el.lon;
            if (!lat || !lon) return null;
            return {
                lat,
                lon,
                iata: el.tags?.iata,
                name: el.tags?.["name:en"] ?? el.tags?.name ?? "Unknown",
            };
        })
        .filter(Boolean);

    const unique = airports.filter(
        (a: any, i: number, arr: any[]) =>
            arr.findIndex((b: any) => b.iata === a.iata) === i,
    );

    writeJSON("airports.json", unique);
    console.log(`  Found ${unique.length} airports`);
}

async function extractStations() {
    console.log("Fetching transit stations (S-Bahn, U-Bahn, RB, Ferry)...");
    const data = await queryOverpass(`
[out:json][timeout:120];
${HH_AREA}->.searchArea;
(
  node["railway"="station"](area.searchArea);
  node["railway"="halt"](area.searchArea);
  node["railway"="stop"](area.searchArea);
  node["amenity"="ferry_terminal"](area.searchArea);
);
out body;
    `);

    writeJSON("stations.json", data);
    console.log(`  Found ${data.elements.length} stations`);
}

async function extractLines() {
    console.log("Fetching transit line associations...");
    const routeData = await queryOverpass(`
[out:json][timeout:120];
${HH_AREA}->.searchArea;
rel["route"~"train|subway|light_rail|ferry"](area.searchArea);
out body;
    `);

    console.log(`  Found ${routeData.elements.length} route relations`);

    const routeRelations = routeData.elements.filter(
        (el: any) => el.type === "relation",
    );

    const lineNodeMap: Record<string, number[]> = {};

    for (const relation of routeRelations) {
        const memberNodeIds = (relation.members ?? [])
            .filter((m: any) => m.type === "node")
            .map((m: any) => m.ref);

        for (const nodeId of memberNodeIds) {
            const key = String(nodeId);
            if (!lineNodeMap[key]) {
                lineNodeMap[key] = [];
            }
            for (const otherNodeId of memberNodeIds) {
                if (
                    otherNodeId !== nodeId &&
                    !lineNodeMap[key].includes(otherNodeId)
                ) {
                    lineNodeMap[key].push(otherNodeId);
                }
            }
        }
    }

    writeJSON("lines.json", lineNodeMap);
    console.log(
        `  Mapped ${Object.keys(lineNodeMap).length} nodes to their line peers`,
    );
}

async function main() {
    console.log("Hamburg Data Extraction");
    console.log("======================\n");

    fs.mkdirSync(OUTPUT_DIR, { recursive: true });

    await extractBoundary();
    await extractAdminBoundaries(9);
    await extractAdminBoundaries(10);
    await extractPOIs();
    await extractAirports();
    await extractStations();
    await extractLines();

    console.log("\nDone! All files written to public/hamburg/");
}

main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
