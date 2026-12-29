const express = require('express');
const cors = require('cors');
const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
const { MongoClient, ObjectId } = require('mongodb')

const cloudinary = require('cloudinary').v2;
require('dotenv').config();
const dns = require("node:dns");
const { suggestLocationIcon } = require("./services/iconSelectionService");

dns.setServers(['8.8.8.8', '1.1.1.1']);

app.use(express.json());
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

app.get('/', (req, res) => {
    res.send('Hello World!');
});


app.post("/location/icon-suggestion", async (req, res) => {
    const { title, description } = req.body || {};
    if (typeof title !== "string" || !title.trim()) {
        return res.status(400).send({ message: "A location title is required" });
    }

    try {
        const result = await suggestLocationIcon(title, description);
        return res.send(result);
    } catch (error) {
        console.error("Location icon suggestion error:", error.message);
        return res.status(500).send({ message: "Failed to suggest a location icon" });
    }
});

const resolveIconFields = async (title, description) => {
    if (typeof title !== "string" || !title.trim()) {
        return { iconLibrary: "lucide", iconPack: "lucide", iconName: "MapPin" };
    }
    try {
        const suggested = await suggestLocationIcon(title, description);
        return {
            iconLibrary: suggested?.library || "lucide",
            iconPack: suggested?.pack || "lucide",
            iconName: suggested?.name || "MapPin",
        };
    } catch (error) {
        console.error("Resolve location icon error:", error.message);
        return { iconLibrary: "lucide", iconPack: "lucide", iconName: "MapPin" };
    }
};

const isGoogleMapsHost = (hostname) =>
    hostname === "maps.app.goo.gl" ||
    hostname === "goo.gl" ||
    hostname === "google.com" ||
    hostname.endsWith(".google.com");

const parseValidLatLng = (value) => {
    const match = String(value).match(
        /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/
    );

    if (!match) return null;

    const lat = Number(match[1]);
    const lng = Number(match[2]);

    if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        Math.abs(lat) > 90 ||
        Math.abs(lng) > 180
    ) {
        return null;
    }

    return { lat, lng, coordinates: `${lat},${lng}` };
};

const extractGoogleMapsDetails = (finalUrl) => {
    let decodedUrl = finalUrl.href;
    try {
        decodedUrl = decodeURIComponent(finalUrl.href);
    } catch {
        decodedUrl = finalUrl.href;
    }
    let coords = null;
    let addressDestination = null;

    // 1. Actual pinned coordinates
    const pinMatch = decodedUrl.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
    if (pinMatch) {
        coords = parseValidLatLng(`${pinMatch[1]},${pinMatch[2]}`);
    }

    // 2. Query parameters
    const destinationParams = ["destination", "daddr", "query", "q", "ll", "center"];
    if (!coords) {
        for (const param of destinationParams) {
            const value = finalUrl.searchParams.get(param);
            if (!value) continue;

            const parsed = parseValidLatLng(value);
            if (parsed) {
                coords = parsed;
                break;
            }

            if (!addressDestination && value.trim() && ["destination", "daddr", "query", "q"].includes(param)) {
                addressDestination = value.trim();
            }
        }
    }

    // 3. Search URL coordinates
    if (!coords) {
        const decodedPath = decodeURIComponent(finalUrl.pathname).replace(/\+/g, " ");
        const searchMatch = decodedPath.match(
            /\/search\/\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/
        );
        if (searchMatch) {
            coords = parseValidLatLng(`${searchMatch[1]},${searchMatch[2]}`);
        }
    }

    // 4. Place URL coordinates or place name
    if (!coords) {
        const placeMatch = finalUrl.pathname.match(/\/place\/([^/]+)/);
        if (placeMatch) {
            const placeName = decodeURIComponent(placeMatch[1]).replace(/\+/g, " ").trim();
            coords = parseValidLatLng(placeName);
            if (!coords && placeName) {
                addressDestination = placeName;
            }
        }
    }

    // 5. Map center coordinates (fallback)
    const centerMatch = decodedUrl.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    const centerCoords = centerMatch ? parseValidLatLng(`${centerMatch[1]},${centerMatch[2]}`) : null;

    return {
        coords: coords || centerCoords,
        hasExactCoords: Boolean(coords),
        addressDestination,
    };
};

const fetchResolvedGoogleMapsUrl = async (url) => {
    if (!url || typeof url !== "string") return null;

    const inputUrl = new URL(url.trim());
    if (
        !["https:", "http:"].includes(inputUrl.protocol) ||
        !isGoogleMapsHost(inputUrl.hostname)
    ) {
        return null;
    }

    const response = await fetch(inputUrl.href, {
        redirect: "follow",
        signal: AbortSignal.timeout(10000),
        headers: {
            "User-Agent": "Mozilla/5.0"
        }
    });

    if (!response.ok) return null;

    const finalUrl = new URL(response.url);
    if (!isGoogleMapsHost(finalUrl.hostname)) return null;

    return finalUrl;
};

const buildGoogleMapsNavigationUrl = (destination) => {
    const destinationUrl = new URL("https://www.google.com/maps/dir/");
    destinationUrl.search = new URLSearchParams({
        api: "1",
        destination,
        travelmode: "driving",
        dir_action: "navigate"
    }).toString();
    return destinationUrl.href;
};

const extractGoogleCid = (finalUrl) => {
    const directCid = finalUrl.searchParams.get("cid");
    if (directCid && /^\d+$/.test(directCid.trim())) {
        return directCid.trim();
    }

    let decodedHref = finalUrl.href;
    try {
        decodedHref = decodeURIComponent(finalUrl.href);
    } catch {
        decodedHref = finalUrl.href;
    }

    const ftid =
        finalUrl.searchParams.get("ftid") ||
        decodedHref.match(/(?:!1s|[?&]ftid=)(0x[0-9a-f]+:0x[0-9a-f]+)/i)?.[1];

    if (!ftid) return null;

    const hexCid = ftid.split(":")[1];
    if (!hexCid) return null;

    try {
        return BigInt(hexCid).toString();
    } catch {
        return null;
    }
};

const parseGoogleEmbedCoordinates = (html) => {
    if (typeof html !== "string" || !html) return null;

    let lat = null;
    let lng = null;

    const entityMatch = html.match(/\[(-?\d+\.\d+),(-?\d+\.\d+)\],"\d+"/);
    if (entityMatch) {
        lat = Number(entityMatch[1]);
        lng = Number(entityMatch[2]);
    } else {
        const cameraMatch = html.match(/\[\[\[-?\d+(?:\.\d+)?,(-?\d+\.\d+),(-?\d+\.\d+)\],\[0,0,0\]/);
        if (cameraMatch) {
            lat = Number(cameraMatch[2]);
            lng = Number(cameraMatch[1]);
        }
    }

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return null;
    }

    const roundedLat = Number(lat.toFixed(7));
    const roundedLng = Number(lng.toFixed(7));
    return parseValidLatLng(`${roundedLat},${roundedLng}`);
};

const fetchGoogleEmbedCoordinates = async ({ cid, query }) => {
    const fetchEmbed = async (params) => {
        try {
            const embedUrl = new URL("https://maps.google.com/maps");
            embedUrl.search = new URLSearchParams({
                ...params,
                hl: "en",
                output: "embed",
            }).toString();

            const response = await fetch(embedUrl.href, {
                signal: AbortSignal.timeout(8000),
                headers: {
                    "User-Agent": "Mozilla/5.0",
                },
            });

            if (!response.ok) return null;
            const html = await response.text();
            return parseGoogleEmbedCoordinates(html);
        } catch {
            return null;
        }
    };

    if (cid) {
        const cidCoords = await fetchEmbed({ cid });
        if (cidCoords) {
            return { coords: cidCoords, isExactPin: true };
        }
    }

    if (query && typeof query === "string" && query.trim()) {
        const queryCoords = await fetchEmbed({ q: query.trim() });
        if (queryCoords) {
            return { coords: queryCoords, isExactPin: false };
        }
    }

    return null;
};

const resolveGoogleMapsCoordinates = async (url) => {
    try {
        const finalUrl = await fetchResolvedGoogleMapsUrl(url);
        if (!finalUrl) return null;

        let { coords, addressDestination } = extractGoogleMapsDetails(finalUrl);
        if (!coords) {
            const embedResolved = await fetchGoogleEmbedCoordinates({
                cid: extractGoogleCid(finalUrl),
                query: addressDestination,
            });
            coords = embedResolved?.coords || null;
        }

        if (!coords) return null;

        return {
            lat: coords.lat,
            lng: coords.lng,
            coordinates: coords.coordinates,
            destinationUrl: buildGoogleMapsNavigationUrl(coords.coordinates),
        };
    } catch (error) {
        console.error("Resolve Google Maps coordinates error:", error);
        return null;
    }
};

const extractCoordinatesFromUrlString = (url) => {
    if (!url || typeof url !== "string") return null;
    try {
        const parsedUrl = new URL(url.trim());
        if (!["https:", "http:"].includes(parsedUrl.protocol)) {
            return null;
        }
        const { coords } = extractGoogleMapsDetails(parsedUrl);
        return coords || null;
    } catch {
        return null;
    }
};

const resolveLocationMapData = async (url) => {
    const fallbackCoords = extractCoordinatesFromUrlString(url);
    const fallbackResult = {
        destinationUrl: url || "",
        coordinates: fallbackCoords ? fallbackCoords.coordinates : null,
        lat: fallbackCoords ? fallbackCoords.lat : null,
        lng: fallbackCoords ? fallbackCoords.lng : null,
    };

    if (!url || typeof url !== "string" || !url.trim()) {
        return fallbackResult;
    }

    try {
        const finalUrl = await fetchResolvedGoogleMapsUrl(url);
        if (!finalUrl) return fallbackResult;

        const { coords, hasExactCoords, addressDestination } = extractGoogleMapsDetails(finalUrl);
        let resolvedCoords = coords || null;
        let hasExactPin = hasExactCoords;

        if (!resolvedCoords) {
            const embedResolved = await fetchGoogleEmbedCoordinates({
                cid: extractGoogleCid(finalUrl),
                query: addressDestination,
            });
            if (embedResolved?.coords) {
                resolvedCoords = embedResolved.coords;
                hasExactPin = embedResolved.isExactPin;
            }
        }

        if (!resolvedCoords) {
            resolvedCoords = fallbackCoords;
        }

        const destination = hasExactPin && resolvedCoords
            ? resolvedCoords.coordinates
            : addressDestination || resolvedCoords?.coordinates || null;

        return {
            destinationUrl: destination ? buildGoogleMapsNavigationUrl(destination) : url,
            coordinates: resolvedCoords ? resolvedCoords.coordinates : null,
            lat: resolvedCoords ? resolvedCoords.lat : null,
            lng: resolvedCoords ? resolvedCoords.lng : null,
        };
    } catch (error) {
        console.error("Destination URL error:", error);
        return fallbackResult;
    }
};



const deleteImage = async (publicId) => {
    const result = await cloudinary.uploader.destroy(publicId, {
        resource_type: "image",
        invalidate: true
    });

    return result;
};

const deleteMultipleImages = async (publicIds) => {
    const validIds = [...new Set((Array.isArray(publicIds) ? publicIds : []).filter(Boolean))];
    if (validIds.length === 0) return null;
    for (let i = 0; i < validIds.length; i += 100) {
        const batch = validIds.slice(i, i + 100);
        await cloudinary.api.delete_resources(
            batch,
            {
                resource_type: "image",
                type: "upload",
                invalidate: true
            }
        );
    }
}


const client = new MongoClient(process.env.DATABASE_URL);

async function connectToMongoDB() {
    try {
        const db = client.db("Routify")
        const userCollection = db.collection("users")
        const locationCollection = db.collection("locations")
        const clickHistoryCollection = db.collection("clickHistory")
        const historyCollection = db.collection("history")








        // * location --------------------------------------------------------------------------

        app.get("/locations", async (req, res) => {
            const { email, locationName, owner, skip, limit, favoriteFirst } = req.query
            if (!email) {
                res.status(400).send({
                    message: "Email required"
                })
                return
            }
            let query = { email }
            if (locationName) {
                query.$or = [
                    { locationName: { $regex: locationName, $options: "i" } },
                    { description: { $regex: locationName, $options: "i" } }
                ];
            }
            if (owner) {
                query.owner = owner
            }

            const sort = {}
            if (favoriteFirst === "true") {
                sort.isFavorite = -1
            }
            sort._id = -1

            const totalCount = await locationCollection.countDocuments(query)
            const result = await locationCollection.find(query).sort(sort).skip(Number(skip) || 0).limit(Number(limit) || 0).toArray()
            res.send({ result, totalCount })
        })

        app.patch("/location/:id", async (req, res) => {
            try {
                const { id } = req.params;
                const data = { ...(req.body || {}), updatedAt: new Date() };
                const query = { _id: new ObjectId(id) };

                const existing = await locationCollection.findOne(query, {
                    projection: { _id: 0, locationName: 1, description: 1, iconName: 1, mapUrl: 1 }
                });

                if (existing) {
                    if (
                        typeof data.mapUrl === "string" &&
                        data.mapUrl.trim() &&
                        data.mapUrl.trim() !== (existing.mapUrl || "").trim()
                    ) {
                        const trimmedMapUrl = data.mapUrl.trim();
                        const mapData = await resolveLocationMapData(trimmedMapUrl);
                        data.mapUrl = trimmedMapUrl;
                        data.destinationUrl = mapData.destinationUrl || trimmedMapUrl;
                        data.coordinates = mapData.coordinates;
                        data.lat = mapData.lat;
                        data.lng = mapData.lng;
                    }

                    if (!data.iconName) {
                        const nextTitle = data.locationName ?? existing.locationName;
                        const nextDescription = data.description ?? existing.description;
                        const titleChanged =
                            typeof data.locationName === "string" &&
                            data.locationName !== existing.locationName;
                        const descChanged =
                            typeof data.description === "string" &&
                            data.description !== existing.description;
                        if (!existing.iconName || titleChanged || descChanged) {
                            Object.assign(data, await resolveIconFields(nextTitle, nextDescription));
                        }
                    }
                }

                const update = { $set: data };
                const result = await locationCollection.updateOne(query, update);
                res.send(result);
            } catch (error) {
                res.status(500).send({ message: error.message || "Failed to update location" });
            }
        })

        app.post("/location", async (req, res) => {
            try {
                const data = { ...(req.body || {}) };
                const mapUrl = typeof data.mapUrl === "string" ? data.mapUrl.trim() : data.mapUrl;
                data.mapUrl = mapUrl;
                data.createdAt = new Date();
                data.updatedAt = new Date();
                const mapData = await resolveLocationMapData(mapUrl);
                data.destinationUrl = mapData.destinationUrl || mapUrl;
                data.coordinates = mapData.coordinates;
                data.lat = mapData.lat;
                data.lng = mapData.lng;
                if (!data.iconName) {
                    Object.assign(data, await resolveIconFields(data.locationName, data.description));
                }
                const result = await locationCollection.insertOne(data);
                res.send(result);
            } catch (error) {
                res.status(500).send({ message: error.message || "Failed to save location" });
            }
        })

        app.delete("/location/:id", async (req, res) => {
            try {
                const { id } = req.params
                if (!ObjectId.isValid(id)) {
                    return res.status(400).send({ message: "Valid location id is required" })
                }

                const objectId = new ObjectId(id)
                const query = { _id: objectId }
                const projection = { projection: { _id: 0, images: 1 } }

                const location = await locationCollection.findOne(query, projection)
                if (!location) {
                    return res.status(404).send({ message: "Location not found" })
                }

                const publicIds = (Array.isArray(location.images) ? location.images : [])
                    .map((image) => image?.public_id)
                    .filter(Boolean)

                if (publicIds.length > 0) {
                    deleteMultipleImages(publicIds).catch((err) =>
                        console.error("Cloudinary image delete error:", err)
                    )
                }

                const [result] = await Promise.all([
                    locationCollection.deleteOne(query),
                    historyCollection.deleteMany({ locationId: { $in: [objectId, id] } }),
                ])

                res.send(result)
            } catch (error) {
                console.error("Location delete error:", error)
                res.status(500).send({ message: "Failed to delete location" })
            }
        })

        app.delete("/locations", async (req, res) => {
            try {
                const rawIds = req.body?.ids
                const rawEmail = req.body?.email ?? req.query?.email

                if (typeof rawEmail !== "string" || !rawEmail.trim()) {
                    return res.status(400).send({ message: "Email is required" })
                }

                const normalizedEmail = rawEmail.trim()
                const uniqueValidIds = Array.isArray(rawIds)
                    ? [...new Set(rawIds.filter((id) => typeof id === "string" && ObjectId.isValid(id)))]
                    : []

                if (uniqueValidIds.length === 0) {
                    return res.status(400).send({ message: "At least one valid location id is required" })
                }

                const objectIds = uniqueValidIds.map((id) => new ObjectId(id))
                const matchingLocations = await locationCollection
                    .find(
                        { _id: { $in: objectIds }, email: normalizedEmail },
                        { projection: { _id: 1, images: 1 } }
                    )
                    .toArray()

                if (matchingLocations.length === 0) {
                    return res.status(404).send({ message: "No matching locations found" })
                }

                const matchedObjectIds = matchingLocations.map((loc) => loc._id)
                const matchedStringIds = matchedObjectIds.map((oid) => oid.toString())
                const publicIds = matchingLocations.flatMap((loc) =>
                    (Array.isArray(loc.images) ? loc.images : [])
                        .map((image) => image?.public_id)
                        .filter(Boolean)
                )

                if (publicIds.length > 0) {
                    deleteMultipleImages(publicIds).catch((err) =>
                        console.error("Bulk Cloudinary image delete error:", err)
                    )
                }

                const [deleteResult, historyResult] = await Promise.all([
                    locationCollection.deleteMany({
                        _id: { $in: matchedObjectIds },
                        email: normalizedEmail,
                    }),
                    historyCollection.deleteMany({
                        email: normalizedEmail,
                        locationId: { $in: [...matchedObjectIds, ...matchedStringIds] },
                    }),
                ])

                res.send({
                    deletedCount: deleteResult.deletedCount,
                    deletedHistoryCount: historyResult.deletedCount,
                })
            } catch (error) {
                console.error("Bulk location delete error:", error)
                res.status(500).send({ message: "Failed to delete locations" })
            }
        })

        // * get all owner names 

        app.get("/owners", async (req, res) => {
            const { email } = req.query
            const projection = { projection: { _id: 0, owner: 1 } }
            const result = await locationCollection.find({ email }, projection).toArray()
            const owners = [...new Set(result.map((object) => object.owner).filter((value) => value))]
            res.send(owners)
        })

        // * favorite
        app.patch("/favorite/:id", async (req, res) => {
            const { id } = req.params
            const query = { _id: new ObjectId(id) }
            const { isFavorite } = req.body
            const update = {
                $set: { isFavorite: Boolean(isFavorite) }
            }
            const result = await locationCollection.updateOne(query, update)
            res.send(result)
        })

        // * users ----------------------------------------------
        const defaultUserSettings = {
            theme: "dark",
            favoriteFirst: false,
            paginationLimit: 20,
            trackHistory: false,
        }

        app.get("/user", async (req, res) => {
            const { email } = req.query
            const result = await userCollection.findOne({ email })
            res.send(result)
        })

        app.post("/user", async (req, res) => {
            try {
                const data = req.body
                data.createdAt = new Date()
                data.updatedAt = new Date()
                data.settings = {
                    ...defaultUserSettings,
                    ...(data.settings || {}),
                }
                const result = await userCollection.insertOne(data)
                res.send(result)
            } catch (error) {
                if (error.code === 11000) {
                    return res.status(200).send({ message: "Login successful" });
                }
                res.status(500).send({ message: "Failed to create user" });
            }
        })

        // * profile Info

        app.get("/profile/info", async (req, res) => {
            try {
                const { email } = req.query
                if (!email) {
                    res.status(400).send({
                        message: "Email required"
                    })
                    return
                }

                const [totalPlaces, owners, totalFavorites] = await Promise.all([
                    locationCollection.countDocuments({ email }),
                    locationCollection.distinct("owner", { email }),
                    locationCollection.countDocuments({ email, isFavorite: true })
                ])

                const totalOwners = owners.filter((owner) => owner).length

                res.send({
                    totalPlaces,
                    totalOwners,
                    totalFavorites
                })
            } catch (error) {
                console.error("Profile info error:", error)
                res.status(500).send({ message: "Failed to fetch profile info" })
            }
        })
        // * profile update 
        // Update user profile (displayName, photoURL & optional homeAddress)
        app.patch("/user", async (req, res) => {
            try {
                const { email, displayName, photoURL, homeAddress } = req.body;

                if (!email || !displayName?.trim()) {
                    return res.status(400).send({ message: "Email and displayName are required" });
                }

                const normalizedEmail = email.trim();
                const query = { email: normalizedEmail };
                const updateFields = {
                    displayName: displayName.trim(),
                    photoURL: photoURL || "",
                    updatedAt: new Date(),
                };

                if (homeAddress !== undefined) {
                    if (typeof homeAddress !== "string") {
                        return res.status(400).send({ message: "Invalid homeAddress format" });
                    }

                    const trimmedHomeAddress = homeAddress.trim();
                    if (!trimmedHomeAddress) {
                        updateFields.homeAddress = "";
                        updateFields.homeLocation = null;
                    } else {
                        const existingUser = await userCollection.findOne(
                            query,
                            { projection: { homeAddress: 1, homeLocation: 1 } }
                        );
                        const hasExistingCoords =
                            existingUser?.homeAddress === trimmedHomeAddress &&
                            Number.isFinite(existingUser?.homeLocation?.lat) &&
                            Number.isFinite(existingUser?.homeLocation?.lng);

                        if (hasExistingCoords) {
                            updateFields.homeAddress = trimmedHomeAddress;
                            updateFields.homeLocation = existingUser.homeLocation;
                        } else {
                            const resolved = await resolveGoogleMapsCoordinates(trimmedHomeAddress);
                            if (!resolved) {
                                return res.status(400).send({
                                    message: "Could not extract coordinates from the Home Address link. Please enter a valid Google Maps link.",
                                });
                            }
                            updateFields.homeAddress = trimmedHomeAddress;
                            updateFields.homeLocation = {
                                lat: resolved.lat,
                                lng: resolved.lng,
                                coordinates: resolved.coordinates,
                                destinationUrl: resolved.destinationUrl,
                            };
                        }
                    }
                }

                const result = await userCollection.updateOne(query, { $set: updateFields });

                res.send(result);
            } catch (error) {
                res.status(500).send({ message: error.message || "Failed to update user" });
            }
        });
        // * user settings
        app.get("/user/settings", async (req, res) => {
            try {
                const { email } = req.query
                if (!email) {
                    return res.status(400).send({ message: "Email is required" })
                }
                const projection = { projection: { _id: 0, settings: 1 } }
                const result = await userCollection.findOne({ email }, projection)
                if (result) {
                    const settings = result.settings || {}
                    result.settings = {
                        ...defaultUserSettings,
                        ...settings,
                        trackHistory: typeof settings.trackHistory === "boolean" ? settings.trackHistory : false,
                    }
                }
                res.send(result)
            } catch (error) {
                res.status(500).send({ message: "Failed to fetch settings" })
            }
        })
        app.patch("/user/settings", async (req, res) => {
            try {
                const { email } = req.query
                if (!email) {
                    return res.status(400).send({ message: "Email is required" })
                }

                const data = req.body
                if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length === 0) {
                    return res.status(400).send({ message: "Settings data is required" })
                }

                const settingsUpdate = { updatedAt: new Date() }
                for (const [key, value] of Object.entries(data)) {
                    settingsUpdate[`settings.${key}`] = value
                }

                const update = { $set: settingsUpdate }
                const result = await userCollection.updateOne({ email }, update)
                res.send(result)
            } catch (error) {
                res.status(500).send({ message: "Failed to update settings" })
            }
        })

        // * get coordinates
        app.get("/coordinates", async (req, res) => {
            try {
                const { email } = req.query

                if (!email) {
                    return res.status(400).send({ message: "Email required" })
                }

                const projection = {
                    projection: {
                        locationName: 1,
                        owner: 1,
                        iconLibrary: 1,
                        iconPack: 1,
                        iconName: 1,
                        mapUrl: 1,
                        destinationUrl: 1,
                        coordinates: 1,
                        lat: 1,
                        lng: 1
                    }
                }

                const [locations, userDoc] = await Promise.all([
                    locationCollection.find({ email }, projection).toArray(),
                    userCollection.findOne(
                        { email },
                        { projection: { _id: 0, homeAddress: 1, homeLocation: 1 } }
                    )
                ])

                const result = locations.map((location) => {
                    const url = location.destinationUrl || location.mapUrl || ""
                    const destinationUrl = location.destinationUrl || location.mapUrl || ""
                    const parsedStored =
                        (location.coordinates ? parseValidLatLng(location.coordinates) : null) ||
                        (Number.isFinite(location.lat) && Number.isFinite(location.lng)
                            ? parseValidLatLng(`${location.lat},${location.lng}`)
                            : null) ||
                        extractCoordinatesFromUrlString(destinationUrl) ||
                        extractCoordinatesFromUrlString(location.mapUrl)

                    return {
                        _id: location._id,
                        locationName: location.locationName || "",
                        owner: location.owner || "",
                        iconLibrary: location.iconLibrary || null,
                        iconPack: location.iconPack || null,
                        iconName: location.iconName || null,
                        url,
                        destinationUrl,
                        coordinates: parsedStored ? parsedStored.coordinates : null,
                        lat: parsedStored ? parsedStored.lat : null,
                        lng: parsedStored ? parsedStored.lng : null,
                    }
                })

                const homeLoc = userDoc?.homeLocation
                if (
                    homeLoc &&
                    Number.isFinite(homeLoc.lat) &&
                    Number.isFinite(homeLoc.lng)
                ) {
                    const homeCoords = `${homeLoc.lat},${homeLoc.lng}`
                    result.unshift({
                        _id: "home-location",
                        locationName: "Home",
                        owner: "",
                        iconLibrary: "lucide",
                        iconPack: "lucide",
                        iconName: "Home",
                        url: userDoc.homeAddress || homeLoc.destinationUrl || "",
                        destinationUrl: homeLoc.destinationUrl || userDoc.homeAddress || "",
                        coordinates: homeCoords,
                        lat: homeLoc.lat,
                        lng: homeLoc.lng,
                        isHome: true,
                    })
                }

                res.send(result)
            } catch (error) {
                res.status(500).send({ message: error.message || "Failed to fetch coordinates" })
            }
        })

        // * users
        app.get("/users", async (req, res) => {
            const result = await userCollection.find().toArray()
            res.send(result)
        })

        app.get("/user/data", async (req, res) => {
            try {
                const { email } = req.query

                if (typeof email !== "string" || !email.trim()) {
                    return res.status(400).send({ message: "Email is required" })
                }

                const normalizedEmail = email.trim()
                const [userData, locations] = await Promise.all([
                    userCollection.findOne({ email: normalizedEmail }),
                    locationCollection.find({ email: normalizedEmail }).toArray()
                ])

                res.send({ userData, locations })
            } catch (error) {
                console.error("User data error:", error)
                res.status(500).send({ message: "Failed to fetch user data" })
            }
        })

        // * history
        app.get("/history", async (req, res) => {
            try {
                const { email, skip, limit, search, owner, favoritesOnly, from, to, sort } = req.query

                if (typeof email !== "string" || !email.trim()) {
                    return res.status(400).send({ message: "Email is required" })
                }

                const normalizedEmail = email.trim()
                const parsedSkip = Math.max(0, Number.parseInt(skip, 10) || 0)
                const rawLimit = Number.parseInt(limit, 10)
                const parsedLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50
                const sortDirection = sort === "oldest" ? 1 : -1

                const baseMatch = { email: normalizedEmail }
                const createdAtFilter = {}
                if (typeof from === "string" && from.trim()) {
                    const fromDate = new Date(from)
                    if (!Number.isNaN(fromDate.getTime())) {
                        createdAtFilter.$gte = fromDate
                    }
                }
                if (typeof to === "string" && to.trim()) {
                    const toDate = new Date(to)
                    if (!Number.isNaN(toDate.getTime())) {
                        createdAtFilter.$lte = toDate
                    }
                }
                if (Object.keys(createdAtFilter).length > 0) {
                    baseMatch.createdAt = createdAtFilter
                }

                const locationMatch = {}
                if (typeof search === "string" && search.trim()) {
                    const escapedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
                    locationMatch.$or = [
                        { "location.locationName": { $regex: escapedSearch, $options: "i" } },
                        { "location.description": { $regex: escapedSearch, $options: "i" } }
                    ]
                }
                if (typeof owner === "string" && owner.trim()) {
                    locationMatch["location.owner"] = owner.trim()
                }
                if (favoritesOnly === "true") {
                    locationMatch["location.isFavorite"] = true
                }

                const pipeline = [
                    { $match: baseMatch },
                    { $sort: { createdAt: sortDirection, _id: sortDirection } },
                    {
                        $lookup: {
                            from: "locations",
                            localField: "locationId",
                            foreignField: "_id",
                            as: "location"
                        }
                    },
                    { $unwind: "$location" }
                ]

                if (Object.keys(locationMatch).length > 0) {
                    pipeline.push({ $match: locationMatch })
                }

                pipeline.push({
                    $facet: {
                        result: [
                            { $skip: parsedSkip },
                            { $limit: parsedLimit },
                            {
                                $project: {
                                    _id: 1,
                                    email: 1,
                                    createdAt: 1,
                                    location: 1
                                }
                            }
                        ],
                        meta: [{ $count: "totalCount" }]
                    }
                })

                const [aggregated] = await historyCollection.aggregate(pipeline).toArray()
                const result = aggregated?.result || []
                const totalCount = aggregated?.meta?.[0]?.totalCount || 0

                res.send({ result, totalCount })
            } catch (error) {
                console.error("History fetch error:", error)
                res.status(500).send({ message: "Failed to fetch history" })
            }
        })

        app.post("/history", async (req, res) => {
            try {
                const { email, locationId } = req.body || {}

                if (typeof email !== "string" || !email.trim()) {
                    return res.status(400).send({ message: "Email is required" })
                }

                if (typeof locationId !== "string" || !ObjectId.isValid(locationId)) {
                    return res.status(400).send({ message: "Valid locationId is required" })
                }

                const historyEntry = {
                    email: email.trim(),
                    locationId: new ObjectId(locationId),
                    createdAt: new Date()
                }

                const result = await historyCollection.insertOne(historyEntry)
                res.send(result)
            } catch (error) {
                console.error("History save error:", error)
                res.status(500).send({ message: "Failed to save history" })
            }
        })

        app.delete("/history", async (req, res) => {
            try {
                const rawIds = req.body?.ids
                const rawEmail = req.body?.email ?? req.query?.email

                if (typeof rawEmail !== "string" || !rawEmail.trim()) {
                    return res.status(400).send({ message: "Email is required" })
                }

                const uniqueValidIds = Array.isArray(rawIds)
                    ? [...new Set(rawIds.filter((id) => typeof id === "string" && ObjectId.isValid(id)))]
                    : []

                if (uniqueValidIds.length === 0) {
                    return res.status(400).send({ message: "At least one valid history id is required" })
                }

                const objectIds = uniqueValidIds.map((id) => new ObjectId(id))
                const result = await historyCollection.deleteMany({
                    _id: { $in: objectIds },
                    email: rawEmail.trim()
                })

                if (result.deletedCount === 0) {
                    return res.status(404).send({ message: "No matching history entries found" })
                }

                res.send({ deletedCount: result.deletedCount })
            } catch (error) {
                console.error("Bulk history delete error:", error)
                res.status(500).send({ message: "Failed to delete history entries" })
            }
        })

        app.delete("/history/:id", async (req, res) => {
            try {
                const { id } = req.params
                const rawEmail = req.query?.email ?? req.body?.email

                if (!ObjectId.isValid(id)) {
                    return res.status(400).send({ message: "Valid id is required" })
                }

                const query = { _id: new ObjectId(id) }
                if (typeof rawEmail === "string" && rawEmail.trim()) {
                    query.email = rawEmail.trim()
                }

                const result = await historyCollection.deleteOne(query)

                if (result.deletedCount === 0) {
                    return res.status(404).send({ message: "History entry not found" })
                }

                res.send(result)
            } catch (error) {
                console.error("History delete error:", error)
                res.status(500).send({ message: "Failed to delete history" })
            }
        })


        await userCollection.createIndex({ email: 1 }, { unique: true }, undefined);
        await historyCollection.createIndex({ email: 1, createdAt: -1, _id: -1 });
        console.log("You successfully connected to MongoDB!")

    } catch (err) {
        console.dir(err);
    }
}
connectToMongoDB().catch(console.dir);

// const shortUrl = "https://maps.app.goo.gl/JWTPHZSHQC57S3ts7";


app.listen(port, () => {
    console.log(`Example app listening on port ${port}`);
});

module.exports = app
