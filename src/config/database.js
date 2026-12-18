import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const dbPath = process.env.DB_PATH || './database/leads.db';

let db = null;

try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    db = new Database(dbPath);

    // Desliga arquivos auxiliares -wal/-shm para evitar conflitos ao manipular o .db externamente
    db.pragma('journal_mode = DELETE');

    db.exec(`
        CREATE TABLE IF NOT EXISTS leads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            nome TEXT NOT NULL,
            endereco TEXT,
            nota REAL,
            telefone TEXT,
            whatsapp TEXT,
            redes_sociais TEXT,
            status TEXT DEFAULT 'Novo'
        );

        CREATE TABLE IF NOT EXISTS lid_map (
            lid TEXT PRIMARY KEY,
            jid TEXT NOT NULL
        );
    `);

    console.log(`✅ Banco SQLite conectado em: ${dbPath}`);
} catch (error) {
    console.warn(`⚠️ Não foi possível inicializar o SQLite (${error.message}). Rodando apenas como recepcionista.`);
    db = null;
}

export default db;
