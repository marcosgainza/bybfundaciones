import ftp from "basic-ftp";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";

dotenv.config();

const LOCAL_DIR = "./dist";

// Lista todas las rutas (archivos y carpetas) de dist, relativas y con "/".
function listLocal(dir, base = "") {
    const out = new Set();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = base ? `${base}/${entry.name}` : entry.name;
        out.add(rel);
        if (entry.isDirectory()) {
            for (const r of listLocal(path.join(dir, entry.name), rel)) out.add(r);
        }
    }
    return out;
}

// Borra del servidor lo que ya no existe en dist (archivos viejos de builds anteriores).
async function removeStale(client, localPaths, remoteBase, rel = "") {
    const list = await client.list(rel ? `${remoteBase}/${rel}` : remoteBase || "/");
    for (const item of list) {
        if (item.name === "." || item.name === "..") continue;
        const itemRel = rel ? `${rel}/${item.name}` : item.name;
        const remotePath = `${remoteBase}/${itemRel}`;
        if (item.isDirectory) {
            if (localPaths.has(itemRel)) {
                await removeStale(client, localPaths, remoteBase, itemRel);
            } else {
                console.log(`🗑️  Borrando carpeta vieja: ${itemRel}`);
                await client.removeDir(remotePath);
            }
        } else if (!localPaths.has(itemRel)) {
            console.log(`🗑️  Borrando archivo viejo: ${itemRel}`);
            await client.remove(remotePath);
        }
    }
}

async function deploy() {
    const client = new ftp.Client();
    client.ftp.verbose = true;

    try {
        console.log("🔌 Conectando a Hostinger (FTP cifrado)...");

        await client.access({
            host: process.env.FTP_HOST,
            user: process.env.FTP_USER,
            password: process.env.FTP_PASSWORD,
            port: Number(process.env.FTP_PORT) || 21,
            // Conexión cifrada (FTPS explícito): la contraseña y los archivos no viajan en texto plano.
            secure: true,
            // El certificado de Hostinger es para *.hstgr.io, no para la IP del FTP:
            // se valida completo contra ese nombre.
            secureOptions: { servername: process.env.FTP_TLS_SERVERNAME || "hstgr.io" }
        });

        const dir = process.env.FTP_DIR?.trim();
        if (dir) await client.ensureDir(dir);
        const remoteBase = await client.pwd();

        // 1) Sube encima de lo que hay: el sitio nunca queda vacío mientras se sube.
        console.log("📤 Subiendo archivos...");
        await client.uploadFromDir(LOCAL_DIR);

        // 2) Recién después borra lo que sobra de builds anteriores.
        await client.cd(remoteBase);
        console.log("🧹 Limpiando archivos viejos...");
        await removeStale(client, listLocal(LOCAL_DIR), remoteBase === "/" ? "" : remoteBase);

        console.log("✅ Deploy terminado correctamente.");
    } catch (err) {
        console.error("❌ Error en el deploy:");
        console.error(err);
        process.exitCode = 1;
    } finally {
        client.close();
    }
}

deploy();
