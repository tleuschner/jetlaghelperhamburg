import * as turf from "@turf/turf";
import type { FeatureCollection } from "geojson";

let boundaryData: FeatureCollection | null = null;
let admin9Data: FeatureCollection | null = null;
let admin10Data: FeatureCollection | null = null;
let poisData: Record<
    string,
    Array<{ lat: number; lon: number; name: string; nameEn?: string }>
> | null = null;
let airportsData: Array<{
    lat: number;
    lon: number;
    iata: string;
    name: string;
}> | null = null;
let stationsData: any | null = null;
let linesData: Record<string, number[]> | null = null;

async function loadJSON(path: string) {
    const base = import.meta.env.BASE_URL.replace(/\/$/, "");
    const response = await fetch(base + "/" + path);
    return response.json();
}

export async function getAdmin(level: 9 | 10): Promise<FeatureCollection> {
    if (level === 9) {
        if (!admin9Data)
            admin9Data = await loadJSON("hamburg/admin9.geojson");
        return admin9Data!;
    }
    if (!admin10Data)
        admin10Data = await loadJSON("hamburg/admin10.geojson");
    return admin10Data!;
}

export async function getBoundary(): Promise<FeatureCollection> {
    if (!boundaryData) {
        const admin9 = await getAdmin(9);
        const united = turf.union(admin9 as any);
        boundaryData = turf.featureCollection(united ? [united] : []);
    }
    return boundaryData!;
}

export async function getPOIs(): Promise<
    Record<
        string,
        Array<{ lat: number; lon: number; name: string; nameEn?: string }>
    >
> {
    if (!poisData) poisData = await loadJSON("hamburg/pois.json");
    return poisData!;
}

export async function getAirports() {
    if (!airportsData)
        airportsData = await loadJSON("hamburg/airports.json");
    return airportsData!;
}

export async function getStations() {
    if (!stationsData)
        stationsData = await loadJSON("hamburg/stations.json");
    return stationsData!;
}

export async function getLines(): Promise<Record<string, number[]>> {
    if (!linesData) linesData = await loadJSON("hamburg/lines.json");
    return linesData!;
}
