# Gebetsorte Berlin

Karte und Liste der Moscheen und muslimischen Gebetsräume in Berlin. Die Daten kommen aus OpenStreetMap. Die App ist eine PWA und lässt sich auf dem Handy installieren.

## Starten

```sh
perl scripts/serve.pl        # danach http://localhost:8000 im Browser öffnen
```

Perl ist auf macOS vorinstalliert. Weitere Programme sind nicht nötig.

## Daten aktualisieren

```sh
perl scripts/update-data.pl            # alle aktivierten Städte, alle Quellen neu laden
perl scripts/update-data.pl berlin     # nur Berlin
perl scripts/update-data.pl --offline  # nichts laden, nur neu zusammenführen (z. B. nach Änderungen an ergaenzungen.json)
perl scripts/update-data.pl --neu      # Rohdaten neu laden, auch wenn sie jünger als 1 Stunde sind
perl scripts/update-data.pl --abfrage  # nur die Overpass-Abfrage anzeigen
```

Das Skript führt drei Quellen zusammen:

1. **OpenStreetMap** über die Overpass-API, innerhalb der Landesgrenze, als Nodes, Ways und Relations. Abgefragt werden: Gebetsorte mit passender `religion`, alle Objekte mit dieser `religion`, Gebetsorte **ohne** `religion`, `building=mosque` und alle Objekte, deren Name eines der Suchwörter aus `religions[].search.nameWords` enthält (Moschee, Mosque, Camii, Cami, Mescid, Masjid, Masdschid, Islamisch, Islamic, Muslim, Gebetsraum). Jedes Objekt wird einzeln geprüft. Nicht übernommen werden zum Beispiel Läden, Büros, Friedhöfe, Botschaften, als nicht mehr aktiv markierte Orte und Gebetsorte ohne Religion, deren Name keinen Hinweis gibt. Den Grund für jede Entscheidung schreibt das Skript in den Bericht.
2. **Wikidata** (SPARQL): alle Objekte der Klasse Moschee und ihrer Unterklassen, die in Berlin liegen oder dort verortet sind.
3. **`ergaenzungen.json`:** Orte, die in keiner der beiden Quellen stehen. Name und Adresse stammen nur aus Originalquellen (Website oder Impressum der Gemeinde, Verbandsseiten, Vereinsregister, Presse, Behörden), nicht aus Google Maps oder Branchenbüchern. In der App erscheinen sie als „noch nicht bestätigt“. Mit `"status": "bestätigt"` verschwindet der Hinweis.

**Dubletten:** Gleiche Orte werden zusammengeführt, wenn sie weniger als 50 m auseinander liegen oder einen sehr ähnlichen Namen haben (bis 1,5 km Abstand). Dabei hat OSM Vorrang, dann Wikidata, dann die Ergänzungen. Ausnahme: Zwei klar verschiedene Namen mit verschiedenen vollständigen Adressen bleiben getrennt. Feste Zuordnungen (`zuordnungen`) und Ausschlüsse (`ausgeschlossen`) stehen ebenfalls in `ergaenzungen.json`. Bezirk und Ortsteil berechnet das Skript aus den Grenzpolygonen.

**Ergebnis:** `data/<stadt>.json` für die App, `data/bericht-<stadt>.txt` (lesbar) und `.json` mit Zählungen nach Quelle und Bezirk, neuen und aussortierten Orten. Die Rohdaten der Quellen liegen in `data/quellen/`.

**Koordinaten für Ergänzungen:** `perl scripts/geocode.pl` füllt fehlende Koordinaten in `ergaenzungen.json` über Nominatim, höchstens eine Anfrage pro Sekunde und mit Zwischenspeicher in `data/cache/`. `perl scripts/geocode.pl "Riemannstraße 26, 10961 Berlin"` fragt eine einzelne Adresse ab.

**Hinweise:** Fällt dir ein Ort auf, der fehlt, trag ihn in `hinweise.txt` ein (eine Zeile pro Ort, gern mit Straße) und sag Claude „Prüfe die Hinweise“. Claude sucht dann eine Originalquelle, ergänzt den Ort in `ergaenzungen.json` und markiert die Zeile als erledigt oder „keine Quelle“.

Am besten trägst du bestätigte Orte direkt in OpenStreetMap ein. Beim nächsten Lauf meldet der Bericht sie unter „Ergänzungen, die inzwischen in OSM/Wikidata stehen“, und du kannst sie aus `ergaenzungen.json` entfernen.

## Erweitern (nur `config/settings.json`)

- **Religion:** Bei `religions` den Wert `"enabled": true` setzen (christlich, jüdisch, buddhistisch, hinduistisch und Sikh sind schon eingetragen). Danach die Daten aktualisieren.
- **Stadt:** Einen Eintrag unter `cities` mit dem OSM-Namen und dem `admin_level` anlegen und `enabled: true` setzen. Danach die Daten aktualisieren. Bei mehr als einer Stadt erscheint in der App eine Stadtauswahl.
- **Merkmale/Filter:** Unter `features` legst du fest, welche OSM-Tags zu welchem Merkmal gehören.
- **Sprache:** `locales/<code>.json` anlegen (Vorlage: `de.json`) und den Code bei `languages` eintragen.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `index.html`, `css/`, `js/` | App (ohne Build-Schritt, ES-Module) |
| `config/settings.json` | Städte, Religionen, Merkmale, Gebetszeiten-Methoden |
| `data/` | Zusammengeführte Daten (© OpenStreetMap-Mitwirkende, ODbL; Wikidata, CC0), Berichte, Rohdaten |
| `ergaenzungen.json`, `hinweise.txt` | Eigene Ergänzungen aus Originalquellen, deine Hinweisliste |
| `locales/` | Texte |
| `vendor/` | MapLibre GL JS 5.24.2 (BSD-3), adhan 4.4.3 (MIT), Schrift Inter 5.3.2 (OFL), Icons aus Lucide (ISC, in `js/icons.js`) |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA |
| `scripts/` | Daten-Update, Geokodierung, lokaler Server, Icon-Erzeugung |

## Karte und Routen

- **Karte:** Vektorkarte mit MapLibre GL JS. Die Kacheln kommen von [OpenFreeMap](https://openfreemap.org) (kostenlos, ohne Schlüssel), im Stil „Positron“ (hell) oder „Dark“ (dunkel, je nach Systemeinstellung). Ab Zoom 15 erscheinen Gebäude leicht in 3D.
- **Routen:** Der OSRM-Dienst der FOSSGIS (`routing.openstreetmap.de`) berechnet sie, zu Fuß, mit dem Fahrrad oder mit dem Auto. Die App fragt eine Route nur an, wenn du auf „Route“ oder „Nächste Moschee“ tippst. Ergebnisse speichert sie für die Sitzung zwischen. Der Dienst ist ein freiwilliges Angebot. Bei viel Verkehr brauchst du einen eigenen Server, die Adresse steht in `js/routing.js`.
- **Navigation starten:** Die App übergibt die Navigation an Apple Karten (auf iPhone und iPad) oder an Google Maps (sonst).

## Test

Der Selbsttest `tests/selftest.js` spielt die Bedienung automatisch durch. Gedacht ist er für Chrome mit simuliertem Standort (DevTools: Sensoren → Standort, z. B. Kottbusser Tor 52.4991, 13.4180):

- `http://localhost:8000/?selftest=run&prompt`: alle Prüfungen mit freigegebenem Standort
- `http://localhost:8000/?selftest=deny&prompt`: Start ohne Freigabe

Das Ergebnis steht im unsichtbaren Element `#selftest-out`.

## Datenschutz

- Der Standort wird nur im Browser verwendet und nicht gespeichert.
- An den Routingdienst gehen nur Start- und Zielkoordinaten, und nur wenn du eine Route anforderst.
- Der Kartendienst (OpenFreeMap) sieht, welchen Kartenausschnitt du lädst. Wenn die Karte zu deinem Standort fliegt, ist das also ungefähr deine Umgebung. Andere Dienste werden nicht angefragt: Schrift, Icons und Bibliotheken liegen in der App selbst.
- Beim ersten Start fragt die App freundlich nach dem Standort. Mit „Nicht jetzt“ funktioniert sie ganz normal weiter, zentriert auf Berlin.

Die App erklärt das auch selbst, unter dem Info-Symbol (ⓘ) in der Suchleiste.

## Veröffentlichen

Die App liegt auf GitHub Pages: **https://r361-delonghi.github.io/gebetsorte/**

Nach Änderungen (z. B. nach `update-data.pl`) neu veröffentlichen:

```sh
perl scripts/publish.pl
```

Das Skript lädt den aktuellen Stand über die GitHub-API hoch (dafür ist kein git nötig, nur das angemeldete `gh`). Nicht veröffentlicht wird, was in `.gitignore` steht: `hinweise.txt`, Screenshots und Zwischenspeicher. Nach 1–2 Minuten ist die neue Version online. Weil die App Dateien offline zwischenspeichert, erhöht man nach größeren Änderungen in `sw.js` die Versionsnummer (`gebetsorte-v…`), damit installierte Apps sicher aktualisieren.

Die App braucht HTTPS (Standort, Installation). Sie läuft auch auf jedem anderen statischen Webspace.
