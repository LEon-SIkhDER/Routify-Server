const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const outputPath = path.join(root, "data", "icon-catalog.json");
const packs = {
    restaurant: ["food", "dining", "meal", "eat"],
    cafe: ["coffee", "tea", "drink"],
    beach: ["sea", "ocean", "coast", "water"],
    park: ["nature", "outdoor", "garden", "trees"],
    hotel: ["lodging", "accommodation", "stay"],
    airport: ["travel", "flight", "plane"],
    museum: ["art", "culture", "history"],
    hospital: ["health", "medical", "clinic"],
    shop: ["store", "shopping", "market"],
    mountain: ["hill", "nature", "hiking"],
    church: ["religious", "worship", "temple"],
    station: ["transport", "train", "transit"],
    lake: ["water", "nature", "shore"],
    river: ["water", "nature", "stream"],
    library: ["books", "education", "learning"],
    school: ["education", "learning", "university"],
    home: ["house", "residential", "building"],
};

function addKeywords(name, library, pack) {
    const words = name
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length > 1 && !/^\d+$/.test(word));
    const keywordSet = new Set(words);
    const joined = words.join("");
    for (const [term, synonyms] of Object.entries(packs)) {
        if (joined.includes(term)) synonyms.forEach((word) => keywordSet.add(word));
    }
    if (library === "lucide") keywordSet.add("lucide");
    if (pack) keywordSet.add(pack.toLowerCase());
    return [...keywordSet].slice(0, 14);
}

function getReactIconPacks() {
    const packageJson = require(path.join(root, "node_modules", "react-icons", "package.json"));
    return Object.keys(packageJson.exports || {})
        .filter((entry) => /^\.\/[a-z0-9]+$/.test(entry) && entry !== "./lib")
        .map((entry) => entry.slice(2));
}

function buildCatalog() {
    const entries = [];
    const seen = new Set();
    const add = (library, pack, name) => {
        const id = `${library}:${pack}:${name}`;
        if (seen.has(id)) return;
        seen.add(id);
        entries.push({ library, pack, name, keywords: addKeywords(name, library, pack) });
    };

    try {
        const lucidePath = path.join(root, "node_modules", "lucide-react", "dist", "esm", "dynamicIconImports.mjs");
        const source = fs.readFileSync(lucidePath, "utf8");
        const names = new Set();
        for (const match of source.matchAll(/^\s*["']([a-z0-9-]+)["']\s*:/gm)) {
            const name = match[1].split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
            if (name && /^[A-Z][A-Za-z0-9]*$/.test(name)) names.add(name);
        }
        for (const name of names) add("lucide", "lucide", name);
    } catch (error) {
        console.warn(`Skipping Lucide exports: ${error.message}`);
    }

    for (const pack of getReactIconPacks()) {
        try {
            const entryPath = path.join(root, "node_modules", "react-icons", pack, "index.mjs");
            const source = fs.readFileSync(entryPath, "utf8");
            const names = new Set();
            for (const match of source.matchAll(/^\s*export\s+function\s+([A-Z][A-Za-z0-9]*)\s*\(/gm)) {
                names.add(match[1]);
            }
            for (const match of source.matchAll(/^\s*export\s*\{[^}]*\bas\s+([A-Z][A-Za-z0-9]*)\b[^}]*\}/gm)) {
                names.add(match[1]);
            }
            for (const name of names) add("react-icons", pack, name);
        } catch (error) {
            console.warn(`Skipping React Icons pack ${pack}: ${error.message}`);
        }
    }

    return entries.sort((a, b) => a.library.localeCompare(b.library) || a.pack.localeCompare(b.pack) || a.name.localeCompare(b.name));
}

try {
    const catalog = buildCatalog();
    if (!catalog.length) throw new Error("No icons were discovered from installed packages");
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
    console.log(`Generated ${catalog.length} icons at ${path.relative(root, outputPath)}`);
} catch (error) {
    console.error(`Icon catalogue generation failed: ${error.message}`);
    process.exitCode = 1;
}
