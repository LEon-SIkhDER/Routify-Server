const express = require('express');
const cors = require('cors');
const app = express();
const port = process.env.PORT ||  3000;

app.use(cors());
const { MongoClient } = require('mongodb')

const dns = require("node:dns")
dns.setServers(['8.8.8.8', '1.1.1.1']);

app.use(express.json());

app.get('/', (req, res) => {
    res.send('Hello World!');
});



require('dotenv').config();
const client = new MongoClient(process.env.DATABASE_URL);

async function connectToMongoDB() {
    try {
        const db = client.db("Routify")
        const userCollection = db.collection("users")
        const locationCollection = db.collection("locations")
        // await userCollection.createIndex({ email: 1 }, { unique: true }, undefined);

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

        // * map --------------------------------------------------------------------------

        app.get("/locations", async (req, res) => {
            const { email } = req.query
            if (!email) {
                res.status(400).send({
                    message: "Email required"
                })
                return
            }
            let query = { email }
            const totalCount = await locationCollection.countDocuments(query)
            const result = await locationCollection.find(query).toArray()
            res.send({ result, totalCount })
        })

        app.post("/location", async (req, res) => {
            const data = req.body
            data.createdAt = new Date()
            data.updatedAt = new Date()
            const result = await locationCollection.insertOne(data)
            res.send(result)
        })













        console.log("You successfully connected to MongoDB!")

    } catch (err) {
        console.dir(err);
    }
}
connectToMongoDB().catch(console.dir);


app.listen(port, () => {
    console.log(`Example app listening on port ${port}`);
});

module.exports = app