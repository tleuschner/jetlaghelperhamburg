import * as turf from "@turf/turf";
import type { FeatureCollection, MultiPolygon } from "geojson";

import { LOCATION_FIRST_TAG } from "./constants";
import {
    getAdmin,
    getAirports,
    getBoundary,
    getLines,
    getPOIs,
    getStations,
} from "./hamburg-data";
import type {
    EncompassingTentacleQuestionSchema,
    HomeGameMatchingQuestions,
    HomeGameMeasuringQuestions,
} from "./types";

export const determineGeoJSON = async (
    _osmId: string,
    _osmTypeLetter: "W" | "R" | "N",
): Promise<any> => {
    const boundary = await getBoundary();
    return {
        ...boundary,
        features: boundary.features.filter(
            (feature: any) => feature.geometry.type !== "Point",
        ),
    };
};

export const findTentacleLocations = async (
    question: EncompassingTentacleQuestionSchema,
    _text: string = "Determining tentacle locations...",
) => {
    const pois = await getPOIs();
    const poiList = pois[question.locationType] ?? [];
    const center = turf.point([question.lng, question.lat]);
    const radiusMeters = turf.convertLength(
        question.radius,
        question.unit,
        "meters",
    );

    const response = turf.points([]);
    for (const poi of poiList) {
        const dist = turf.distance(center, turf.point([poi.lon, poi.lat]), {
            units: "meters",
        });
        if (dist > radiusMeters) continue;
        const name = poi.nameEn ?? poi.name;
        if (response.features.find((f: any) => f.properties.name === name))
            continue;
        response.features.push(turf.point([poi.lon, poi.lat], { name }));
    }
    return response;
};

export const findAdminBoundary = async (
    latitude: number,
    longitude: number,
    adminLevel: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10,
) => {
    if (adminLevel !== 9 && adminLevel !== 10) return undefined;
    const data = await getAdmin(adminLevel as 9 | 10);
    const point = turf.point([longitude, latitude]);
    return data.features.find((feature: any) =>
        turf.booleanPointInPolygon(point, feature),
    );
};

export const trainLineNodeFinder = async (
    node: string,
): Promise<number[]> => {
    const lines = await getLines();
    const nodeId = node.split("/")[1];
    return lines[nodeId] ?? [];
};

export const findPlacesInZone = async (
    filter: string,
    _loadingText?: string,
    _searchType:
        | "node"
        | "way"
        | "relation"
        | "nwr"
        | "nw"
        | "wr"
        | "nr"
        | "area" = "nwr",
    _outType: "center" | "geom" = "center",
    _alternatives: string[] = [],
    _timeoutDuration: number = 0,
) => {
    if (filter.includes("aeroway") && filter.includes("iata")) {
        const airports = await getAirports();
        return {
            elements: airports.map((a) => ({
                type: "node" as const,
                tags: { iata: a.iata, name: a.name, "name:en": a.name },
                lat: a.lat,
                lon: a.lon,
            })),
        };
    }

    if (filter.includes("railway")) {
        return getStations();
    }

    if (filter.includes("admin_level")) {
        const match = filter.match(/admin_level=(\d+)/);
        const level = match ? parseInt(match[1]) : 9;
        const data = await getAdmin(level === 10 ? 10 : 9);
        return data;
    }

    const poiMatch = filter.match(
        /\[?["']?(\w+)["']?=["']?(\w+)["']?\]?/,
    );
    if (poiMatch) {
        const [, tag, value] = poiMatch;
        const pois = await getPOIs();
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
                elements: pois[poiType].map((p) => ({
                    type: "node" as const,
                    tags: {
                        name: p.name,
                        "name:en": p.nameEn ?? p.name,
                        [tag]: value,
                    },
                    lat: p.lat,
                    lon: p.lon,
                    center: { lat: p.lat, lon: p.lon },
                })),
            };
        }
    }

    return { elements: [] };
};

export const findPlacesSpecificInZone = async () => {
    return turf.featureCollection([]);
};

export const nearestToQuestion = async (
    question: HomeGameMatchingQuestions | HomeGameMeasuringQuestions,
) => {
    const pois = await getPOIs();
    const poiList = pois[question.type] ?? [];
    const points = turf.featureCollection(
        poiList.map((p) =>
            turf.point([p.lon, p.lat], { name: p.nameEn ?? p.name }),
        ),
    );
    const questionPoint = turf.point([question.lng, question.lat]);
    return turf.nearestPoint(questionPoint, points as any);
};

export const determineMapBoundaries = async () => {
    const boundary = await getBoundary();
    return turf.combine(boundary as any) as FeatureCollection<MultiPolygon>;
};
