// create_admin.js
const { db } = require("./db");

const username = "admin";
const password = "1234";

db.run(
  "INSERT INTO admins (username, password) VALUES (?, ?)",
  [username, password],
  (err) => {
    if (err) console.error("Fehler beim Anlegen:", err);
    else console.log("Admin erfolgreich angelegt!");
  }
);
