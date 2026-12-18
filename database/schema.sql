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
