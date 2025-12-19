// db.js
const sqlite3 = require("sqlite3").verbose();
const path = require("path");

const dbPath = path.join(__dirname, "database.sqlite");
const db = new sqlite3.Database(dbPath);

// Hilfsfunktion zum Hinzufügen einer Spalte, falls sie noch nicht existiert
function addColumnIfNotExists(db, tableName, columnName, columnDefinition) {
    db.get(`PRAGMA table_info(${tableName})`, (err, row) => {
        if (err) {
            console.error(`Fehler beim PRAGMA-Check für ${tableName}:`, err);
            return;
        }

        // Überprüfen, ob die Spalte bereits existiert
        db.all(`PRAGMA table_info(${tableName})`, (err, columns) => {
            if (err) {
                console.error(`Fehler beim Abrufen der Spalten für ${tableName}:`, err);
                return;
            }

            const columnExists = columns.some(col => col.name === columnName);

            if (!columnExists) {
                db.run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`, (err) => {
                    if (err) {
                        // ACHTUNG: Bei älteren SQLite-Versionen, die ALTER TABLE nicht vollständig unterstützen,
                        // kann dieser Fehler auftreten, obwohl er hier nicht blockieren sollte.
                        console.error(`Fehler beim Hinzufügen der Spalte ${columnName} zu ${tableName}:`, err);
                    } else {
                        console.log(`Spalte ${columnName} zu ${tableName} erfolgreich hinzugefügt.`);
                    }
                });
            } else {
                // console.log(`Spalte ${columnName} in ${tableName} existiert bereits.`);
            }
        });
    });
}

// Tabellen erstellen und erweitern
db.serialize(() => {
    // 1. Tabelle 'patienten' erstellen (Grundstruktur)
    db.run(`
    CREATE TABLE IF NOT EXISTS patienten (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        svnr TEXT NOT NULL UNIQUE,
        geburtsdatum TEXT NOT NULL,
        telefonnummer TEXT,
        adresse TEXT
    )
    `);

    // 2. Bestehende 'patienten' Tabelle aktualisieren, falls Spalten fehlen
    // Dies wird nur ausgeführt, wenn die Spalten NACH der Erstellung hinzugefügt werden müssen (falls CREATE IF NOT EXISTS die alten Spalten nicht überschreibt)
    addColumnIfNotExists(db, 'patienten', 'telefonnummer', 'TEXT');
    addColumnIfNotExists(db, 'patienten', 'adresse', 'TEXT');
    
    // 3. Tabelle 'besuche' erstellen
    db.run(`
    CREATE TABLE IF NOT EXISTS besuche (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        patient_id INTEGER NOT NULL,
        grund TEXT NOT NULL,
        checkin_zeit TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(patient_id) REFERENCES patienten(id) ON DELETE CASCADE
    )
    `);

    // 4. Tabelle 'admins' erstellen
    db.run(`CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT,
        password TEXT
    )`);
});

module.exports = { db };