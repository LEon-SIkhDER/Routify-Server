const express = require('express');
const cors = require('cors');
const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
const { MongoClient, ObjectId } = require('mongodb')

const cloudinary = require('cloudinary').v2;
require('dotenv').config();
const dns = require("node:dns");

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




const getDestinationUrl = async (url) => {
    try {
        const response = await fetch(url, {
            redirect: "follow"
        });

        const finalUrl = new URL(response.url);
        const path = decodeURIComponent(finalUrl.href);

        console.log("Final URL:", response.url);

        let coordinates;

        // Type 1: Actual pinned coordinates
        if (path.includes("!3d") && path.includes("!4d")) {
            const pin = path.split("!3d")[1].split("!4d");

            coordinates = [
                pin[0],
                pin[1].split("!")[0]
            ];
        }

        // Type 2: Search coordinates
        else if (finalUrl.pathname.includes("/search/")) {
            coordinates = finalUrl.pathname
                .split("/search/")[1]
                .split(",");
        }

        // Type 3: Map center coordinates
        else if (path.includes("/@")) {
            coordinates = path.split("/@")[1].split(",");
        }

        if (!coordinates || coordinates.length < 2) {
            return url
        }

        const lat = Number(coordinates[0]);
        const lng = Number(coordinates[1]);

        if (
            !Number.isFinite(lat) ||
            !Number.isFinite(lng) ||
            Math.abs(lat) > 90 ||
            Math.abs(lng) > 180
        ) {
            return url
        }

        // return { lat, lng };
        return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving&dir_action=navigate`

    } catch (error) {
        console.error(error);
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

        app.post("/user", async (req, res) => {
            try {
                const data = req.body
                console.log(data)
                data.createdAt = new Date()
                data.updatedAt = new Date()
                const result = await userCollection.insertOne(data)
                res.send(result)
            } catch (error) {
                if (error.code === 11000) {
                    return res.status(200).send({ message: "Login successful" });
                }
                res.status(500).send({ message: "Failed to create user" });
            }
        })

        // * location --------------------------------------------------------------------------

        app.get("/locations", async (req, res) => {
            const { email, locationName } = req.query
            if (!email) {
                res.status(400).send({
                    message: "Email required"
                })
                return
            }
            let query = { email }
            if (locationName) {
                query.locationName = { $regex: locationName, $options: "i" }
            }
            const totalCount = await locationCollection.countDocuments(query)
            const result = await locationCollection.find(query).toArray()
            res.send({ result, totalCount })
        })

        app.post("/location", async (req, res) => {
            const data = req.body
            data.createdAt = new Date()
            data.updatedAt = new Date()
            const destinationUrl = await getDestinationUrl(data.mapUrl)
            console.log(destinationUrl)
            data.destinationUrl = destinationUrl || data.mapUrl
            const result = await locationCollection.insertOne(data)
            res.send(result)
        })

        app.delete("/location/:id", async (req, res) => {
            const { id } = req.params
            const query = { _id: new ObjectId(id) }
            const projection = { _id: 0, images: 1 }

            const images = await locationCollection.findOne(query, projection)

            deleteMultipleImages(images.map((image) => image.publicId))

            const result = await locationCollection.deleteOne(query)

            res.send(result)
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