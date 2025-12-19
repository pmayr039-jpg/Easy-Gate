// server.js
const express = require("express");
const session = require("express-session");
const bodyParser = require("body-parser");
const helmet = require("helmet");
const path = require("path");
const dotenv = require("dotenv");
const { db } = require("./db");

dotenv.config();
const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        "script-src": ["'self'", "'unsafe-inline'"],
        "script-src-attr": ["'unsafe-inline'"],
      },
    },
  })
);
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || "fallbackSecret123",
    resave: false,
    saveUninitialized: true,
    cookie: {
      maxAge: 3600000 * 2, // 2 Stunden Session für Check-in-Daten
    }
  })
);
app.use(express.static(path.join(__dirname, "public")));

// HILFSFUNKTION: Geburtsdatum normalisieren (DDMMYY aus verschiedenen Formaten)
const toDDMMYY = (g) => {
  if (!g) return null;
  
  // Entferne alle Leerzeichen und trimme den String
  g = String(g).replace(/\s/g, '').trim();

  // 1. Prüfen auf ISO-Format (YYYY-MM-DD, vom HTML date input)
  let mIso = g.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (mIso) { // [1]=YYYY, [2]=MM, [3]=DD
      return `${mIso[3]}${mIso[2]}${mIso[1].slice(2)}`; // DDMMYY
  }

  // 2. Prüfen auf DE-Format (DD.MM.YYYY, falls Browser lokalisiert)
  let mDe = g.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (mDe) { // [1]=DD, [2]=MM, [3]=YYYY
      return `${mDe[1]}${mDe[2]}${mDe[3].slice(2)}`; // DDMMYY
  }
  
  // 3. Fallback: Entferne alles außer Ziffern und versuche DDMMYYYY
  const digits = g.replace(/\D/g, "");
  if (digits.length === 8) {
      // Annahme: DDMMYYYY -> DDMMYY
      return digits.slice(0,2) + digits.slice(2,4) + digits.slice(6);
  }
  
  return null; // Wenn kein gültiges Format gefunden wird
};

// Hilfsfunktion: SVNR aus Prefix und Geburtsdatum erstellen
const createSvnr = (svnrPrefix, geburtsdatum) => {
    const prefix = String(svnrPrefix).trim();
    if (!/^\d{4}$/.test(prefix)) return null;

    const ddmmyy = toDDMMYY(geburtsdatum);
    if (!ddmmyy) return null;

    const fullSvnr = prefix + ddmmyy;
    if (!/^\d{10}$/.test(fullSvnr)) return null;
    return fullSvnr;
}


// --- PATIENT CHECK-IN STEP 1: Patientendaten prüfen und Status senden ---
app.post("/api/check-patient", (req, res) => {
  const { firstname, lastname, svnr_prefix, geburtsdatum } = req.body;

  // 1. Eingabevalidierung: Jetzt explizit Vorname UND Nachname prüfen
  if (!firstname || !firstname.trim() || !lastname || !lastname.trim() || !svnr_prefix || !geburtsdatum) {
    return res.status(400).json({ error: "Bitte Vorname, Nachname, SVNR und Geburtsdatum vollständig ausfüllen." });
  }

  const name = `${firstname.trim()} ${lastname.trim()}`;
  const fullSvnr = createSvnr(svnr_prefix, geburtsdatum);

  if (!fullSvnr) {
    console.error(`Fehler bei SVNR-Erstellung. Geburtsdatum: ${geburtsdatum}`);
    return res.status(400).json({ error: "Ungültige SVNR oder Geburtsdatum. Bitte Format prüfen." });
  }

  // 2. Patient in DB suchen
  db.get(
    "SELECT id, telefonnummer, adresse FROM patienten WHERE svnr = ?",
    [fullSvnr],
    (err, row) => {
      if (err) {
        console.error("DB-Fehler beim Patientencheck:", err);
        return res.status(500).json({ error: "Fehler beim Datenbankzugriff." });
      }

      // Speichern der temporären Basisdaten in der Session für Schritt 2
      req.session.checkinData = {
        name: name,
        geburtsdatum: geburtsdatum,
        svnr: fullSvnr,
      };

      if (row) {
        // Patient gefunden (Bekannter Patient)
        req.session.checkinData.patientId = row.id;
        return res.json({
          status: "known",
          message: "Willkommen zurück!",
          svnr: fullSvnr, // SVNR wird an Frontend zurückgegeben
          data: {
            telefonnummer: row.telefonnummer || "",
            adresse: row.adresse || "",
          },
        });
      } else {
        // Patient nicht gefunden (Neuer Patient)
        return res.json({
          status: "new",
          message: "Neue Patientenregistrierung.",
          svnr: fullSvnr, // SVNR wird an Frontend zurückgegeben
        });
      }
    }
  );
});

// --- PATIENT CHECK-IN STEP 2: Check-in abschließen (Daten speichern/aktualisieren) ---
app.post("/api/complete-checkin", (req, res) => {
  const { telefonnummer, adresse, grund } = req.body;
  const sessionData = req.session.checkinData;

  // 1. Session-Datenprüfung
  if (!sessionData || !sessionData.svnr || !sessionData.name || !sessionData.geburtsdatum) {
    return res.status(400).json({ error: "Sitzungsdaten fehlen. Bitte starten Sie den Check-in neu." });
  }

  // 2. Eingabevalidierung für Schritt 2
  if (!telefonnummer || !adresse || !grund) {
    return res.status(400).json({ error: "Bitte Telefonnummer, Adresse und den Grund des Besuchs ausfüllen." });
  }

  const patientId = sessionData.patientId;

  // Funktion zum Eintragen des Besuchs in die 'besuche'-Tabelle
  const logVisit = (finalPatientId) => {
    db.run(
      "INSERT INTO besuche (patient_id, grund) VALUES (?, ?)",
      [finalPatientId, grund],
      (err) => {
        delete req.session.checkinData; // Session bereinigen

        if (err) {
          console.error("DB-Fehler beim Einfügen des Besuchs:", err);
          return res.status(500).json({ error: "Fehler beim Speichern des Besuchsgrundes." });
        }
        res.json({ success: true, message: "Check-in erfolgreich! Vielen Dank." });
      }
    );
  };

  if (patientId) {
    // A. Bekannter Patient: Kontaktdaten aktualisieren + Besuch loggen
    db.run(
      "UPDATE patienten SET telefonnummer = ?, adresse = ? WHERE id = ?",
      [telefonnummer, adresse, patientId],
      (err) => {
        if (err) {
          console.error("DB-Fehler beim Update (bekannter Patient):", err);
          if (err.message && err.message.includes("UNIQUE constraint failed")) {
            return res.status(400).json({ error: "Diese Sozialversicherungsnummer ist bereits vergeben!" });
          }
          return res.status(500).json({ error: "Fehler beim Aktualisieren der Daten." });
        }
        logVisit(patientId);
      }
    );
  } else {
    // B. Neuer Patient: Daten in 'patienten' einfügen + Besuch loggen
    db.run(
      "INSERT INTO patienten (name, svnr, geburtsdatum, telefonnummer, adresse) VALUES (?, ?, ?, ?, ?)",
      [sessionData.name, sessionData.svnr, sessionData.geburtsdatum, telefonnummer, adresse],
      function (err) {
        if (err) {
          console.error("DB-Fehler beim Insert (neuer Patient):", err);
          if (err.message && err.message.includes("UNIQUE constraint failed")) {
            return res.status(400).json({ error: "Diese Sozialversicherungsnummer ist bereits vergeben!" });
          }
          return res.status(500).json({ error: "Fehler beim Speichern des neuen Patienten." });
        }
        logVisit(this.lastID);
      }
    );
  }
});


// --- ADMIN: Login (unverändert) ---
app.post("/login", (req, res) => {
  const { username, password } = req.body;
  db.get(
    "SELECT * FROM admins WHERE username = ? AND password = ?",
    [username, password],
    (err, row) => {
      if (err) {
        console.error("Fehler beim Admin-Login:", err);
        return res.status(500).send("Fehler");
      }
      if (!row) return res.status(401).send("Falsche Anmeldedaten");

      req.session.admin = username;
      res.redirect("/dashboard.html");
    }
  );
});

// --- ADMIN: Patientendaten abrufen (mit Kontaktdaten und letztem Besuch) ---
app.get("/api/patienten", (req, res) => {
  if (!req.session || !req.session.admin) {
    return res.status(401).send("Nicht eingeloggt");
  }

  const prefix = req.query.prefix ? String(req.query.prefix).trim() : null;
  const params = [];

  let sql = `
    SELECT
        p.id,
        p.name,
        p.svnr,
        p.geburtsdatum,
        p.telefonnummer,
        p.adresse,
        (SELECT grund FROM besuche WHERE patient_id = p.id ORDER BY checkin_zeit DESC LIMIT 1) AS letzter_besuch_grund,
        (SELECT checkin_zeit FROM besuche WHERE patient_id = p.id ORDER BY checkin_zeit DESC LIMIT 1) AS letzter_checkin
    FROM patienten p
  `;

  if (prefix) {
    if (!/^\d{1,4}$/.test(prefix)) {
      return res.status(400).json({ error: "Prefix muss aus 1-4 Ziffern bestehen." });
    }
    sql += " WHERE p.svnr LIKE ?";
    params.push(`${prefix}%`);
  }

  sql += " ORDER BY p.id DESC";

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error("Fehler beim Abrufen der Patientendaten:", err);
      return res.status(500).json({ error: "Datenbankfehler" });
    }
    res.json(rows);
  });
});

// --- ADMIN: Patient löschen ---
app.delete("/api/patienten/:id", (req, res) => {
  if (!req.session.admin) {
    return res.status(401).send("Nicht eingeloggt");
  }

  const patientId = req.params.id;
  db.run("DELETE FROM patienten WHERE id = ?", [patientId], function (err) {
    if (err) {
      console.error("Fehler beim Löschen:", err);
      return res.status(500).json({ error: "Datenbankfehler beim Löschen" });
    }
    res.json({ success: true });
  });
});

// --- ADMIN: Patient bearbeiten ---
app.put("/api/patienten/:id", (req, res) => {
  if (!req.session || !req.session.admin) {
    return res.status(401).send("Nicht eingeloggt");
  }

  const id = req.params.id;
  const { name, geburtsdatum, telefonnummer, adresse, svnr, svnr_prefix, svnr_suffix } = req.body;

  if (!name || !geburtsdatum || typeof telefonnummer === 'undefined' || typeof adresse === 'undefined') {
    return res.status(400).send("Alle Felder (Name, Geburtsdatum, Telefonnummer, Adresse) müssen ausgefüllt sein.");
  }

  let fullSvnr = null;
  if (svnr && /^\d{10}$/.test(String(svnr))) {
    fullSvnr = String(svnr);
  } else {
    const prefix = svnr_prefix || svnr_suffix || null;
    fullSvnr = createSvnr(prefix, geburtsdatum);
    if (!fullSvnr) {
      return res.status(400).send("Ungültige SVNR-Eingabe.");
    }
  }

  db.run(
    "UPDATE patienten SET name = ?, svnr = ?, geburtsdatum = ?, telefonnummer = ?, adresse = ? WHERE id = ?",
    [name, fullSvnr, geburtsdatum, telefonnummer, adresse, id],
    function (err) {
      if (err) {
        console.error("DB-Fehler beim UPDATE:", err);
        if (err.message && err.message.includes("UNIQUE constraint failed")) {
          return res.status(400).send("Diese Sozialversicherungsnummer ist bereits vergeben!");
        }
        return res.status(500).send("Fehler beim Aktualisieren der Daten.");
      }
      return res.json({ success: true });
    }
  );
});

// Logout-Route
app.post('/logout', (req, res) => {
  req.session.destroy((err) => {
    res.clearCookie && res.clearCookie('connect.sid');
    res.redirect('/admin.html');
  });
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () =>
  console.log(`✅ Server läuft auf http://localhost:${PORT}`)
);