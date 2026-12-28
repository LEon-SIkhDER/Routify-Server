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

const getDestinationUrl = async (url) => {
    try {
        if (!url || typeof url !== "string") return url;

        const isGoogleHost = (hostname) =>
            hostname === "maps.app.goo.gl" ||
            hostname === "goo.gl" ||
            hostname === "google.com" ||
            hostname.endsWith(".google.com");

        const inputUrl = new URL(url);

        if (
            !["https:", "http:"].includes(inputUrl.protocol) ||
            !isGoogleHost(inputUrl.hostname)
        ) {
            return url;
        }

        const response = await fetch(inputUrl.href, {
            redirect: "follow",
            signal: AbortSignal.timeout(10000),
            headers: {
                "User-Agent": "Mozilla/5.0"
            }
        });

        if (!response.ok) return url;

        const finalUrl = new URL(response.url);

        if (!isGoogleHost(finalUrl.hostname)) return url;

        const decodedUrl = decodeURIComponent(finalUrl.href);

        let destination = null;

        // Validate and format coordinates
        const getValidCoordinates = (value) => {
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

            return `${lat},${lng}`;
        };

        // 1. Actual pinned coordinates
        const pinMatch = decodedUrl.match(
            /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/
        );

        if (pinMatch) {
            destination = getValidCoordinates(
                `${pinMatch[1]},${pinMatch[2]}`
            );
        }

        // 2. Destination coordinates or address
        const destinationParams = [
            "destination",
            "daddr",
            "query",
            "q"
        ];

        let addressDestination = null;

        if (!destination) {
            for (const param of destinationParams) {
                const value = finalUrl.searchParams.get(param);

                if (!value) continue;

                const coordinates = getValidCoordinates(value);

                if (coordinates) {
                    destination = coordinates;
                    break;
                }

                if (!addressDestination && value.trim()) {
                    addressDestination = value.trim();
                }
            }
        }

        // 3. Search URL coordinates
        if (!destination) {
            const decodedPath = decodeURIComponent(finalUrl.pathname).replace(/\+/g, " ");
            const searchMatch = decodedPath.match(
                /\/search\/\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/
            );

            if (searchMatch) {
                destination = getValidCoordinates(
                    `${searchMatch[1]},${searchMatch[2]}`
                );
            }
        }

        // 4. Place URL coordinates or place name
        if (!destination) {
            const placeMatch = finalUrl.pathname.match(
                /\/place\/([^/]+)/
            );

            if (placeMatch) {
                const placeName = decodeURIComponent(placeMatch[1])
                    .replace(/\+/g, " ")
                    .trim();

                destination = getValidCoordinates(placeName);

                if (!destination && placeName) {
                    addressDestination = placeName;
                }
            }
        }

        // 5. Use address if coordinates aren't available
        if (!destination && addressDestination) {
            destination = addressDestination;
        }

        // 6. Map center coordinates (last fallback)
        if (!destination) {
            const centerMatch = decodedUrl.match(
                /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/
            );

            if (centerMatch) {
                destination = getValidCoordinates(
                    `${centerMatch[1]},${centerMatch[2]}`
                );
            }
        }

        if (!destination) {
            return url;
        }

        // Generate navigation URL
        const destinationUrl = new URL(
            "https://www.google.com/maps/dir/"
        );

        destinationUrl.search = new URLSearchParams({
            api: "1",
            destination,
            travelmode: "driving",
            dir_action: "navigate"
        }).toString();


        return destinationUrl.href;

    } catch (error) {
        console.error("Destination URL error:", error);
        return url;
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
    if (!publicIds?.length) return null
    await cloudinary.api.delete_resources(
        publicIds,
        {
            resource_type: "image",
            type: "upload",
            invalidate: true
        }
    );
}


const client = new MongoClient(process.env.DATABASE_URL);

async function connectToMongoDB() {
    try {
        const db = client.db("Routify")
        const userCollection = db.collection("users")
        const locationCollection = db.collection("locations")
        const clickHistoryCollection = db.collection("clickHistory")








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
                        data.mapUrl !== existing.mapUrl
                    ) {
                        const destinationUrl = await getDestinationUrl(data.mapUrl);
                        data.destinationUrl = destinationUrl || data.mapUrl;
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
                data.createdAt = new Date();
                data.updatedAt = new Date();
                const destinationUrl = await getDestinationUrl(data.mapUrl);
                data.destinationUrl = destinationUrl || data.mapUrl;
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
            const { id } = req.params
            const query = { _id: new ObjectId(id) }
            const projection = { projection: { _id: 0, images: 1 } }

            const location = await locationCollection.findOne(query, projection)

            if (location.images.length > 0) {
                deleteMultipleImages(location.images.map((image) => image.public_id))
            }

            const result = await locationCollection.deleteOne(query)

            res.send(result)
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
        // Update user profile (displayName & photoURL)
        app.patch("/user", async (req, res) => {
            try {
                const { email, displayName, photoURL } = req.body;

                if (!email || !displayName?.trim()) {
                    return res.status(400).send({ message: "Email and displayName are required" });
                }

                const query = { email };
                const updateDoc = {
                    $set: {
                        displayName: displayName.trim(),
                        photoURL: photoURL || "",
                    },
                };


                const result = await userCollection.updateOne(query, updateDoc);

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
                        destinationUrl: 1
                    }
                }

                const locations = await locationCollection
                    .find({ email }, projection)
                    .toArray()

                const result = await Promise.all(
                    locations.map(async (location) => {
                        const url = location.destinationUrl || location.mapUrl
                        const destinationUrl = await getDestinationUrl(url)
                        let coordinates = null
                        try {
                            coordinates = new URL(destinationUrl).searchParams.get("destination")
                        } catch {
                            coordinates = null
                        }

                        return {
                            _id: location._id,
                            locationName: location.locationName || "",
                            owner: location.owner || "",
                            iconLibrary: location.iconLibrary || null,
                            iconPack: location.iconPack || null,
                            iconName: location.iconName || null,
                            url,
                            destinationUrl,
                            coordinates
                        }
                    })
                )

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


        await userCollection.createIndex({ email: 1 }, { unique: true }, undefined);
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
