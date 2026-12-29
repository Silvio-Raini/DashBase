# Konfigurierbarer MinIO-Datenpfad

Plan mit Schritten und Akzeptanzkriterien — kein Implementierungs-Code.

> **Abweichung vom Plan:** DashBase legt beim ersten Start einen Standardordner an
> und blockiert Uploads nicht. R0 und die Abschnitte zu MinIO beschreiben daher
> nicht das aktuelle Verhalten. Es gilt
> [Object storage path](../dashbase-dev.md#object-storage-path).

## Ziel und Nicht-Ziele

### Ziel

Nutzer und Selbsthoster legen den physischen Speicherort für Video-Objekte aktiv fest (zum Beispiel ein NAS-Mount über NFS oder SMB). DashBase speichert Uploads nur dort. Ohne aktive Wahl startet kein Upload.

### Nicht-Ziele

- Kein S3-Server auf dem NAS selbst; MinIO bleibt auf dem Compose-/App-Host.
- Kein stiller Default-Pfad und kein Installer-Raten.
- Kein automatischer Cutover vom heutigen Docker-named-Volume.
- Postgres-Datenpfad bleibt unberührt (`POSTGRES_DATA_PATH` ist nicht Teil dieses Plans).
- `S3_ENDPOINT` / `forcePathStyle` bleiben der Client-Vertrag; sie ersetzen nicht die Nutzerwahl des Disk-Pfads. Ausnahme: API-Fehler wie „storage path not configured“, soweit das Upload-Gate sie braucht.
- Keine automatische Erkennung von NAS-Shares oder freien Disks als Speicherort.

## Anforderung R0 — Keine automatische Speicherwahl

Bindende Produktregel:

- DashBase darf den physischen Speicherort für Video-Dateien **niemals selbst entscheiden**.
- Der Speicherpfad muss **immer aktiv vom Nutzer** festgelegt worden sein:
  - vorab in den **Einstellungen**, oder
  - spätestens im **Moment eines Upload-Versuchs** (zwingender Dialog / Flow, bevor Bytes gesendet werden).
- Ist beim Upload-Versuch kein Pfad konfiguriert: Upload **blockieren**, Nutzer **zwingend** zur Angabe auffordern; erst nach erfolgreicher Speicherung und Validierung des Pfads darf der Upload starten.
- **Kein Default-Pfad**, keine implizite Wahl (weder `./data`, noch named Volume `dashbase-minio`, noch „erster freier Disk“, noch Installer-Raten).
- Leere, fehlende oder nur Platzhalter-Konfiguration zählt als „nicht gesetzt“.

### Akzeptanzkriterien R0

- Frische Installation ohne gesetzten Speicherpfad: Mediathek und UI sind erreichbar, aber jeder Upload-Start wird abgefangen und zeigt den Pflicht-Pfad-Dialog; es geht kein Multipart/Presign an Object Storage.
- Nach Speichern eines gültigen Pfads in den Einstellungen: Upload ohne erneuten Dialog möglich.
- Nach Speichern erst im Upload-Dialog: derselbe Pfad gilt danach als konfiguriert; die Einstellungen spiegeln ihn.
- Es gibt keinen Code- oder Compose-Pfad, der bei fehlender Nutzerangabe still einen Speicherort wählt.

## Produktentscheidungen

- **Kein Compose-Default:** Ein Fallback der Form `${MINIO_DATA_PATH:-dashbase-minio}` entfällt. Ohne vom Nutzer gesetzten Pfad gilt Object Storage als nicht upload-bereit.
- **Zwei Oberflächen, ein Speicherort:** Einstellungen und Upload-Gate schreiben dieselbe persistierte Konfiguration. Kein paralleles „geheimes“ Default.
- **Persistenz:** Der Pfad wird nur in Postgres (`instance_settings`) gespeichert und nur über das Web-Panel / die Upload-API gesetzt. Keine `.env`-Variable und keine State-Datei.
- **Infrastruktur:** Compose behält das MinIO-named-Volume für den S3-Dienst. Der im Panel gesetzte Host-Pfad ist die vom Betreiber gewählte, geprüfte Speicherangabe (z. B. NAS-Mount auf dem API-Host). API-Variablen `S3_*` bleiben Endpoint, Region, Bucket und Keys.
- **Validierung:** Ein gesetzter Pfad muss existieren und beschreibbar sein (beim Speichern und vor Upload-Freigabe). Klare Fehlermeldung; kein stilles Anlegen „irgendwo“.
- **Bestehende Installationen:** Bis der Nutzer einen Pfad im Panel setzt, sind neue Uploads blockiert (R0).

## Ist-Zustand

- [`docker-compose.s3.yml`](../../docker-compose.s3.yml): optional named Volume `dashbase-minio:/data` — nur für S3-Backends; der Default-Stack nutzt FS unter `/app/data` und zieht kein MinIO.
- API ([`server/.env.example`](../../server/.env.example), [`server/src/env.ts`](../../server/src/env.ts)): nur `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`. Kein Nutzer-Speicherpfad, kein Upload-Gate.
- UI: kein Einstellungsschirm für den Object-Storage-Hostpfad.
- Doku: [`docs/dashbase-dev.md`](../dashbase-dev.md); [`docs/self-hosting.md`](../self-hosting.md) deckt vor allem das Frontend-Image ab.

## Umsetzungsschritte

### Schritt 1 — Persistierte Nutzerkonfiguration „Speicherpfad“

- Eine vom Nutzer gesetzte Konfiguration einführen. Einstellungen und Upload-Gate nutzen denselben Wert.
- Leer = nicht konfiguriert. Die Anwendung trägt keinen Wert vor.

**Akzeptanz:** Ohne Nutzeraktion bleibt der Wert leer; die Anwendung entscheidet keinen Pfad.

### Schritt 2 — Upload-Gate

- Vor Start eines Uploads (vor Presign/Multipart): wenn kein Pfad gesetzt ist → blockieren und Pflicht-UI zur Pfadangabe zeigen.
- Nach Validierung speichern und den Upload fortsetzen dürfen.
- Abbruch im Dialog startet keinen Upload.

**Akzeptanz:** Kein Netzwerk-Upload ohne konfigurierten Pfad; erfolgreiche Angabe entsperrt nur nach Validierung.

### Schritt 3 — Einstellungen

- Oberfläche zum Setzen und Ändern des Speicherpfads.
- Änderung validieren; bei ungültigem Pfad ablehnen mit klarer Meldung.

**Akzeptanz:** Gesetzter Pfad erscheint in den Einstellungen; Upload-Gate und Einstellungen sind konsistent.

### Schritt 4 — Keine Datei-/Env-Konfiguration

- Pfad **nur** im Web-Panel (Einstellungen oder Upload-Dialog).
- Persistenz ausschließlich in Postgres (`instance_settings`).
- Keine `MINIO_DATA_PATH`-/`DASHBASE_STORAGE_PATH`-Pflicht, keine State-Datei.

**Akzeptanz:** Frische Installation ohne Panel-Eingabe: Uploads blockiert; nach Speichern im Panel: Uploads möglich (Pfad gültig).

### Schritt 5 — Doku

- [`docs/self-hosting.md`](../self-hosting.md) und [`docs/dashbase-dev.md`](../dashbase-dev.md): Pfadwahl nur im Panel, NAS-Beispiele, Upload-Blockade, Performance-Hinweis.

**Akzeptanz:** Doku verweist nicht auf `.env` für den Objekt-Speicherpfad.

### Schritt 6 — Validierung

- Beim Speichern und vor Upload-Freigabe: Pfad existiert, ist Verzeichnis, ist beschreibbar.
- Sonst Fehler; Upload bleibt blockiert.

**Akzeptanz:** Fehlender/nicht schreibbarer Pfad → klare Meldung, kein Upload.

### Schritt 7 — Bestehende Installationen (kein stiller Default)

- Named-Volume-Daten bleiben auf dem Docker-Host erhalten, werden aber nicht mehr als automatischer Speicherort genutzt.
- Dokumentierter manueller Migrationspfad: Inhalt aus `dashbase-minio` in den vom Nutzer gewählten Pfad kopieren, Pfad in Einstellungen/Env setzen, Stack neu ausrichten.
- Das Feature selbst löscht keine bestehenden Objektdaten.

**Akzeptanz:** Ohne explizite Nutzerwahl keine neuen Uploads; Migration nur nach dokumentierten Schritten; keine Datenlöschung durch das Feature selbst.

### Schritt 8 — Performance-Hinweis (Doku)

- Objekt-Storage auf NFS/SMB ist möglich, aber Latenz und Locks können Multipart-Uploads und viele kleine Parts spürbar machen.
- Ausreichend Durchsatz bevorzugen; Postgres nicht auf demselben fragilen Share voraussetzen.

**Akzeptanz:** Der Hinweis steht in der Self-Hosting-Doku neben der Speicherpfad-Pflicht.

## Test- und Verifikationsmatrix

| ID | Fall | Erwartung |
| --- | --- | --- |
| A | Frische Instanz, kein Pfad | Upload blockiert + Pflicht-Dialog; kein Object im Storage |
| B | Pfad nur über Einstellungen gesetzt | Upload ohne erneute Gate-Abfrage (Gate übersprungen, weil konfiguriert) |
| C | Pfad erst im Upload-Dialog gesetzt | Upload danach ok; Wert in den Einstellungen sichtbar |
| D | Ungültiger Pfad | Speichern/Upload abgelehnt mit klarer Meldung |
| E | Gültiger Host-Pfad | Dateien liegen physisch unter diesem Pfad |
| F | Alt-Installation mit named Volume | Ohne neue Pfadwahl Uploads blockiert; nach Migration und expliziter Pfadwahl Upload ok |
| G | NAS-Beispiel | Nur dokumentiert; kein CI-Zwang auf echtem NAS |

## Out of scope

- Docker auf dem NAS.
- `POSTGRES_DATA_PATH`.
- Automatische Disk-/Share-Erkennung als Speicherort.
